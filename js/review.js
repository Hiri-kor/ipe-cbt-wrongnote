'use strict';

/** 복습 모드: 해답 먼저 보기 / 다시 풀기 */
(() => {
  const { $, el } = App;

  // 연속 정답 횟수(0~3)에 따른 다음 복습 간격(일)
  const INTERVALS = [1, 3, 7, 14];
  const GRADUATION_STREAK = 3;

  const MODES = { answer: '해답 먼저 보기', retry: '다시 풀기' };

  /**
   * 진행 중인 복습. 다른 화면에 다녀와도 이어서 할 수 있도록 메모리에 둔다.
   * { mode, shuffles, orders: Map<id, 보기 순서>, ids, index, results: Map<id, { chosen, correct, isEarly, review }> }
   */
  let session = null;
  let imageUrls = [];

  // 시작 화면에서 고른 조건. 복습을 마치고 돌아와도 유지한다.
  const setup = { scope: 'due', subject: '', practicalOnly: false, shuffles: true };

  const container = $('#review-content');

  /**
   * 다시 풀기 결과를 반영한 새 복습 기록을 돌려준다.
   * 예정일 전에 미리 맞힌 것은 연속 정답으로 세지 않고 다음 복습일도 그대로 둔다.
   * 틀리면 예정일 전이라도 1일 간격으로 되돌린다.
   */
  function nextReview(review, isCorrect, isEarly) {
    if (isCorrect && isEarly) {
      return { ...review, count: review.count + 1, lastAt: App.localDate() };
    }
    const streak = isCorrect ? review.streak + 1 : 0;
    return {
      count: review.count + 1,
      lastAt: App.localDate(),
      nextAt: App.localDate(INTERVALS[Math.min(streak, INTERVALS.length - 1)]),
      streak,
      wrongCount: review.wrongCount + (isCorrect ? 0 : 1),
      graduated: streak >= GRADUATION_STREAK,
    };
  }

  /** 이번 복습에서 보여 줄 보기 순서. 같은 문제에는 같은 순서를 쓴다. */
  function choiceOrder(note) {
    const original = [0, 1, 2, 3];
    // 보기가 이미지 안에만 있으면 섞을 수 없다.
    if (!session.shuffles || note.question.choices.some((choice) => !choice)) return original;
    if (!session.orders.has(note.id)) {
      const order = [...original];
      for (let i = order.length - 1; i > 0; i -= 1) {
        const j = Math.floor(Math.random() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
      }
      session.orders.set(note.id, order);
    }
    return session.orders.get(note.id);
  }

  function show(...nodes) {
    container.replaceChildren(...nodes.filter(Boolean));
  }

  function button(text, className, onClick) {
    const node = el('button', { type: 'button', className: `btn ${className}`.trim(), textContent: text });
    node.addEventListener('click', onClick);
    return node;
  }

  // ---------------------------------------------------------------- 시작 화면

  async function renderSetup() {
    const active = (await DB.getAllNotes())
      .filter((note) => !note.review.graduated)
      .sort((a, b) => a.review.nextAt.localeCompare(b.review.nextAt)
        || a.createdAt.localeCompare(b.createdAt));

    if (active.length === 0) {
      show(el('p', { className: 'empty', textContent: '복습할 문제가 없습니다. 먼저 오답을 등록해 주세요.' }));
      return;
    }

    const subjects = [...new Set([...App.currentSubjectNames(), ...active.map(App.subjectName)])];
    if (!subjects.includes(setup.subject)) setup.subject = '';

    const subjectSelect = el('select', {}, new Option('전체 과목', ''),
      ...subjects.map((name) => new Option(name, name)));
    subjectSelect.value = setup.subject;
    const shuffleBox = el('input', { type: 'checkbox', checked: setup.shuffles });
    shuffleBox.addEventListener('change', () => { setup.shuffles = shuffleBox.checked; });
    const practicalBox = el('input', { type: 'checkbox', checked: setup.practicalOnly });

    const createScope = (value, label) => {
      const input = el('input', { type: 'radio', name: 'reviewScope', value });
      const text = el('span');
      input.addEventListener('change', () => { setup.scope = value; });
      return { value, label, input, text, node: el('label', { className: 'check' }, input, text) };
    };
    const scopes = [
      createScope('due', '오늘 복습할 문제'),
      createScope('all', '졸업하지 않은 문제 전체'),
    ];

    let lists = {};
    const start = (mode) => {
      const { value } = scopes.find((scope) => scope.input.checked);
      session = {
        mode,
        shuffles: mode === 'retry' && setup.shuffles,
        orders: new Map(),
        ids: lists[value].map((note) => note.id),
        index: 0,
        results: new Map(),
      };
      renderCurrent();
    };

    const modeButtons = [
      ['answer', '문제와 정답·해설을 한 번에 봅니다. 복습 기록은 바뀌지 않습니다.'],
      ['retry', '보기를 고르면 바로 채점하고, 결과에 따라 다음 복습일을 정합니다.'],
    ].map(([mode, description]) => {
      const node = button('', 'mode-button', () => start(mode));
      node.append(el('strong', { textContent: MODES[mode] }), el('span', { textContent: description }));
      return node;
    });
    const emptyMessage = el('p', { className: 'empty', textContent: '조건에 맞는 문제가 없습니다.' });

    /** 고른 조건에 맞춰 문제 수와 버튼 상태를 갱신한다. */
    const update = () => {
      const all = active.filter((note) =>
        (!setup.subject || App.subjectName(note) === setup.subject)
        && (!setup.practicalOnly || note.practical));
      lists = { all, due: all.filter(App.isDue) };

      // 오늘 복습할 문제가 없으면 전체를 대신 골라 둔다.
      const selected = lists.due.length === 0 ? 'all' : setup.scope;
      for (const { value, label, input, text } of scopes) {
        text.textContent = `${label} (${lists[value].length}개)`;
        input.disabled = lists[value].length === 0;
        input.checked = value === selected;
      }
      modeButtons.forEach((node) => { node.disabled = all.length === 0; });
      emptyMessage.hidden = all.length > 0;
    };

    subjectSelect.addEventListener('change', () => {
      setup.subject = subjectSelect.value;
      update();
    });
    practicalBox.addEventListener('change', () => {
      setup.practicalOnly = practicalBox.checked;
      update();
    });
    update();

    show(
      el('fieldset', {},
        el('legend', { textContent: '복습할 문제' }),
        el('div', { className: 'review-filters' },
          el('label', {}, el('span', { textContent: '과목' }), subjectSelect),
          el('label', { className: 'check' }, practicalBox, el('span', { textContent: '실기 연계만' }))),
        ...scopes.map((scope) => scope.node),
        el('label', { className: 'check' }, shuffleBox,
          el('span', { textContent: '다시 풀 때 보기 순서 섞기' })),
        el('p', {
          className: 'hint',
          textContent: '예정일 전에 미리 푼 문제는 맞혀도 졸업 횟수에 넣지 않습니다.',
        })),
      emptyMessage,
      el('div', { className: 'mode-buttons' }, ...modeButtons));
  }

  // ---------------------------------------------------------------- 문제 화면

  function endSession() {
    session = null;
    render();
  }

  function move(step) {
    session.index += step;
    renderCurrent();
  }

  async function renderCurrent() {
    try {
      let note = null;
      // 복습 도중 삭제된 문제는 건너뛴다.
      while (session.index < session.ids.length) {
        note = await DB.getNote(session.ids[session.index]);
        if (note) break;
        session.ids.splice(session.index, 1);
      }
      if (note) renderNote(note);
      else renderSummary();
      window.scrollTo(0, 0);
      container.focus({ preventScroll: true });
    } catch (error) {
      App.reportError('문제를 불러오지 못했습니다.', error);
    }
  }

  function renderNote(note) {
    imageUrls.forEach((url) => URL.revokeObjectURL(url));
    imageUrls = [];

    const result = session.results.get(note.id);
    const isRetry = session.mode === 'retry';
    const isRevealed = !isRetry || Boolean(result);
    const isLast = session.index === session.ids.length - 1;

    const progress = el('div', { className: 'review-progress' },
      el('span', { textContent: `${MODES[session.mode]} · ${session.index + 1} / ${session.ids.length}` }),
      button('복습 끝내기', 'btn-small', endSession));

    const card = el('article', { className: 'note-card note-detail' },
      el('p', { className: 'note-source', textContent: `출처: ${App.sourceText(note.source)}` }),
      el('div', { className: 'badges' },
        el('span', { className: 'badge badge-subject', textContent: App.subjectName(note) })),
      ...App.createQuestion(note, imageUrls));

    if (isRevealed) {
      if (result) card.append(createResult(result));
      card.append(
        isRetry
          ? App.createChoices(note, result.chosen, '이번 선택', choiceOrder(note))
          : App.createChoices(note, note.myAnswer, '내 선택'),
        ...App.createExplanation(note));
    } else {
      card.append(createChoiceButtons(note));
    }

    const actions = el('div', { className: 'form-actions' });
    if (!isRetry && session.index > 0) actions.append(button('이전', '', () => move(-1)));
    if (isRevealed) actions.append(button(isLast ? '마치기' : '다음', 'btn-primary', () => move(1)));

    show(progress, card, actions);
  }

  function createResult({ correct, isEarly, review }) {
    let message = `틀렸습니다. 내일(${review.nextAt}) 다시 복습합니다.`;
    if (correct && isEarly) {
      message = `정답입니다. 복습 예정일(${review.nextAt}) 전이라 연속 정답에는 넣지 않았습니다.`;
    } else if (correct) {
      message = review.graduated
        ? `정답입니다. ${GRADUATION_STREAK}회 연속으로 맞혀 졸업했습니다.`
        : `정답입니다. 연속 ${review.streak}회 · 다음 복습 ${review.nextAt}`;
    }
    const box = el('p', { className: `result ${correct ? 'is-correct' : 'is-wrong'}`, textContent: message });
    box.setAttribute('role', 'status');
    return box;
  }

  function createChoiceButtons(note) {
    const group = el('div', { className: 'choice-list' });
    choiceOrder(note).forEach((original, position) => {
      group.append(button(App.choiceText(note.question.choices[original], position), 'choice-button',
        () => grade(note.id, original + 1, group)));
    });
    return group;
  }

  async function grade(id, chosen, group) {
    const buttons = [...group.children];
    // 두 번 눌러 두 번 채점되는 것을 막는다.
    buttons.forEach((node) => { node.disabled = true; });
    const current = session;
    try {
      const note = await DB.getNote(id);
      if (note) {
        const correct = chosen === note.answer;
        const isEarly = !App.isDue(note);
        const review = nextReview(note.review, correct, isEarly);
        await DB.putNote({ ...note, updatedAt: new Date().toISOString(), review });
        current.results.set(id, { chosen, correct, isEarly, review });
      } else {
        App.toast('삭제된 문제라서 건너뜁니다.');
      }
      if (session === current) await renderCurrent();
    } catch (error) {
      buttons.forEach((node) => { node.disabled = false; });
      App.reportError('채점 결과를 저장하지 못했습니다.', error);
    }
  }

  // ---------------------------------------------------------------- 결과 화면

  function renderSummary() {
    const results = [...session.results.values()];
    const correct = results.filter((result) => result.correct).length;
    const graduated = results.filter((result) => result.review.graduated).length;

    const lines = session.mode === 'retry'
      ? [`${results.length}문제 중 ${correct}문제를 맞혔습니다.`,
        graduated ? `${graduated}문제를 졸업했습니다.` : '']
      : [`${session.ids.length}문제를 살펴봤습니다.`];

    show(el('div', { className: 'panel' },
      el('h3', { textContent: '복습을 마쳤습니다' }),
      ...lines.filter(Boolean).map((line) => el('p', { textContent: line })),
      button('처음으로', 'btn-primary', endSession)));
  }

  async function render() {
    if (session) await renderCurrent();
    else await renderSetup();
  }

  App.registerView('review', { sectionId: 'view-review', render });
})();
