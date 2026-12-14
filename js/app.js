'use strict';

/** 화면 공통 기능과 목록·등록·설정 화면. 다른 화면 파일은 App을 통해 공통 기능을 쓴다. */
const App = (() => {
  // ---------------------------------------------------------------- 상수

  const SUBJECT_NAMES = {
    design: '소프트웨어 설계',
    dev: '소프트웨어 개발',
    db: '데이터베이스 구축',
    lang: '프로그래밍 언어 활용',
    sys: '정보시스템 구축관리',
    none: '해당 없음',
  };

  const SUBJECTS_BY_STANDARD = {
    2026: ['design', 'dev', 'db', 'lang', 'sys'],
    2027: ['dev', 'db', 'lang', 'sys'],
  };

  const ERROR_TYPES = {
    concept: '개념 모름',
    confusion: '유사 개념 혼동',
    misread: '문제 잘못 읽음(실수)',
    guess: '찍어서 맞음(확신 없음)',
  };

  const $ = (selector) => document.querySelector(selector);

  // ---------------------------------------------------------------- 공통 함수

  /** 사용자 입력은 항상 텍스트 노드로 넣는다(innerHTML 사용 금지). */
  function el(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children.filter((child) => child !== null && child !== undefined));
    return node;
  }

  /** 오늘부터 days일 뒤의 날짜를 사용자 시간대 기준 'YYYY-MM-DD'로 돌려준다. */
  function localDate(days = 0, base = new Date()) {
    const date = new Date(base.getFullYear(), base.getMonth(), base.getDate() + days);
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${date.getFullYear()}-${month}-${day}`;
  }

  // crypto.randomUUID는 HTTPS/localhost에서만 쓸 수 있어 직접 만든다.
  function createId() {
    const bytes = crypto.getRandomValues(new Uint8Array(8));
    const random = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
    return `${Date.now().toString(36)}-${random}`;
  }

  let toastTimer = 0;
  function toast(message) {
    const box = $('#toast');
    box.textContent = message;
    box.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      box.hidden = true;
    }, 3000);
  }

  function reportError(message, error) {
    console.error(message, error);
    const detail = error && error.name === 'QuotaExceededError'
      ? '브라우저 저장 공간이 부족합니다.'
      : (error && error.message) || '';
    toast(`${message} ${detail}`.trim());
  }

  /** 틀린 문제로 등록했으면 그 자체를 1회로 세고, 다시 풀기에서 틀린 횟수를 더한다. */
  function totalWrongCount(note) {
    return (note.errorType === 'guess' ? 0 : 1) + note.review.wrongCount;
  }

  function sourceText(source) {
    return [source.site, source.round, source.number ? `${source.number}번` : '']
      .filter(Boolean)
      .join(' · ');
  }

  /** 오늘 복습할 차례인지(밀린 문제 포함). */
  function isDue(note) {
    return !note.review.graduated && note.review.nextAt <= localDate();
  }

  function fillSelect(select, entries, placeholder) {
    const options = entries.map(([value, label]) => new Option(label, value));
    if (placeholder !== undefined) options.unshift(new Option(placeholder, ''));
    select.replaceChildren(...options);
  }

  function subjectEntries(standard) {
    return [...SUBJECTS_BY_STANDARD[standard], 'none'].map((id) => [id, SUBJECT_NAMES[id]]);
  }

  // ---------------------------------------------------------------- 목록

  let standard = '2026';
  let notes = [];
  let listImageUrls = [];

  const filters = {
    keyword: $('#filter-keyword'),
    subject: $('#filter-subject'),
    tag: $('#filter-tag'),
    errorType: $('#filter-error-type'),
    practical: $('#filter-practical'),
    importance: $('#filter-importance'),
    graduated: $('#filter-graduated'),
    sort: $('#sort-order'),
  };

  const subjectName = (note) => SUBJECT_NAMES[note.subjects[standard]];

  const currentSubjectNames = () => SUBJECTS_BY_STANDARD[standard].map((id) => SUBJECT_NAMES[id]);

  function refreshSubjectFilter() {
    const previous = filters.subject.value;
    fillSelect(filters.subject, subjectEntries(standard), '전체');
    filters.subject.value = previous;
    // 새 기준에 없는 과목이면 '전체'로 되돌린다.
    if (filters.subject.selectedIndex === -1) filters.subject.value = '';
  }

  function refreshTagFilter() {
    const previous = filters.tag.value;
    const tags = [...new Set(notes.flatMap((note) => note.tags))]
      .sort((a, b) => a.localeCompare(b, 'ko'));
    fillSelect(filters.tag, tags.map((tag) => [tag, tag]), '전체');
    filters.tag.value = previous;
    if (filters.tag.selectedIndex === -1) filters.tag.value = '';
  }

  /** 접힌 상태에서도 필터가 걸려 있는지 알 수 있도록 버튼에 개수를 표시한다. */
  function updateFilterToggle() {
    const { keyword, sort, ...selects } = filters;
    const activeCount = Object.values(selects).filter((select) => select.selectedIndex > 0).length;
    const isOpen = $('#filters').classList.contains('is-open');
    const toggle = $('#filter-toggle');
    toggle.setAttribute('aria-expanded', String(isOpen));
    toggle.textContent = `필터·정렬 ${isOpen ? '닫기' : '열기'}${activeCount ? ` (${activeCount}개 적용 중)` : ''}`;
  }

  function searchableText(note) {
    return [
      sourceText(note.source),
      note.unit,
      ...note.tags,
      note.question.text,
      ...note.question.choices,
      note.question.code ? note.question.code.content : '',
      note.confusion ? `${note.confusion.a} ${note.confusion.b}` : '',
      note.explanation,
      note.memo.acronym,
      note.memo.summary,
    ].join('\n').toLowerCase();
  }

  function matchesFilters(note, words) {
    if (filters.subject.value && note.subjects[standard] !== filters.subject.value) return false;
    if (filters.tag.value && !note.tags.includes(filters.tag.value)) return false;
    if (filters.errorType.value && note.errorType !== filters.errorType.value) return false;
    if (filters.practical.value && note.practical !== (filters.practical.value === 'yes')) return false;
    if (filters.importance.value && note.importance !== Number(filters.importance.value)) return false;
    if (filters.graduated.value === 'hide' && note.review.graduated) return false;
    if (filters.graduated.value === 'only' && !note.review.graduated) return false;
    if (words.length === 0) return true;
    const text = searchableText(note);
    return words.every((word) => text.includes(word));
  }

  const byNewest = (a, b) => b.createdAt.localeCompare(a.createdAt);

  const SORTERS = {
    newest: byNewest,
    // 졸업한 문제는 복습 예정이 없으므로 뒤로 보낸다.
    due: (a, b) =>
      Number(a.review.graduated) - Number(b.review.graduated)
      || a.review.nextAt.localeCompare(b.review.nextAt)
      || byNewest(a, b),
    wrong: (a, b) => totalWrongCount(b) - totalWrongCount(a) || byNewest(a, b),
  };

  async function loadList() {
    notes = await DB.getAllNotes();
    refreshTagFilter();
    renderList();
  }

  function renderList() {
    updateFilterToggle();
    listImageUrls.forEach((url) => URL.revokeObjectURL(url));
    listImageUrls = [];

    const words = filters.keyword.value.toLowerCase().split(/\s+/).filter(Boolean);
    const visible = notes
      .filter((note) => matchesFilters(note, words))
      .sort(SORTERS[filters.sort.value]);

    $('#list-count').textContent = `${visible.length}개 표시 / 전체 ${notes.length}개`;

    if (visible.length === 0) {
      const empty = notes.length === 0
        ? el('div', { className: 'empty' },
          el('p', { textContent: '아직 등록한 오답이 없습니다.' }),
          el('a', { className: 'btn btn-primary', href: '#new', textContent: '첫 오답 등록하기' }))
        : el('p', { className: 'empty', textContent: '조건에 맞는 오답이 없습니다.' });
      $('#note-list').replaceChildren(empty);
      return;
    }

    $('#note-list').replaceChildren(...visible.map(createCard));
  }

  function createCard(note) {
    const badge = (text, modifier = '') =>
      el('span', { className: `badge ${modifier}`.trim(), textContent: text });

    const importance = badge('★'.repeat(note.importance), 'badge-importance');
    importance.setAttribute('role', 'img');
    importance.setAttribute('aria-label', `중요도 ${note.importance}`);

    const title = note.question.text
      || (note.question.code ? `${note.question.code.language} 코드 문제` : '이미지 문제');

    const reviewText = note.review.graduated
      ? `복습 ${note.review.count}회 · 오답 ${totalWrongCount(note)}회`
      : `다음 복습 ${note.review.nextAt} · 복습 ${note.review.count}회 · 오답 ${totalWrongCount(note)}회`;

    const details = el('details', {}, el('summary', { textContent: '정답·해설 보기' }));
    // 이미지가 많아도 목록이 느려지지 않도록 펼칠 때 내용을 만든다.
    details.addEventListener('toggle', () => {
      if (details.open && details.children.length === 1) details.append(createDetail(note));
    });

    const editLink = el('a', {
      className: 'btn btn-small', href: `#edit/${note.id}`, textContent: '수정',
    });
    const deleteButton = el('button', {
      type: 'button', className: 'btn btn-small btn-danger', textContent: '삭제',
    });
    deleteButton.addEventListener('click', () => removeNote(note));

    return el('article', { className: 'note-card' },
      el('p', { className: 'note-source', textContent: `출처: ${sourceText(note.source)}` }),
      el('p', { className: 'note-title', textContent: title }),
      el('div', { className: 'badges' },
        importance,
        badge(subjectName(note), 'badge-subject'),
        note.unit ? badge(note.unit) : null,
        badge(ERROR_TYPES[note.errorType]),
        note.practical ? badge('실기 연계', 'badge-practical') : null,
        note.review.graduated ? badge('졸업', 'badge-graduated') : null,
        ...note.tags.map((tag) => badge(`#${tag}`, 'badge-tag'))),
      el('p', { className: 'note-review', textContent: reviewText }),
      details,
      el('div', { className: 'note-actions' }, editLink, deleteButton));
  }

  const section = (heading, ...content) =>
    el('section', {}, el('h3', { textContent: heading }), ...content);
  const prose = (text) => el('p', { className: 'prose', textContent: text });
  const choiceText = (choice, index) => `${index + 1}. ${choice || '(보기 내용 없음)'}`;

  /** 문제 본문·코드·이미지. 만든 이미지 URL은 imageUrls에 담아 호출한 쪽에서 해제한다. */
  function createQuestion({ question }, imageUrls) {
    const parts = [];

    if (question.text) parts.push(section('문제', prose(question.text)));

    if (question.code) {
      parts.push(el('div', { className: 'code-block' },
        el('div', { className: 'code-language', textContent: question.code.language }),
        el('pre', {}, el('code', { textContent: question.code.content }))));
    }

    if (question.image) {
      const url = URL.createObjectURL(question.image.blob);
      imageUrls.push(url);
      parts.push(el('img', { src: url, alt: '문제에 첨부한 이미지' }));
    }

    return parts;
  }

  /** 정답과 고른 번호를 표시한 보기 목록. */
  function createChoices(note, chosen, chosenLabel) {
    const choices = note.question.choices.map((choice, index) => {
      const number = index + 1;
      const isAnswer = number === note.answer;
      const isMine = number === chosen;
      const marks = [isAnswer ? '정답' : '', isMine ? chosenLabel : ''].filter(Boolean).join(' · ');
      const item = el('li', {}, choiceText(choice, index),
        marks ? el('span', { className: 'choice-mark', textContent: marks }) : null);
      item.classList.toggle('is-answer', isAnswer);
      item.classList.toggle('is-mine', isMine);
      return item;
    });
    return section('보기', el('ol', { className: 'choice-list' }, ...choices));
  }

  /** 헷갈린 개념·해설·암기 포인트. */
  function createExplanation(note) {
    const parts = [];
    if (note.confusion) {
      parts.push(section('헷갈린 개념', prose(`${note.confusion.a} vs ${note.confusion.b}`)));
    }
    if (note.explanation) parts.push(section('해설', prose(note.explanation)));
    if (note.memo.acronym) parts.push(section('두문자', prose(note.memo.acronym)));
    if (note.memo.summary) parts.push(section('한 줄 요약', prose(note.memo.summary)));
    return parts;
  }

  function createDetail(note) {
    return el('div', { className: 'note-detail' },
      ...createQuestion(note, listImageUrls),
      createChoices(note, note.myAnswer, '내 선택'),
      ...createExplanation(note));
  }

  async function removeNote(note) {
    const label = note.question.text.slice(0, 40) || sourceText(note.source);
    if (!confirm(`이 오답을 삭제할까요? 되돌릴 수 없습니다.\n\n${label}`)) return;
    try {
      await DB.deleteNote(note.id);
      // 이 문제를 수정하던 중이었다면 그 내용도 버린다.
      if (formState.id === note.id) discardForm();
      await loadList();
      toast('삭제했습니다.');
    } catch (error) {
      reportError('삭제하지 못했습니다.', error);
    }
  }

  // ---------------------------------------------------------------- 등록 / 수정 폼

  const form = $('#note-form');
  const fields = form.elements;

  /**
   * loaded: 폼에 내용이 채워져 있는지, id: 수정 중인 문제(null이면 신규)
   * dirty: 저장하지 않은 변경이 있는지, image: 첨부 이미지
   * autoSubject: 자동으로 채운 과목 칸 이름(사용자가 직접 고르면 null)
   */
  const formState = { loaded: false, id: null, dirty: false, image: null, autoSubject: null };
  let previewUrl = null;

  function discardForm() {
    formState.loaded = false;
    formState.id = null;
    formState.dirty = false;
  }

  function setImage(image) {
    formState.image = image;
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = image ? URL.createObjectURL(image.blob) : null;

    const preview = $('#image-preview');
    preview.hidden = !image;
    if (image) preview.querySelector('img').src = previewUrl;
    else preview.querySelector('img').removeAttribute('src');
    fields.image.value = '';
  }

  function syncConditionalFields() {
    $('#code-field').hidden = fields.codeLanguage.value === '';
    $('#confusion-field').hidden = fields.errorType.value !== 'confusion';
  }

  function clearValidity() {
    for (const field of fields) {
      if (field.setCustomValidity) field.setCustomValidity('');
    }
  }

  function fillForm(note) {
    form.reset();
    clearValidity();
    formState.autoSubject = null;

    if (note) {
      fields.sourceSite.value = note.source.site;
      fields.sourceRound.value = note.source.round;
      fields.sourceNumber.value = note.source.number ?? '';
      fields.subject2026.value = note.subjects[2026];
      fields.subject2027.value = note.subjects[2027];
      fields.unit.value = note.unit;
      fields.tags.value = note.tags.join(', ');
      fields.questionText.value = note.question.text;
      note.question.choices.forEach((choice, index) => {
        fields[`choice${index + 1}`].value = choice;
      });
      fields.codeLanguage.value = note.question.code ? note.question.code.language : '';
      fields.codeContent.value = note.question.code ? note.question.code.content : '';
      fields.answer.value = note.answer;
      fields.myAnswer.value = note.myAnswer ?? '';
      fields.errorType.value = note.errorType;
      fields.confusionA.value = note.confusion ? note.confusion.a : '';
      fields.confusionB.value = note.confusion ? note.confusion.b : '';
      fields.explanation.value = note.explanation;
      fields.memoAcronym.value = note.memo.acronym;
      fields.memoSummary.value = note.memo.summary;
      fields.practical.checked = note.practical;
      fields.importance.value = String(note.importance);
    }

    setImage(note ? note.question.image : null);
    syncConditionalFields();
    $('#form-title').textContent = note ? '오답 수정' : '오답 등록';
    $('#form-submit').textContent = note ? '수정 저장' : '저장';
  }

  /** 폼 화면을 연다. 열지 않고 다른 화면으로 보냈으면 false를 돌려준다. */
  async function openForm(id) {
    if (formState.loaded && formState.dirty) {
      // 작성 중이던 폼으로 돌아온 경우에는 내용을 그대로 둔다.
      if (formState.id === id) return true;
      if (!confirm('저장하지 않은 작성 내용이 있습니다. 버리고 이동할까요?')) {
        location.replace(formState.id ? `#edit/${formState.id}` : '#new');
        return false;
      }
    }

    let note = null;
    if (id) {
      note = await DB.getNote(id);
      if (!note) {
        discardForm();
        toast('해당 오답을 찾을 수 없습니다.');
        location.replace('#list');
        return false;
      }
    }

    fillForm(note);
    formState.loaded = true;
    formState.id = id;
    formState.dirty = false;
    return true;
  }

  function parseTags(text) {
    const tags = text.split(',').map((tag) => tag.trim().replace(/^#+/, '').trim()).filter(Boolean);
    return [...new Set(tags)];
  }

  /** 첫 번째 잘못된 입력을 [입력칸, 안내 문구]로 돌려준다. 문제가 없으면 null. */
  function findInvalidField() {
    const isBlank = (name) => fields[name].value.trim() === '';
    const hasCode = fields.codeLanguage.value !== '' && !isBlank('codeContent');

    if (isBlank('sourceSite')) return [fields.sourceSite, '출처(사이트/교재명)를 입력해 주세요.'];
    if (!fields.sourceNumber.checkValidity()) {
      return [fields.sourceNumber, '문항 번호는 1 이상의 정수로 입력해 주세요.'];
    }
    if (!fields.subject2026.value) return [fields.subject2026, '2026 기준 과목을 선택해 주세요.'];
    if (!fields.subject2027.value) return [fields.subject2027, '2027 기준 과목을 선택해 주세요.'];
    if (fields.codeLanguage.value !== '' && isBlank('codeContent')) {
      return [fields.codeContent, '코드를 입력하거나 코드 블록을 "코드 없음"으로 바꿔 주세요.'];
    }
    if (isBlank('questionText') && !hasCode && !formState.image) {
      return [fields.questionText, '문제 요약, 코드, 이미지 중 하나는 입력해 주세요.'];
    }
    if (!fields.answer.value) return [fields.answer, '정답 번호를 선택해 주세요.'];
    if (!fields.errorType.value) return [fields.errorType, '오답 유형을 선택해 주세요.'];

    if (fields.myAnswer.value) {
      const isCorrect = fields.myAnswer.value === fields.answer.value;
      const isGuess = fields.errorType.value === 'guess';
      if (isCorrect && !isGuess) {
        return [fields.errorType, '고른 번호가 정답과 같습니다. 맞힌 문제라면 "찍어서 맞음"을 선택해 주세요.'];
      }
      if (!isCorrect && isGuess) {
        return [fields.myAnswer, '"찍어서 맞음"이면 고른 번호가 정답과 같아야 합니다.'];
      }
    }

    if (fields.errorType.value === 'confusion') {
      if (isBlank('confusionA')) return [fields.confusionA, '헷갈린 개념 A를 입력해 주세요.'];
      if (isBlank('confusionB')) return [fields.confusionB, '헷갈린 개념 B를 입력해 주세요.'];
    }
    return null;
  }

  function buildNote(existing) {
    const text = (name) => fields[name].value.trim();
    const numberOrNull = (name) => (fields[name].value === '' ? null : Number(fields[name].value));
    const now = new Date().toISOString();

    return {
      id: existing ? existing.id : createId(),
      createdAt: existing ? existing.createdAt : now,
      updatedAt: now,
      source: {
        site: text('sourceSite'),
        round: text('sourceRound'),
        number: numberOrNull('sourceNumber'),
      },
      subjects: { 2026: fields.subject2026.value, 2027: fields.subject2027.value },
      unit: text('unit'),
      tags: parseTags(fields.tags.value),
      question: {
        text: text('questionText'),
        choices: [1, 2, 3, 4].map((number) => text(`choice${number}`)),
        // 들여쓰기를 지키기 위해 코드는 다듬지 않고 그대로 저장한다.
        code: fields.codeLanguage.value
          ? { language: fields.codeLanguage.value, content: fields.codeContent.value }
          : null,
        image: formState.image,
      },
      answer: Number(fields.answer.value),
      myAnswer: numberOrNull('myAnswer'),
      errorType: fields.errorType.value,
      confusion: fields.errorType.value === 'confusion'
        ? { a: text('confusionA'), b: text('confusionB') }
        : null,
      explanation: text('explanation'),
      memo: { acronym: text('memoAcronym'), summary: text('memoSummary') },
      practical: fields.practical.checked,
      importance: Number(fields.importance.value),
      review: existing
        ? existing.review
        : {
          count: 0, lastAt: null, nextAt: localDate(1), streak: 0, wrongCount: 0, graduated: false,
        },
    };
  }

  async function submitForm(event) {
    event.preventDefault();
    clearValidity();

    const invalid = findInvalidField();
    if (invalid) {
      const [field, message] = invalid;
      field.setCustomValidity(message);
      field.reportValidity();
      return;
    }

    const submitButton = $('#form-submit');
    submitButton.disabled = true;
    try {
      // 복습 기록이 그사이 바뀌었을 수 있으므로 저장 직전에 다시 읽는다.
      const existing = formState.id ? await DB.getNote(formState.id) : null;
      await DB.putNote(buildNote(existing));
      discardForm();
      toast(existing ? '수정했습니다.' : '등록했습니다.');
      location.hash = '#list';
    } catch (error) {
      reportError('저장하지 못했습니다.', error);
    } finally {
      submitButton.disabled = false;
    }
  }

  /** 한쪽 기준의 과목을 고르면, 비어 있거나 자동으로 채운 다른 쪽을 같은 과목으로 맞춘다. */
  function syncSubjects(changedName) {
    const otherName = changedName === 'subject2026' ? 'subject2027' : 'subject2026';
    if (formState.autoSubject === changedName) formState.autoSubject = null;

    const other = fields[otherName];
    if (other.value !== '' && formState.autoSubject !== otherName) return;

    const value = fields[changedName].value;
    const hasSame = value !== 'none' && [...other.options].some((option) => option.value === value);
    other.value = hasSame ? value : '';
    formState.autoSubject = other.value ? otherName : null;
  }

  function bindForm() {
    for (const year of ['2026', '2027']) {
      fillSelect(fields[`subject${year}`], subjectEntries(year), '선택하세요');
      fields[`subject${year}`].addEventListener('change', () => syncSubjects(`subject${year}`));
    }
    fillSelect(fields.errorType, Object.entries(ERROR_TYPES), '선택하세요');

    form.addEventListener('submit', submitForm);
    form.addEventListener('input', () => {
      formState.dirty = true;
      clearValidity();
      syncConditionalFields();
    });

    fields.codeContent.addEventListener('keydown', (event) => {
      if (event.key !== 'Tab' || event.shiftKey || event.isComposing) return;
      event.preventDefault();
      const area = event.target;
      area.setRangeText('    ', area.selectionStart, area.selectionEnd, 'end');
      area.dispatchEvent(new Event('input', { bubbles: true }));
    });

    fields.image.addEventListener('change', () => {
      const file = fields.image.files[0];
      if (!file) return;
      if (!file.type.startsWith('image/')) {
        fields.image.value = '';
        toast('이미지 파일만 첨부할 수 있습니다.');
        return;
      }
      setImage({ name: file.name, type: file.type, blob: file });
    });

    $('#image-remove').addEventListener('click', () => {
      setImage(null);
      formState.dirty = true;
    });

    $('#form-cancel').addEventListener('click', () => {
      if (formState.dirty && !confirm('작성 중인 내용을 버릴까요?')) return;
      discardForm();
      location.hash = '#list';
    });

    window.addEventListener('beforeunload', (event) => {
      if (formState.dirty) event.preventDefault();
    });
  }

  // ---------------------------------------------------------------- 이용 안내와 설정

  const noticeDialog = $('#notice-dialog');
  let consent = null;

  function bindNotice() {
    $('#notice-confirm').addEventListener('click', async () => {
      if (!consent) {
        consent = { agreed: true, agreedAt: new Date().toISOString() };
        try {
          await DB.setSetting('consent', consent);
        } catch (error) {
          reportError('동의 여부를 저장하지 못했습니다.', error);
        }
      }
      noticeDialog.close();
    });

    // 최초 안내는 [확인]을 눌러야만 닫힌다(Esc로 닫으면 다시 띄운다).
    noticeDialog.addEventListener('close', () => {
      if (!consent) noticeDialog.showModal();
    });

    $('#show-notice').addEventListener('click', () => noticeDialog.showModal());
  }

  function renderSettings() {
    $('#consent-status').textContent = consent
      ? `${localDate(0, new Date(consent.agreedAt))}에 안내를 확인했습니다.`
      : '아직 안내를 확인하지 않았습니다.';
  }

  // ---------------------------------------------------------------- 화면 전환

  function showView(viewId, navName) {
    for (const section of document.querySelectorAll('main > section')) {
      section.hidden = section.id !== viewId;
    }
    for (const link of document.querySelectorAll('[data-nav]')) {
      if (link.dataset.nav === navName) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    window.scrollTo(0, 0);
  }

  /** 다른 파일이 등록한 화면. { 이름: { sectionId, render } } */
  const views = {};

  function registerView(name, view) {
    views[name] = view;
  }

  function currentRoute() {
    const [name, id] = location.hash.slice(1).split('/');
    return { name: name || 'home', id };
  }

  async function route() {
    const { name, id } = currentRoute();
    try {
      if (Object.hasOwn(views, name)) {
        await views[name].render();
        showView(views[name].sectionId, name);
      } else if (name === 'new' || (name === 'edit' && id)) {
        if (await openForm(name === 'edit' ? id : null)) {
          showView('view-form', name === 'new' ? 'new' : 'list');
        }
      } else if (name === 'settings') {
        renderSettings();
        showView('view-settings', 'settings');
      } else {
        await loadList();
        showView('view-list', 'list');
      }
    } catch (error) {
      reportError('화면을 불러오지 못했습니다.', error);
    }
  }

  // ---------------------------------------------------------------- 시작

  function bindList() {
    fillSelect(filters.errorType, Object.entries(ERROR_TYPES), '전체');
    $('#filters').addEventListener('input', renderList);

    $('#filter-toggle').addEventListener('click', () => {
      $('#filters').classList.toggle('is-open');
      updateFilterToggle();
    });

    $('#filter-reset').addEventListener('click', () => {
      for (const control of Object.values(filters)) {
        if (control.tagName === 'SELECT') control.selectedIndex = 0;
        else control.value = '';
      }
      renderList();
    });

    $('#subject-standard').addEventListener('change', async (event) => {
      standard = event.target.value;
      refreshSubjectFilter();
      renderList();
      try {
        await DB.setSetting('subjectStandard', standard);
      } catch (error) {
        reportError('과목 기준을 저장하지 못했습니다.', error);
      }
      // 과목 이름을 보여 주는 다른 화면도 새 기준으로 다시 그린다.
      if (Object.hasOwn(views, currentRoute().name)) await route();
    });
  }

  async function start() {
    try {
      await DB.open();
      consent = (await DB.getSetting('consent')) || null;
      standard = (await DB.getSetting('subjectStandard')) || '2026';
    } catch (error) {
      console.error(error);
      $('#error-detail').textContent = (error && error.message) || '';
      showView('view-error', null);
      return;
    }

    $('#subject-standard').value = standard;
    refreshSubjectFilter();
    bindList();
    bindForm();
    bindNotice();

    window.addEventListener('hashchange', route);
    await route();
    if (!consent) noticeDialog.showModal();
  }

  // review.js 등 뒤에 오는 파일이 화면을 등록한 다음에 시작한다.
  document.addEventListener('DOMContentLoaded', start);

  return {
    ERROR_TYPES,
    $,
    el,
    toast,
    reportError,
    localDate,
    sourceText,
    subjectName,
    currentSubjectNames,
    totalWrongCount,
    isDue,
    choiceText,
    createQuestion,
    createChoices,
    createExplanation,
    registerView,
  };
})();
