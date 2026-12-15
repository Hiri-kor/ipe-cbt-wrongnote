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
  function toast(message, duration = 3000) {
    const box = $('#toast');
    box.textContent = message;
    box.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      box.hidden = true;
    }, duration);
  }

  function reportError(message, error) {
    console.error(message, error);
    const detail = error && error.name === 'QuotaExceededError'
      ? '브라우저 저장 공간이 부족합니다.'
      : (error && error.message) || '';
    toast(`${message} ${detail}`.trim(), 6000);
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

    let restoreButton = null;
    if (note.review.graduated) {
      restoreButton = el('button', { type: 'button', className: 'btn btn-small', textContent: '졸업 취소' });
      restoreButton.addEventListener('click', () => cancelGraduation(note.id));
    }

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
      el('div', { className: 'note-actions' }, restoreButton, editLink, deleteButton));
  }

  const section = (heading, ...content) =>
    el('section', {}, el('h3', { textContent: heading }), ...content);
  const prose = (text) => el('p', { className: 'prose', textContent: text });
  const choiceText = (choice, index) => `${index + 1}. ${choice || '(보기 내용 없음)'}`;

  /** 문제 본문·코드·이미지. 만든 이미지 URL은 imageUrls에 담아 호출한 쪽에서 해제한다. */
  const IMAGE_PENDING_TEXT = '이미지 받는 중…';
  const hasImageData = (image) => Boolean(image && image.blob);

  function createQuestion({ question }, imageUrls) {
    const parts = [];

    if (question.text) parts.push(section('문제', prose(question.text)));

    if (question.code) {
      parts.push(el('div', { className: 'code-block' },
        el('div', { className: 'code-language', textContent: question.code.language }),
        el('pre', {}, el('code', { textContent: question.code.content }))));
    }

    if (hasImageData(question.image)) {
      const url = URL.createObjectURL(question.image.blob);
      imageUrls.push(url);
      parts.push(el('img', { src: url, alt: '문제에 첨부한 이미지' }));
    } else if (question.image) {
      parts.push(el('p', { className: 'image-pending', textContent: IMAGE_PENDING_TEXT }));
    }

    return parts;
  }

  /**
   * 정답과 고른 번호를 표시한 보기 목록.
   * order: 보기를 섞어 보여 줄 때의 순서(원래 위치의 배열). 섞으면 원래 번호도 함께 적는다.
   */
  function createChoices(note, chosen, chosenLabel, order = [0, 1, 2, 3]) {
    const isShuffled = order.some((original, position) => original !== position);
    const choices = order.map((original, position) => {
      const number = original + 1;
      const isAnswer = number === note.answer;
      const isMine = number === chosen;
      const marks = [isAnswer ? '정답' : '', isMine ? chosenLabel : ''].filter(Boolean).join(' · ');
      const item = el('li', {}, choiceText(note.question.choices[original], position),
        marks ? el('span', { className: 'choice-mark', textContent: marks }) : null,
        isShuffled ? el('span', { className: 'choice-original', textContent: `원래 ${number}번` }) : null);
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

  /** 졸업한 문제를 오늘 복습할 문제로 되돌린다. 복습·오답 횟수는 그대로 둔다. */
  async function cancelGraduation(id) {
    try {
      const note = await DB.getNote(id);
      if (note) {
        const review = { ...note.review, graduated: false, streak: 0, nextAt: localDate() };
        await DB.putNote({ ...note, updatedAt: new Date().toISOString(), review });
        toast('졸업을 취소했습니다. 오늘 복습할 문제에 들어갑니다.');
      }
      await loadList();
    } catch (error) {
      reportError('졸업을 취소하지 못했습니다.', error);
    }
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
   * restored: 임시 저장에서 되살린 뒤 아직 사용자에게 알리지 않았는지
   */
  const formState = {
    loaded: false, id: null, dirty: false, image: null, autoSubject: null, restored: false,
  };
  let previewUrl = null;

  // 휴대폰 브라우저가 탭을 닫아도 작성 중인 내용이 남도록 IndexedDB에 임시 저장한다.
  const DRAFT_DELAY = 500;
  let draftTimer = 0;

  const draftFieldNames = () =>
    new Set([...fields].map((field) => field.name).filter((name) => name && name !== 'image'));

  function markDirty() {
    formState.dirty = true;
    clearTimeout(draftTimer);
    draftTimer = setTimeout(saveDraft, DRAFT_DELAY);
  }

  async function saveDraft() {
    clearTimeout(draftTimer);
    draftTimer = 0;
    const values = {};
    for (const name of draftFieldNames()) {
      values[name] = name === 'practical' ? fields.practical.checked : fields[name].value;
    }
    const draft = { id: formState.id, values, image: formState.image };
    try {
      await DB.setSetting('draft', draft);
    } catch (error) {
      console.warn('임시 저장 실패, 이미지 없이 다시 시도', error);
      // 그사이 저장하거나 버린 내용을 되살리지 않도록 아직 작성 중일 때만 다시 시도한다.
      if (draft.image && formState.dirty) {
        await DB.setSetting('draft', { ...draft, image: null }).catch(console.warn);
      }
    }
  }

  /** 지난번에 저장하지 못하고 닫힌 작성 내용을 폼에 되살린다. */
  async function restoreDraft() {
    const draft = await DB.getSetting('draft');
    if (!draft) return;

    fillForm(null);
    ensureLanguageOption(draft.values.codeLanguage);
    for (const name of draftFieldNames()) {
      if (name === 'practical') fields.practical.checked = draft.values.practical === true;
      else if (name in draft.values) fields[name].value = draft.values[name];
    }
    setImage(draft.image);
    syncConditionalFields();

    // 수정하던 문제가 그사이 삭제되었으면 새 문제로 이어서 쓴다.
    const exists = draft.id && await DB.getNote(draft.id);
    formState.id = exists ? draft.id : null;
    formState.loaded = true;
    formState.dirty = true;
    formState.restored = true;
    setFormMode(Boolean(exists));
  }

  function discardForm() {
    clearTimeout(draftTimer);
    draftTimer = 0;
    formState.loaded = false;
    formState.id = null;
    formState.dirty = false;
    formState.restored = false;
    DB.setSetting('draft', null).catch((error) => console.warn('임시 저장 삭제 실패', error));
  }

  function setFormMode(isEdit) {
    $('#form-title').textContent = isEdit ? '오답 수정' : '오답 등록';
    $('#form-submit').textContent = isEdit ? '수정 저장' : '저장';
    $('#form-submit-next').hidden = isEdit;
  }

  /** 목록에 없는 언어의 코드를 가져온 경우에도 수정할 때 코드가 지워지지 않게 한다. */
  function ensureLanguageOption(language) {
    const select = fields.codeLanguage;
    if (language && ![...select.options].some((option) => option.value === language)) {
      select.add(new Option(language, language));
    }
  }

  // 사진을 그대로 넣으면 저장 공간과 백업 파일이 금세 커지므로 줄여서 저장한다.
  const IMAGE_KEEP_BYTES = 300 * 1024;
  const IMAGE_MAX_WIDTH = 1600;
  const IMAGE_MAX_PIXELS = 12e6;
  const IMAGE_QUALITY = 0.85;

  let imageTicket = 0;
  let imageTask = Promise.resolve();

  const formatSize = (bytes) => (bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1)}MB`
    : `${Math.max(1, Math.round(bytes / 1024))}KB`);

  /** 크기를 줄인 이미지를 돌려준다. 줄여도 작아지지 않으면 원본을 그대로 쓴다. */
  async function shrinkImage(file) {
    const url = URL.createObjectURL(file);
    try {
      const picture = new Image();
      picture.src = url;
      await picture.decode();

      // 움직이는 GIF와 벡터 이미지는 다시 그리면 망가지므로 그대로 둔다.
      if (file.size <= IMAGE_KEEP_BYTES || /gif|svg/.test(file.type)) return file;

      // 세로로 긴 캡처의 글자가 뭉개지지 않도록 긴 변이 아니라 폭을 기준으로 줄인다.
      const { naturalWidth: width, naturalHeight: height } = picture;
      const scale = Math.min(1, IMAGE_MAX_WIDTH / width, Math.sqrt(IMAGE_MAX_PIXELS / (width * height)));
      const canvas = el('canvas', {
        width: Math.max(1, Math.round(width * scale)),
        height: Math.max(1, Math.round(height * scale)),
      });
      const context = canvas.getContext('2d');
      // JPEG는 투명색이 없어 검게 변하므로 흰 바탕을 먼저 칠한다.
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(picture, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise((resolve) => {
        canvas.toBlob(resolve, 'image/jpeg', IMAGE_QUALITY);
      });
      return blob && blob.size < file.size ? blob : file;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  async function attachImage(file) {
    imageTicket += 1;
    const ticket = imageTicket;
    try {
      const blob = await shrinkImage(file);
      // 줄이는 동안 다른 이미지를 고르거나 폼을 비웠으면 버린다.
      if (ticket !== imageTicket) return;
      setImage({ name: file.name, type: blob.type, blob });
      if (blob !== file) {
        $('#image-size').textContent = `${formatSize(file.size)} → ${formatSize(blob.size)}로 줄임`;
      }
      markDirty();
    } catch (error) {
      if (ticket !== imageTicket) return;
      console.warn(error);
      fields.image.value = '';
      toast('이 브라우저에서 열 수 없는 이미지입니다. JPG나 PNG로 바꿔서 첨부해 주세요.', 6000);
    }
  }

  function setImage(image) {
    imageTicket += 1;
    const hasData = hasImageData(image);
    // 다른 기기에서 받는 중인 이미지는 본문이 없으니 안내만 보여 준다.
    $('#image-size').textContent = hasData ? formatSize(image.blob.size) : (image ? IMAGE_PENDING_TEXT : '');
    formState.image = image;
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = hasData ? URL.createObjectURL(image.blob) : null;

    const preview = $('#image-preview');
    preview.hidden = !image;
    const img = preview.querySelector('img');
    img.hidden = !hasData;
    if (hasData) img.src = previewUrl;
    else img.removeAttribute('src');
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
      ensureLanguageOption(note.question.code && note.question.code.language);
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
    setFormMode(Boolean(note));
  }

  /**
   * 폼 화면을 연다. 열지 않고 다른 화면으로 보냈으면 false를 돌려준다.
   * isCurrent: 불러오는 동안 사용자가 다른 화면으로 옮기지 않았는지 확인하는 함수
   */
  async function openForm(id, isCurrent) {
    if (formState.loaded && formState.dirty) {
      // 작성 중이던 폼으로 돌아온 경우에는 내용을 그대로 둔다.
      if (formState.id === id) {
        if (formState.restored) toast('저장하지 않은 작성 내용을 불러왔습니다.');
        formState.restored = false;
        return true;
      }
      if (!confirm('저장하지 않은 작성 내용이 있습니다. 버리고 이동할까요?')) {
        location.replace(formState.id ? `#edit/${formState.id}` : '#new');
        return false;
      }
      discardForm();
    }

    let note = null;
    if (id) {
      note = await DB.getNote(id);
      if (!isCurrent()) return false;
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
        // 새로 등록하는데 본문이 없는(받는 중) 이미지라면, 이 오답으로는 받을 수 없으니 뺀다.
        // (수정하던 오답이 다른 기기에서 삭제되어 새로 등록되는 경우)
        image: existing || hasImageData(formState.image) ? formState.image : null,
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
    const keepsGoing = event.submitter === $('#form-submit-next');
    const buttons = [$('#form-submit'), $('#form-submit-next')];
    buttons.forEach((button) => { button.disabled = true; });
    try {
      // 이미지를 줄이는 중이면 끝난 뒤에 저장한다.
      await imageTask;
      clearValidity();

      const invalid = findInvalidField();
      if (invalid) {
        const [field, message] = invalid;
        field.setCustomValidity(message);
        field.reportValidity();
        return;
      }

      // 복습 기록이 그사이 바뀌었을 수 있으므로 저장 직전에 다시 읽는다.
      const existing = formState.id ? await DB.getNote(formState.id) : null;
      await DB.putNote(buildNote(existing));
      protectStorage();
      discardForm();
      if (keepsGoing) {
        prepareNextNote();
        toast('등록했습니다. 다음 문제를 입력하세요.');
      } else {
        toast(existing ? '수정했습니다.' : '등록했습니다.');
        location.hash = '#list';
      }
    } catch (error) {
      reportError('저장하지 못했습니다.', error);
    } finally {
      buttons.forEach((button) => { button.disabled = false; });
    }
  }

  /** 출처와 회차만 남기고 폼을 비워 같은 회차의 다음 문제를 바로 입력하게 한다. */
  function prepareNextNote() {
    const site = fields.sourceSite.value;
    const round = fields.sourceRound.value;
    fillForm(null);
    fields.sourceSite.value = site;
    fields.sourceRound.value = round;
    formState.loaded = true;
    window.scrollTo(0, 0);
    fields.sourceNumber.focus();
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
      markDirty();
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
      imageTask = attachImage(file);
    });

    $('#image-remove').addEventListener('click', () => {
      setImage(null);
      markDirty();
    });

    $('#form-cancel').addEventListener('click', () => {
      if (formState.dirty && !confirm('작성 중인 내용을 버릴까요?')) return;
      discardForm();
      location.hash = '#list';
    });

    // 다른 앱으로 넘어가거나 탭을 닫기 직전에 남은 변경을 바로 임시 저장한다.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden' && draftTimer) saveDraft();
    });
    window.addEventListener('beforeunload', (event) => {
      if (draftTimer) event.preventDefault();
    });
  }

  // ---------------------------------------------------------------- 백업

  const BACKUP_APP = 'ipe-cbt-wrongnote';
  const BACKUP_VERSION = 1;
  const BACKUP_REMINDER_DAYS = 7;
  const EXPORT_WARNING = '백업 파일에는 제3자 저작물(문제 원문·이미지)이 포함될 수 있습니다. 개인 보관용으로만 사용하고 공유하지 마세요.';

  let lastBackupAt = null;

  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  }

  function dataUrlToImage({ name, dataUrl }) {
    const comma = dataUrl.indexOf(',');
    const header = /^data:(image\/[\w.+-]+);base64$/.exec(dataUrl.slice(0, comma));
    if (!header) throw new Error('이미지 형식이 올바르지 않습니다.');
    const bytes = Uint8Array.from(atob(dataUrl.slice(comma + 1)), (char) => char.charCodeAt(0));
    return { name: String(name || ''), type: header[1], blob: new Blob([bytes], { type: header[1] }) };
  }

  async function toBackupNote(note) {
    const { image } = note.question;
    if (!image) return note;
    // 아직 받는 중인 이미지는 본문이 없으므로 이미지 없이 내보낸다.
    if (!hasImageData(image)) return { ...note, question: { ...note.question, image: null } };
    const dataUrl = await blobToDataUrl(image.blob);
    return {
      ...note,
      question: { ...note.question, image: { name: image.name, type: image.type, dataUrl } },
    };
  }

  async function exportBackup() {
    try {
      const all = await DB.getAllNotes();
      if (all.length === 0) {
        toast('내보낼 오답이 없습니다.');
        return;
      }
      if (!confirm(EXPORT_WARNING)) return;

      const now = new Date();
      const json = JSON.stringify({
        app: BACKUP_APP,
        version: BACKUP_VERSION,
        exportedAt: now.toISOString(),
        notes: await Promise.all(all.map(toBackupNote)),
      });
      const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
      const link = el('a', {
        href: url, download: `cbt-note-backup-${localDate(0, now).replaceAll('-', '')}.private.json`,
      });
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);

      lastBackupAt = now.toISOString();
      await DB.setSetting('lastBackupAt', lastBackupAt);
      renderSettings();
      await updateBackupBanner();
      toast(`오답 ${all.length}개를 내보냈습니다.`);
    } catch (error) {
      reportError('내보내지 못했습니다.', error);
    }
  }

  /** 백업 파일의 오답 1건을 검사해 저장 형식으로 바꾼다. 꼭 필요한 값이 잘못되면 오류를 던진다. */
  function fromBackupNote(raw) {
    const text = (value) => (typeof value === 'string' ? value : '');
    const count = (value) => (Number.isInteger(value) && value >= 0 ? value : 0);
    const isChoice = (value) => Number.isInteger(value) && value >= 1 && value <= 4;
    const isoDate = (value) => (Number.isNaN(Date.parse(value)) ? new Date() : new Date(value)).toISOString();
    const day = (value) => (/^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null);
    const check = (condition, message) => {
      if (!condition) throw new Error(message);
    };

    const { source, subjects, question } = raw;
    const memo = raw.memo || {};
    const review = raw.review || {};

    check(/^[\w-]{1,64}$/.test(raw.id), 'id가 올바르지 않습니다.');
    check(text(source.site).trim(), '출처가 없습니다.');
    for (const year of Object.keys(SUBJECTS_BY_STANDARD)) {
      check([...SUBJECTS_BY_STANDARD[year], 'none'].includes(subjects[year]), '과목이 올바르지 않습니다.');
    }
    check(isChoice(raw.answer), '정답 번호가 올바르지 않습니다.');
    check(Object.hasOwn(ERROR_TYPES, raw.errorType), '오답 유형이 올바르지 않습니다.');

    const choices = Array.isArray(question.choices) ? question.choices : [];
    return {
      id: raw.id,
      createdAt: isoDate(raw.createdAt),
      updatedAt: isoDate(raw.updatedAt),
      source: { site: source.site, round: text(source.round), number: count(source.number) || null },
      subjects: { 2026: subjects[2026], 2027: subjects[2027] },
      unit: text(raw.unit),
      tags: Array.isArray(raw.tags) ? [...new Set(raw.tags.filter((tag) => text(tag).trim()))] : [],
      question: {
        text: text(question.text),
        choices: [0, 1, 2, 3].map((index) => text(choices[index])),
        code: question.code
          ? { language: text(question.code.language) || '기타', content: text(question.code.content) }
          : null,
        image: question.image ? dataUrlToImage(question.image) : null,
      },
      answer: raw.answer,
      myAnswer: isChoice(raw.myAnswer) ? raw.myAnswer : null,
      errorType: raw.errorType,
      confusion: raw.errorType === 'confusion' && raw.confusion
        ? { a: text(raw.confusion.a), b: text(raw.confusion.b) }
        : null,
      explanation: text(raw.explanation),
      memo: { acronym: text(memo.acronym), summary: text(memo.summary) },
      practical: raw.practical === true,
      importance: [1, 2, 3].includes(raw.importance) ? raw.importance : 1,
      review: {
        count: count(review.count),
        lastAt: day(review.lastAt),
        nextAt: day(review.nextAt) || localDate(1),
        streak: count(review.streak),
        wrongCount: count(review.wrongCount),
        graduated: review.graduated === true,
      },
    };
  }

  function parseBackup(json) {
    let data;
    try {
      data = JSON.parse(json);
    } catch {
      throw new Error('JSON 파일이 아니거나 파일이 손상되었습니다.');
    }
    if (!data || data.app !== BACKUP_APP || !Array.isArray(data.notes)) {
      throw new Error('이 앱의 백업 파일이 아닙니다.');
    }
    if (data.version !== BACKUP_VERSION) throw new Error('지원하지 않는 버전의 백업 파일입니다.');

    const valid = new Map();
    let invalidCount = 0;
    for (const raw of data.notes) {
      try {
        const note = fromBackupNote(raw);
        valid.set(note.id, note);
      } catch (error) {
        console.warn('가져올 수 없는 항목', error);
        invalidCount += 1;
      }
    }
    return { imported: [...valid.values()], invalidCount };
  }

  /** 수정하거나 복습하면 updatedAt이 바뀐다. 같으면 복습을 더 많이 한 쪽을 최근으로 본다. */
  function isNewer(note, other) {
    if (note.updatedAt !== other.updatedAt) return note.updatedAt > other.updatedAt;
    return note.review.count > other.review.count;
  }

  /** 같은 id를 어떻게 처리할지 묻는다. 'newer' | 'overwrite' | 'skip' | ''(취소) */
  function askDuplicate(count) {
    const dialog = $('#duplicate-dialog');
    $('#duplicate-message').textContent = `이미 등록된 문제 ${count}개가 백업 파일에도 있습니다. 어떻게 할까요?`;
    dialog.returnValue = '';
    dialog.showModal();
    return new Promise((resolve) => {
      dialog.addEventListener('close', () => resolve(dialog.returnValue), { once: true });
    });
  }

  async function importBackup(file) {
    const result = $('#import-result');
    result.textContent = '';
    try {
      const { imported, invalidCount } = parseBackup(await file.text());
      const existing = new Map((await DB.getAllNotes()).map((note) => [note.id, note]));
      const duplicateCount = imported.filter((note) => existing.has(note.id)).length;

      const choice = duplicateCount ? await askDuplicate(duplicateCount) : 'overwrite';
      if (!choice) {
        result.textContent = '가져오기를 취소했습니다.';
        return;
      }

      const targets = imported.filter((note) => {
        if (!existing.has(note.id) || choice === 'overwrite') return true;
        return choice === 'newer' && isNewer(note, existing.get(note.id));
      });
      if (targets.length) {
        await DB.putNotes(targets);
        protectStorage();
      }
      await updateBackupBanner();

      const overwritten = targets.filter((note) => existing.has(note.id)).length;
      const skipped = duplicateCount - overwritten;
      result.textContent = [
        `새로 추가 ${targets.length - overwritten}개`,
        overwritten ? `덮어쓰기 ${overwritten}개` : '',
        skipped ? `건너뛰기 ${skipped}개` : '',
        invalidCount ? `형식 오류로 제외 ${invalidCount}개` : '',
      ].filter(Boolean).join(' · ');
    } catch (error) {
      console.error(error);
      result.textContent = `가져오지 못했습니다. ${error.message}`;
    }
  }

  /** 마지막 백업(없으면 처음 사용한 날) 후 7일이 지나면 안내 배너를 띄운다. */
  async function updateBackupBanner() {
    const since = lastBackupAt || (consent && consent.agreedAt);
    const days = since ? Math.floor((Date.now() - Date.parse(since)) / 86400000) : 0;
    const isNeeded = days >= BACKUP_REMINDER_DAYS && (await DB.getAllNoteIds()).some((noteId) => !isSample(noteId));

    $('#backup-banner').hidden = !isNeeded;
    $('#backup-banner-text').textContent = lastBackupAt
      ? `마지막 백업 후 ${days}일이 지났습니다.`
      : '아직 백업한 적이 없습니다.';
  }

  /** 기기 공간이 부족해도 데이터를 지우지 말아 달라고 브라우저에 요청한다. */
  async function protectStorage() {
    if (!navigator.storage || !navigator.storage.persist) return false;
    try {
      return await navigator.storage.persisted() || await navigator.storage.persist();
    } catch (error) {
      console.warn('저장 공간 보호 요청 실패', error);
      return false;
    }
  }

  async function renderStorageStatus() {
    let isProtected = false;
    const isSupported = Boolean(navigator.storage && navigator.storage.persisted);
    if (isSupported) isProtected = await navigator.storage.persisted().catch(() => false);

    $('#protect-button').hidden = !isSupported || isProtected;
    if (isProtected) {
      $('#storage-status').textContent = '켜짐 · 기기 공간이 부족해도 브라우저가 이 앱의 데이터를 자동으로 지우지 않습니다.';
    } else if (isSupported) {
      $('#storage-status').textContent = '꺼짐 · 기기 공간이 부족하면 브라우저가 데이터를 지울 수 있습니다.';
    } else {
      $('#storage-status').textContent = '이 브라우저나 접속 방식에서는 지원하지 않습니다. 백업을 자주 해 두세요.';
    }
  }

  function bindStorage() {
    $('#protect-button').addEventListener('click', async () => {
      const isProtected = await protectStorage();
      await renderStorageStatus();
      if (!isProtected) {
        toast('브라우저가 아직 허용하지 않았습니다. 즐겨찾기나 홈 화면에 추가하면 허용될 수 있습니다.', 6000);
      }
    });
  }

  // ---------------------------------------------------------------- 예시 문제

  const SAMPLE_URL = 'sample/sample-data.json';
  const SAMPLE_SPREAD_DAYS = 10;
  const isSample = (id) => String(id).startsWith('sample-');

  /** 아직 없는 예시 문제만 추가하고 추가한 개수를 돌려준다. */
  async function loadSamples() {
    const response = await fetch(SAMPLE_URL);
    if (!response.ok) throw new Error(`예시 파일을 받지 못했습니다. (${response.status})`);
    const { imported } = parseBackup(await response.text());
    const existing = new Set(await DB.getAllNoteIds());
    const added = imported
      .filter((note) => !existing.has(note.id))
      // 하루에 몰리지 않도록 복습 예정일을 오늘부터 나눠 둔다.
      .map((note, index) => ({
        ...note,
        review: { ...note.review, nextAt: localDate(index % SAMPLE_SPREAD_DAYS) },
      }));
    if (added.length) await DB.putNotes(added);
    return added.length;
  }

  /** 처음 쓰는 사람에게 빈 화면 대신 예시 문제를 보여 준다. 지운 뒤에는 다시 넣지 않는다. */
  async function seedSamples() {
    // 파일로 직접 열면 브라우저가 다른 파일 읽기를 막는다.
    if (location.protocol === 'file:' || await DB.getSetting('samplesSeeded')) return;
    if ((await DB.getAllNoteIds()).length === 0) {
      const count = await loadSamples();
      const { name } = currentRoute();
      if (name !== 'new' && name !== 'edit') await route();
      toast(`예시 문제 ${count}개를 넣어 두었습니다. 설정에서 한 번에 지울 수 있습니다.`, 6000);
    }
    await DB.setSetting('samplesSeeded', true);
  }

  async function renderSampleStatus() {
    const count = (await DB.getAllNoteIds()).filter(isSample).length;
    $('#sample-status').textContent = count
      ? `직접 지어낸 예시 문제 ${count}개가 들어 있습니다.`
      : '예시 문제가 없습니다.';
    $('#sample-delete').disabled = count === 0;
  }

  function bindSamples() {
    $('#sample-load').addEventListener('click', async () => {
      if (location.protocol === 'file:') {
        toast('파일로 연 경우에는 "JSON 가져오기"에서 sample 폴더의 sample-data.json을 선택해 주세요.', 6000);
        return;
      }
      try {
        const count = await loadSamples();
        toast(count ? `예시 문제 ${count}개를 추가했습니다.` : '예시 문제가 이미 모두 들어 있습니다.');
        await renderSampleStatus();
      } catch (error) {
        reportError('예시 문제를 불러오지 못했습니다.', error);
      }
    });

    $('#sample-delete').addEventListener('click', async () => {
      try {
        const ids = (await DB.getAllNoteIds()).filter(isSample);
        if (!confirm(`예시 문제 ${ids.length}개와 그 복습 기록을 지울까요? 직접 등록한 문제는 지우지 않습니다.`)) return;
        await DB.deleteNotes(ids);
        if (formState.id && isSample(formState.id)) discardForm();
        toast(`예시 문제 ${ids.length}개를 지웠습니다.`);
        await renderSampleStatus();
      } catch (error) {
        reportError('예시 문제를 지우지 못했습니다.', error);
      }
    });
  }

  function bindBackup() {
    $('#export-button').addEventListener('click', exportBackup);
    $('#import-file').addEventListener('change', async (event) => {
      const [file] = event.target.files;
      if (file) await importBackup(file);
      await Promise.all([renderSampleStatus(), renderStorageStatus()]);
      // 같은 파일을 다시 골라도 동작하도록 비운다.
      event.target.value = '';
    });
  }

  // ---------------------------------------------------------------- 다크 모드

  function applyTheme(theme) {
    const isDark = theme === 'dark';
    document.documentElement.dataset.theme = theme;
    const toggle = $('#theme-toggle');
    toggle.textContent = isDark ? '☀' : '☾';
    toggle.title = isDark ? '라이트 모드로 전환' : '다크 모드로 전환';
    toggle.setAttribute('aria-label', toggle.title);
  }

  // 직접 고른 적이 없으면 기기 설정을 따른다.
  applyTheme(matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');

  function bindTheme() {
    $('#theme-toggle').addEventListener('click', async () => {
      const theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
      applyTheme(theme);
      try {
        await DB.setSetting('theme', theme);
      } catch (error) {
        reportError('화면 모드를 저장하지 못했습니다.', error);
      }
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
    $('#backup-status').textContent = lastBackupAt
      ? `마지막 백업: ${localDate(0, new Date(lastBackupAt))}`
      : '아직 백업한 적이 없습니다.';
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

  let routeCount = 0;

  async function route() {
    const { name, id } = currentRoute();
    // 불러오는 동안 다른 화면으로 옮겼다면, 늦게 끝난 이전 화면은 표시하지 않는다.
    routeCount += 1;
    const ticket = routeCount;
    const isCurrent = () => ticket === routeCount;
    try {
      if (Object.hasOwn(views, name)) {
        await views[name].render();
        if (isCurrent()) showView(views[name].sectionId, name);
      } else if (name === 'new' || (name === 'edit' && id)) {
        if (await openForm(name === 'edit' ? id : null, isCurrent) && isCurrent()) {
          showView('view-form', name === 'new' ? 'new' : 'list');
        }
      } else if (name === 'settings') {
        renderSettings();
        $('#import-result').textContent = '';
        await Promise.all([renderSampleStatus(), renderStorageStatus()]);
        if (isCurrent()) showView('view-settings', 'settings');
      } else {
        await loadList();
        if (isCurrent()) showView('view-list', 'list');
      }
      await updateBackupBanner();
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
      if (window.SyncUI) window.SyncUI.settingsChanged(standard);
    });
  }

  // ---------------------------------------------------------------- 동기화 연결

  /** 다른 기기에서 바꾼 과목 기준을 적용한다. 동기화로 되돌려 보내지 않는다. */
  async function applyStandard(value) {
    if (value !== '2026' && value !== '2027') return;
    standard = value;
    $('#subject-standard').value = value;
    refreshSubjectFilter();
    await DB.setSetting('subjectStandard', value);
    await refreshView();
  }

  /** 다른 기기의 변경을 받은 뒤, 목록처럼 저장된 오답을 보여 주는 화면만 다시 그린다. */
  async function refreshView() {
    const { name } = currentRoute();
    if (name === 'home' || name === 'list' || name === 'settings') await route();
  }

  /** 폼에서 수정 중인 오답의 id. 새로 쓰는 중이거나 폼을 열지 않았으면 null. */
  const editingId = () => (formState.loaded && formState.id ? formState.id : null);

  let resolveReady;
  const ready = new Promise((resolve) => {
    resolveReady = resolve;
  });

  async function start() {
    try {
      await DB.open();
      consent = (await DB.getSetting('consent')) || null;
      standard = (await DB.getSetting('subjectStandard')) || '2026';
      lastBackupAt = (await DB.getSetting('lastBackupAt')) || null;
      const theme = await DB.getSetting('theme');
      if (theme) applyTheme(theme);
    } catch (error) {
      console.error(error);
      $('#error-detail').textContent = (error && error.message) || '';
      showView('view-error', null);
      resolveReady();
      return;
    }

    $('#subject-standard').value = standard;
    refreshSubjectFilter();
    bindList();
    bindForm();
    bindNotice();
    bindBackup();
    bindSamples();
    bindStorage();
    bindTheme();

    try {
      await restoreDraft();
    } catch (error) {
      reportError('작성 중이던 내용을 불러오지 못했습니다.', error);
    }

    window.addEventListener('hashchange', route);
    await route();
    if (!consent) noticeDialog.showModal();

    try {
      await seedSamples();
    } catch (error) {
      console.warn('예시 문제를 넣지 못했습니다. 다음에 다시 시도합니다.', error);
    }
    resolveReady();
  }

  // review.js 등 뒤에 오는 파일이 화면을 등록한 다음에 시작한다.
  document.addEventListener('DOMContentLoaded', start);

  return {
    ready,
    applyStandard,
    getStandard: () => standard,
    refreshView,
    editingId,
    hasImageData,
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
    isSample,
    choiceText,
    createQuestion,
    createChoices,
    createExplanation,
    registerView,
  };
})();
