'use strict';

/** 홈 대시보드 */
(() => {
  const { $, el } = App;
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const TOP_TAG_COUNT = 10;

  const percent = (value, total) => `${Math.round((value / total) * 100)}%`;

  // ---------------------------------------------------------------- 집계

  function countBy(notes, getKey) {
    const counts = new Map();
    for (const note of notes) counts.set(getKey(note), (counts.get(getKey(note)) || 0) + 1);
    return counts;
  }

  /** 현재 기준의 과목별 문제 수. 비중은 이 기준에 속한 문제만으로 계산한다. */
  function subjectRows(notes) {
    const counts = countBy(notes, App.subjectName);
    const subjects = App.currentSubjectNames();
    const total = subjects.reduce((sum, name) => sum + (counts.get(name) || 0), 0);
    const max = Math.max(...subjects.map((name) => counts.get(name) || 0));

    return subjects.map((name) => {
      const value = counts.get(name) || 0;
      return {
        label: name,
        value,
        valueText: total ? `${value}개 (${percent(value, total)})` : '0개',
        isRisk: value > 0 && value === max,
      };
    });
  }

  function errorTypeRows(notes) {
    const counts = countBy(notes, (note) => note.errorType);
    return Object.entries(App.ERROR_TYPES).map(([type, label]) => {
      const value = counts.get(type) || 0;
      return { label, value, valueText: `${value}개 (${percent(value, notes.length)})` };
    });
  }

  function tagRows(notes) {
    const counts = new Map();
    for (const note of notes) {
      for (const tag of note.tags) {
        counts.set(tag, (counts.get(tag) || 0) + App.totalWrongCount(note));
      }
    }
    return [...counts]
      .filter(([, value]) => value > 0)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'ko'))
      .slice(0, TOP_TAG_COUNT)
      .map(([tag, value]) => ({ label: `#${tag}`, value, valueText: `${value}회` }));
  }

  // ---------------------------------------------------------------- 그리기

  function createBar(value, max, isRisk) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', isRisk ? 'bar is-risk' : 'bar');
    // 수치는 옆의 글자로 이미 제공하므로 화면 낭독기에서는 막대를 건너뛴다.
    svg.setAttribute('aria-hidden', 'true');
    if (value > 0) {
      const rect = document.createElementNS(SVG_NS, 'rect');
      // 왼쪽 4px을 영역 밖에 두어 막대의 끝쪽만 둥글게 보이게 한다.
      rect.setAttribute('x', '-4');
      rect.setAttribute('rx', '4');
      rect.setAttribute('height', '100%');
      rect.style.width = `calc(${(value / max) * 100}% + 4px)`;
      svg.append(rect);
    }
    return svg;
  }

  /** rows: [{ label, value, valueText, isRisk }] */
  function createBarChart(rows) {
    const max = Math.max(...rows.map((row) => row.value));
    return el('ol', { className: 'bar-chart' }, ...rows.map((row) => el('li', {},
      el('div', { className: 'bar-text' },
        el('span', {}, row.label,
          row.isRisk ? el('span', { className: 'badge badge-risk', textContent: '⚠ 과락 위험' }) : null),
        el('span', { className: 'bar-value', textContent: row.valueText })),
      createBar(row.value, max, row.isRisk))));
  }

  function createPanel(title, caption, content) {
    return el('section', { className: 'panel' },
      el('h3', { textContent: title }),
      el('p', { className: 'hint', textContent: caption }),
      content);
  }

  function createTile(label, value, action) {
    return el('div', { className: 'panel tile' },
      el('span', { className: 'tile-label', textContent: label }),
      el('strong', { className: 'tile-value', textContent: value }),
      action);
  }

  async function render() {
    const notes = await DB.getAllNotes();
    const dueCount = notes.filter(App.isDue).length;
    const graduatedCount = notes.filter((note) => note.review.graduated).length;

    const sampleCount = notes.filter((note) => App.isSample(note.id)).length;

    const tiles = el('div', { className: 'tiles' },
      createTile('오늘 복습할 문제', dueCount, dueCount
        ? el('a', { className: 'btn btn-primary btn-small', href: '#review', textContent: '복습하기' })
        : null),
      createTile('전체 문제', notes.length),
      createTile('졸업한 문제', graduatedCount));

    if (notes.length === 0) {
      $('#home-content').replaceChildren(tiles, el('div', { className: 'empty' },
        el('p', { textContent: '오답을 등록하면 과목별 통계가 여기에 표시됩니다.' }),
        el('a', { className: 'btn btn-primary', href: '#new', textContent: '첫 오답 등록하기' })));
      return;
    }

    const subjects = subjectRows(notes);
    const unclassified = notes.length - subjects.reduce((sum, row) => sum + row.value, 0);
    const tags = tagRows(notes);

    const sampleNotice = sampleCount
      ? el('p', { className: 'hint' },
        `예시 문제 ${sampleCount}개가 통계에 포함되어 있습니다. `,
        el('a', { href: '#settings', textContent: '설정에서 지우기' }))
      : '';

    $('#home-content').replaceChildren(tiles, sampleNotice, el('div', { className: 'charts' },
      createPanel('과목별 오답 수',
        `등록한 문제 수 기준, 졸업 포함${unclassified ? ` · 이 기준에 없는 문제 ${unclassified}개 제외` : ''}`,
        createBarChart(subjects)),
      createPanel('오답 유형 분포', '등록한 문제 수 기준, 졸업 포함', createBarChart(errorTypeRows(notes))),
      createPanel(`자주 틀리는 키워드 상위 ${TOP_TAG_COUNT}개`, '태그별 오답 횟수 합계',
        tags.length
          ? createBarChart(tags)
          : el('p', { textContent: '태그를 입력한 오답이 아직 없습니다.' }))));
  }

  App.registerView('home', { sectionId: 'view-home', render });
})();
