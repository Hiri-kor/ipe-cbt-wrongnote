# Firebase 기기 간 동기화 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Google 로그인으로 오답·복습 기록·과목 기준을 PC와 휴대폰 사이에 실시간 동기화하고, 이미지는 원본 그대로 Firestore에 조각으로 나눠 담는다.

**Architecture:** 이 기기의 IndexedDB가 원본이다. `db.js`의 쓰기 함수가 같은 트랜잭션에서 `outbox`에 변경을 적고, `sync.js` 엔진이 이를 원격(Remote 인터페이스)으로 올리고 원격 변경을 받아 적용한다. Firebase 호출은 `firebase-remote.js` 어댑터 한 곳에만 있고, 엔진은 테스트에서 메모리 가짜 원격(`FakeRemote`)으로 검증한다.

**Tech Stack:** 순수 HTML/CSS/JS(일반 `<script>`, 전역 객체), IndexedDB, Web Crypto(`crypto.subtle`), Firebase JS SDK(gstatic ESM, 동적 `import()`), 테스트는 의존성 없는 브라우저 테스트 페이지 + headless Chrome.

**Spec:** `docs/superpowers/specs/2026-12-15-firebase-sync-design.md`

## Global Constraints

- 빌드 과정·npm 의존성 없음. 새 파일도 기존처럼 IIFE로 전역 객체 하나를 만든다(`createDB`, `SyncCore`, `Sync`, `FakeRemote`, `FirebaseRemote`, `SyncUI`).
- Firebase SDK는 로그인해 둔 상태(`syncActive`)일 때만 앱 시작 **후** 동적 `import()`로 불러온다. 앱 시작은 네트워크를 기다리지 않는다.
- Cloud Storage 사용 금지(Spark 요금제). 이미지는 Firestore `Bytes` 조각, 조각 최대 `900000`바이트.
- 한 번에 묶어 쓰는 기준: 쓰기 합계 약 `9_000_000`바이트 이하면 `writeBatch` 하나, 넘으면 조각 → 이미지 정보 → 노트 순서로 따로 쓴다.
- Firestore 경로: `users/{uid}`, `users/{uid}/notes/{noteId}`, `users/{uid}/images/{noteId}`, `users/{uid}/images/{noteId}/parts/{i}`.
- 예시 문제(id가 `sample-`로 시작)는 올리지 않는다.
- 충돌: 오답 단위, `changedAt`(ISO 문자열)이 큰 쪽이 이긴다. 같으면 원격을 적용한다.
- 삭제된 오답은 원격에 `{ id, deleted: true, changedAt, serverAt }`로 남기고 지우지 않는다. 클라우드 이미지 정보·조각은 어떤 경우에도 지우지 않는다(설계 비목표).
- 로그인은 `signInWithPopup`. `location.protocol === 'file:'`이면 동기화 메뉴를 비활성화한다.
- 화면 문구는 한국어. 상태 문구: `동기화됨` / `동기화 중…` / `오프라인 (변경 n건 대기)` / `동기화 오류` / `다시 로그인 필요`.
- 커밋 메시지는 한국어, Claude 귀속 줄(`Co-Authored-By` 등) 넣지 않음.

**설계에서 단순화한 두 가지 (사용자 확인 받음 전제, 다르면 Task 3·4만 바뀜)**
1. 설계 6.5 받기 5단계: 이미지를 받는 동안 예전 이미지를 두지 않고 항상 "이미지 받는 중…"을 표시한다. 예전 Blob을 두면, 받기 전에 그 오답을 복습할 때 예전 이미지가 새 이미지를 덮어쓰는 문제가 생긴다.
2. 설계 6.4 로그아웃: `syncUid`를 지우지 않고 `syncActive`만 끈다. 로그아웃 중에도 `outbox` 기록을 계속하므로, 다시 로그인하면 그동안의 수정·삭제가 올라간다. 지운 오답이 되살아나지 않는다. 다른 계정으로 로그인할 때만 합칠지 묻는다.

## 로컬 설정 키 (`settings` 스토어)

| 키 | 값 | 쓰는 곳 |
|---|---|---|
| `syncUid` | 연결된 계정 uid(로그아웃해도 유지) | Task 1(추적 여부 판단), Task 3 |
| `syncEmail` | 표시용 이메일 | Task 3, 4 |
| `syncActive` | `true`면 시작할 때 Firebase를 불러와 세션 복원 | Task 3, 4 |
| `syncCheckpoint:<uid>` | 마지막으로 적용한 `serverAt`(밀리초 숫자) | Task 3 |
| `settingsChangedAt` | 과목 기준을 마지막으로 바꾼 시각(ISO) | Task 3 |
| `settingsDirty` | 과목 기준을 아직 못 올렸으면 `true` | Task 3 |

## Review Focus

1. **이미지를 받는 중인 오답을 복습하거나 수정해 저장** → 원격 이미지를 덮어쓰지 않고, 노트만 그 `hash`로 올라가야 한다. (Task 3 `pending image is not re-uploaded`)
2. **업로드가 중간에 끊겨 조각 버전이 섞인 상태에서 다른 기기가 받음** → 깨진 이미지를 저장하지 않고 "받는 중"을 유지해야 한다. (Task 2 `joinImage rejects mixed versions`)
3. **올리는 도중 같은 오답을 또 수정** → 새 변경이 `outbox`에 남아 다음에 올라가야 한다. (Task 1 `clearOutbox keeps newer change`)
4. **로그아웃 중 지운 오답, 그 뒤 같은 계정으로 다시 로그인** → 다른 기기에서도 지워지고, 되살아나지 않아야 한다. (Task 3 `delete while signed out propagates on re-login`)
5. **체크포인트(`>=`)로 같은 원격 변경을 다시 받음** → 결과가 바뀌지 않고, 그보다 새로운 로컬 대기 변경도 지워지지 않아야 한다. (Task 3 `redelivery is harmless`)

---

## 테스트 실행 방법 (모든 Task 공통)

```bash
"/c/Program Files/Google/Chrome/Application/chrome.exe" --headless=new --disable-gpu \
  --allow-file-access-from-files --virtual-time-budget=60000 --dump-dom \
  "file:///C:/Users/child/Desktop/ipe-cbt-wrongnote/tests/index.html" \
  | grep -o '<p id="summary">[^<]*' ; \
"/c/Program Files/Google/Chrome/Application/chrome.exe" --headless=new --disable-gpu \
  --allow-file-access-from-files --virtual-time-budget=60000 --dump-dom \
  "file:///C:/Users/child/Desktop/ipe-cbt-wrongnote/tests/index.html" \
  | grep -o '<li class="fail">[^<]*'
```

통과 기준: `<p id="summary">PASS n FAIL 0`이고, 두 번째 명령 출력이 비어 있다. 아래에서는 이 명령을 **"테스트 실행"**이라 부른다.

---

### Task 1: 테스트 페이지와 로컬 저장소 확장 (`db.js`)

**Files:**
- Create: `tests/index.html`, `tests/harness.js`, `tests/db.test.js`
- Modify: `js/db.js`

**Interfaces:**
- Produces (`tests/harness.js`, 전역):
  - `test(name: string, fn: () => Promise<void>|void)`. 등록만 하고, 페이지 끝의 `runTests()`가 순서대로 실행한다.
  - `assert(cond, message)`, `assertEqual(actual, expected, message)`. `assertEqual`은 `JSON.stringify`로 비교한다.
  - `runTests()`는 결과를 `<p id="summary">PASS n FAIL m</p>`에 쓰고, 실패한 테스트마다 `<li class="fail">이름: 메시지</li>`를 추가한다.
- Produces (`js/db.js`, 전역):
  - `createDB(name: string)`는 아래 메서드를 가진 저장소를 돌려준다. `const DB = createDB('ipe-cbt-wrongnote')`로 기존 전역 `DB`를 유지한다.
  - 기존 메서드는 이름과 동작을 유지한다: `open`, `getAllNotes`, `getNote`, `putNote`, `putNotes`, `getAllNoteIds`, `deleteNotes`, `deleteNote`, `getSetting`, `setSetting`.
  - `setTracking(on: boolean): void`, `isTracking(): boolean`
    - 추적 초기값은 `open()`할 때 설정 `syncUid`가 있는지로 정한다.
    - 추적 중이면 `putNote(s)`/`deleteNote(s)`가 같은 트랜잭션에서 `outbox`에 `{ id, op: 'put'|'delete', changedAt: new Date().toISOString() }`를 덮어쓴다. id가 `sample-`로 시작하면 쓰지 않는다.
  - `onLocalChange(cb: () => void): void`. 추적된 쓰기가 커밋된 뒤 호출한다.
  - `getOutbox(): Promise<Array<{id, op, changedAt}>>`
  - `clearOutbox(id: string, changedAt: string): Promise<void>`. 저장된 항목의 `changedAt`이 같을 때만 지운다.
  - `enqueueAll(): Promise<number>`. 예시가 아닌 모든 오답을 `{ id, op: 'put', changedAt: note.updatedAt }`로 넣고 개수를 돌려준다.
  - `applyRemote({ puts = [], deleteIds = [], clear = [] }): Promise<void>`
    - 한 트랜잭션으로 처리하고 `outbox`에는 쓰지 않는다.
    - `deleteIds`는 노트와 `syncState`를 함께 지운다.
    - `clear`는 `[{id, changedAt}]` 목록으로, `clearOutbox`와 같은 조건으로 지운다.
  - `getSyncState(id): Promise<{id, imageHash}|undefined>`, `setSyncState(row: {id, imageHash}): Promise<void>`
  - `setImageIfPending(id, hash, blob): Promise<boolean>`
    - 노트의 `question.image`가 `{ hash, blob: null }`이고 그 해시가 같을 때만 `blob`을 채운다. 같은 트랜잭션에서 `syncState.imageHash = hash`로 바꾸고 `true`를 돌려준다.
    - 그 밖의 경우에는 아무것도 하지 않고 `false`를 돌려준다.
  - `close(): void`. 연결을 닫는다. 테스트에서 DB를 지우기 전에 쓴다.
- DB 버전 `2`. `onupgradeneeded`에서 `outbox`(keyPath `id`)와 `syncState`(keyPath `id`)를 없으면 만든다. 기존 `notes`·`settings`는 그대로 둔다.

- [ ] **Step 1: 테스트 페이지와 하네스를 만든다**

`tests/index.html`은 다음 순서로 불러온다.
1. `harness.js`
2. `../js/db.js`
3. 이후 Task에서 만드는 `../js/sync-core.js`, `fake-remote.js`, `../js/sync.js` 자리(아직 없는 파일은 이 Task에서는 넣지 않는다)
4. `*.test.js`
5. 인라인 `runTests()`

각 테스트 파일은 고유한 DB 이름(`'t-' + Math.random()`)으로 `createDB`를 쓴다.

- [ ] **Step 2: 실패하는 테스트를 쓴다 (`tests/db.test.js`)**

```js
const note = (id, extra = {}) => ({ id, updatedAt: '2026-01-01T00:00:00.000Z',
  question: { text: id, choices: ['', '', '', ''], code: null, image: null }, review: {}, ...extra });

test('tracking off writes no outbox', async () => {
  const db = createDB(uniq()); await db.putNote(note('a'));
  assertEqual(await db.getOutbox(), []);
});
test('tracking on records put and delete, last one wins', async () => {
  const db = createDB(uniq()); await db.open(); db.setTracking(true);
  await db.putNote(note('a')); await db.deleteNote('a');
  const box = await db.getOutbox();
  assertEqual(box.map((r) => [r.id, r.op]), [['a', 'delete']]);
});
test('sample notes are never tracked', async () => {
  const db = createDB(uniq()); await db.open(); db.setTracking(true);
  await db.putNotes([note('sample-1'), note('b')]); await db.deleteNotes(['sample-1']);
  assertEqual((await db.getOutbox()).map((r) => r.id), ['b']);
});
test('tracking starts on when syncUid exists', async () => {
  const name = uniq(); const a = createDB(name); await a.setSetting('syncUid', 'u1'); a.close();
  const b = createDB(name); await b.open(); assert(b.isTracking(), 'tracking');
});
test('clearOutbox keeps newer change', async () => {
  const db = createDB(uniq()); await db.open(); db.setTracking(true);
  await db.putNote(note('a')); const [first] = await db.getOutbox();
  await new Promise((r) => setTimeout(r, 5)); await db.putNote(note('a', { unit: 'x' }));
  await db.clearOutbox('a', first.changedAt);
  assertEqual((await db.getOutbox()).length, 1);
});
test('applyRemote does not enqueue and deletes syncState', async () => {
  const db = createDB(uniq()); await db.open(); db.setTracking(true);
  await db.setSyncState({ id: 'a', imageHash: 'h' });
  await db.applyRemote({ puts: [note('b')], deleteIds: ['a'] });
  assertEqual(await db.getOutbox(), []);
  assertEqual(await db.getSyncState('a'), undefined);
  assert(await db.getNote('b'), 'b saved');
});
test('enqueueAll uses updatedAt and skips samples', async () => {
  const db = createDB(uniq()); await db.putNotes([note('a'), note('sample-x')]);
  assertEqual(await db.enqueueAll(), 1);
  assertEqual(await db.getOutbox(), [{ id: 'a', op: 'put', changedAt: '2026-01-01T00:00:00.000Z' }]);
});
test('setImageIfPending fills only matching pending image', async () => {
  const db = createDB(uniq());
  const pending = { name: 'p.jpg', type: 'image/jpeg', hash: 'h1', blob: null };
  await db.putNote(note('a', { question: { text: '', choices: [], code: null, image: pending } }));
  assertEqual(await db.setImageIfPending('a', 'h2', new Blob(['x'])), false);
  assertEqual(await db.setImageIfPending('a', 'h1', new Blob(['x'])), true);
  assertEqual((await db.getNote('a')).question.image.blob.size, 1);
  assertEqual((await db.getSyncState('a')).imageHash, 'h1');
});
test('upgrade from version 1 keeps notes', async () => {
  const name = uniq();
  await new Promise((resolve, reject) => {
    const req = indexedDB.open(name, 1);
    req.onupgradeneeded = () => { req.result.createObjectStore('notes', { keyPath: 'id' });
      req.result.createObjectStore('settings', { keyPath: 'key' }); };
    req.onsuccess = () => { const tx = req.result.transaction('notes', 'readwrite');
      tx.objectStore('notes').put(note('old')); tx.oncomplete = () => { req.result.close(); resolve(); }; };
    req.onerror = () => reject(req.error);
  });
  const db = createDB(name);
  assert(await db.getNote('old'), 'old note kept'); assertEqual(await db.getOutbox(), []);
});
```

(`uniq()`는 하네스에 둔다: `() => 't-' + Math.random().toString(36).slice(2)`.)

- [ ] **Step 3: 테스트를 실행해 실패하는지 확인한다**

"테스트 실행"을 한다. 예상 결과: `createDB is not defined`로 FAIL. **이 단계에서 summary 줄이 출력되는 것까지 확인한다.** 출력되지 않으면 `--virtual-time-budget`을 늘리거나 `--run-all-compositor-stages-before-draw`를 추가한다. 그래도 안 되면 브라우저로 `tests/index.html`을 직접 열어 확인하는 방식으로 바꾸고, 이 문서의 실행 방법을 고친다.

- [ ] **Step 4: `js/db.js`를 `createDB(name)` 팩토리로 바꾸고 위 메서드를 구현한다**

- 여러 스토어를 쓰는 쓰기는 `db.transaction([NOTES, OUTBOX], 'readwrite')`처럼 하나의 트랜잭션으로 묶는다.
- 기존 `run()` 헬퍼는 스토어 이름 배열도 받도록 넓힌다.
- `unknownError`와 `onversionchange` 처리는 유지한다.

- [ ] **Step 5: 테스트를 실행해 통과하는지 확인한다**

"테스트 실행"을 한다. 예상: `FAIL 0`. 그다음 `index.html`을 브라우저로 열어 목록·등록·삭제가 전처럼 되는지 직접 확인한다. 이미 v1 DB가 있는 브라우저에서도 확인한다.

- [ ] **Step 6: 커밋**

```bash
git add tests/index.html tests/harness.js tests/db.test.js js/db.js
git commit -m "동기화용 outbox·syncState 저장소와 브라우저 테스트 페이지 추가"
```

---

### Task 2: 동기화 순수 함수 (`sync-core.js`)

**Files:**
- Create: `js/sync-core.js`, `tests/sync-core.test.js`
- Modify: `tests/index.html` (스크립트 추가)

**Interfaces:**
- Produces (전역 `SyncCore`):
  - `PART_SIZE = 900000`
  - `isSample(id): boolean`. id가 `sample-`로 시작하는지 본다.
  - `sha256Hex(blob: Blob): Promise<string>`. 소문자 hex.
  - `splitBytes(bytes: Uint8Array, size = PART_SIZE): Uint8Array[]`. 빈 입력이면 `[]`.
  - `makeImageUpload(image: {name, type, blob}, hash): Promise<ImageUpload>`
    - `ImageUpload = { meta: { name, type, size, hash, partCount }, parts: Uint8Array[] }`
  - `joinImage(meta, parts: Array<{hash, data: Uint8Array}>): Promise<Blob|null>`
    - 다음 중 하나라도 해당하면 `null`을 돌려준다: 개수가 `meta.partCount`와 다름, 어떤 조각의 `hash`가 `meta.hash`와 다름, 이어 붙인 결과의 SHA-256이 `meta.hash`와 다름.
    - 정상이면 `type: meta.type`인 Blob을 돌려준다.
  - `decideIncoming(remoteDoc: {changedAt}, pending?: {changedAt}): 'apply'|'keepLocal'`
    - `pending`이 없거나 `remoteDoc.changedAt >= pending.changedAt`이면 `'apply'`.
  - `toRemoteNote(note, changedAt, imageHash: string|null): RemoteNoteDoc`
    - 노트를 복사하되 `question.image`는 `imageHash`가 있으면 `{ name, type, hash: imageHash }`, 없으면 `null`.
    - `changedAt`과 `deleted: false`를 붙인다. `blob`은 절대 포함하지 않는다.
  - `tombstone(id, changedAt)`는 `{ id, deleted: true, changedAt }`를 돌려준다.
  - `fromRemoteNote(doc, local?: Note, syncedHash?: string): Note`
    - `changedAt`·`deleted`·`serverAt`을 제거한다.
    - 이미지는 다음처럼 정한다.
      - 원격이 `null`이면 `null`.
      - 로컬에 `blob`이 있고 `syncedHash === doc.question.image.hash`이면 로컬 이미지 객체에 `hash`를 붙여 유지한다.
      - 그 밖에는 `{ name, type, hash, blob: null }`(받는 중).

- [ ] **Step 1: 실패하는 테스트를 쓴다 (`tests/sync-core.test.js`)**

```js
test('sha256Hex known vector', async () => {
  assertEqual(await SyncCore.sha256Hex(new Blob(['abc'])),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});
test('splitBytes sizes', () => {
  assertEqual(SyncCore.splitBytes(new Uint8Array(2000000)).map((p) => p.length), [900000, 900000, 200000]);
  assertEqual(SyncCore.splitBytes(new Uint8Array(0)), []);
});
test('image round trip is byte-identical', async () => {
  const bytes = crypto.getRandomValues(new Uint8Array(60000)); // getRandomValues 한도 65536
  const blob = new Blob([bytes, bytes, bytes, bytes, bytes, bytes, bytes, bytes, bytes, bytes,
    bytes, bytes, bytes, bytes, bytes, bytes], { type: 'image/jpeg' }); // 960,000바이트 → 2조각
  const hash = await SyncCore.sha256Hex(blob);
  const up = await SyncCore.makeImageUpload({ name: 'a.jpg', type: 'image/jpeg', blob }, hash);
  assertEqual(up.meta.partCount, 2);
  const back = await SyncCore.joinImage(up.meta, up.parts.map((data) => ({ hash, data })));
  assertEqual(await SyncCore.sha256Hex(back), hash); assertEqual(back.type, 'image/jpeg');
});
test('joinImage rejects mixed versions', async () => {
  const meta = { name: 'a', type: 'image/jpeg', size: 2, hash: 'h', partCount: 2 };
  assertEqual(await SyncCore.joinImage(meta, [{ hash: 'h', data: new Uint8Array([1]) },
    { hash: 'old', data: new Uint8Array([2]) }]), null);
  assertEqual(await SyncCore.joinImage(meta, [{ hash: 'h', data: new Uint8Array([1]) }]), null);
});
test('joinImage rejects corrupted bytes', async () => {
  const blob = new Blob(['hello']); const hash = await SyncCore.sha256Hex(blob);
  const meta = { name: 'a', type: '', size: 5, hash, partCount: 1 };
  assertEqual(await SyncCore.joinImage(meta, [{ hash, data: new TextEncoder().encode('hellO') }]), null);
});
test('decideIncoming', () => {
  assertEqual(SyncCore.decideIncoming({ changedAt: '2026-01-02' }), 'apply');
  assertEqual(SyncCore.decideIncoming({ changedAt: '2026-01-02' }, { changedAt: '2026-01-02' }), 'apply');
  assertEqual(SyncCore.decideIncoming({ changedAt: '2026-01-01' }, { changedAt: '2026-01-02' }), 'keepLocal');
});
test('toRemoteNote strips blob', () => {
  const n = { id: 'a', question: { text: 't', image: { name: 'n', type: 'image/jpeg', blob: new Blob(['x']) } } };
  const doc = SyncCore.toRemoteNote(n, 'c', 'h');
  assertEqual(doc.question.image, { name: 'n', type: 'image/jpeg', hash: 'h' });
  assertEqual([doc.changedAt, doc.deleted], ['c', false]);
  assert(n.question.image.blob, 'input not mutated');
});
test('fromRemoteNote image rules', () => {
  const doc = { id: 'a', changedAt: 'c', deleted: false, serverAt: 1,
    question: { image: { name: 'n', type: 't', hash: 'h' } } };
  const blob = new Blob(['x']);
  const kept = SyncCore.fromRemoteNote(doc, { question: { image: { name: 'n', type: 't', blob } } }, 'h');
  assertEqual(kept.question.image.blob, blob);
  assertEqual(['changedAt', 'deleted', 'serverAt'].filter((k) => k in kept), []);
  assertEqual(SyncCore.fromRemoteNote(doc, undefined, undefined).question.image,
    { name: 'n', type: 't', hash: 'h', blob: null });
  assertEqual(SyncCore.fromRemoteNote({ ...doc, question: { image: null } }).question.image, null);
});
```

- [ ] **Step 2: 테스트를 실행해 실패하는지 확인한다.** 예상: `SyncCore is not defined`.
- [ ] **Step 3: `js/sync-core.js`를 구현하고 `tests/index.html`에 `../js/sync-core.js`와 테스트 파일을 추가한다**
- [ ] **Step 4: 테스트를 실행해 통과하는지 확인한다.** 예상: `FAIL 0`.
- [ ] **Step 5: 커밋**

```bash
git add js/sync-core.js tests/sync-core.test.js tests/index.html
git commit -m "이미지 조각 나누기·합치기와 충돌 판정 함수 추가"
```

---

### Task 3: 동기화 엔진 (`sync.js`)과 가짜 원격

**Files:**
- Create: `js/sync.js`, `tests/fake-remote.js`, `tests/sync.test.js`
- Modify: `tests/index.html`

**Interfaces:**
- Consumes: Task 1의 저장소 메서드, Task 2의 `SyncCore` 전부.
- Remote 인터페이스. `FakeRemote`와 Task 5의 `FirebaseRemote`가 똑같이 구현한다.
  - `onAuth(cb: (user: {uid, email}|null) => void): () => void`. 첫 호출로 복원된 세션을 알린다.
  - `signIn(): Promise<{uid, email}>`, `signOut(): Promise<void>`
  - `watchNotes(uid, sinceMs: number, onBatch: (changes: Array<{id, data, serverAt: number}>) => Promise<void>, onError: (e) => void): () => void`
    - `sinceMs` 이상(`>=`)인 `serverAt`만 보낸다. 자기 기기의 확정 전 쓰기는 보내지 않는다.
  - `watchUser(uid, onData: (data: {subjectStandard, settingsChangedAt}|null) => Promise<void>, onError): () => void`
  - `pushNote(uid, doc: RemoteNoteDoc, image: ImageUpload|null): Promise<void>`
  - `fetchImage(uid, id): Promise<{ meta, parts: Array<{hash, data: Uint8Array}> }|null>`
  - `pushSettings(uid, data: {subjectStandard, settingsChangedAt}): Promise<void>`
- Produces (`tests/fake-remote.js`, 전역 `FakeRemote`):
  - `new FakeRemote()`. 메모리 저장, `serverAt`은 1씩 증가하는 숫자.
  - 테스트용 메서드:
    - `deliver(): Promise<void>`. 대기 중인 변경을 모든 구독자에게 보내고 끝날 때까지 기다린다. 자동 전달은 하지 않는다.
    - `failNext(n)`. 다음 n번의 `push*`를 거절한다.
    - `partWrites`. 지금까지 쓴 조각 수.
    - `notes`, `images`(Map).
    - `user`. `signIn`이 돌려줄 값, 기본 `{ uid: 'u1', email: 'me@example.com' }`.
  - 여러 엔진이 같은 `FakeRemote`를 공유하면 두 기기를 흉내 낼 수 있다.
- Produces (`js/sync.js`, 전역 `Sync`):
  - `Sync.create({ db, remote, hooks, flushDelayMs = 1000 })`. `flushDelayMs: null`이면 자동으로 올리지 않는다(테스트용).
  - `hooks`:
    - `applyStandard(value): Promise<void>`
    - `getStandard(): string`
    - `refreshView(): Promise<void>`
    - `editingId(): string|null`
    - `toast(msg): void`
    - `confirm(msg): boolean`
  - 반환하는 엔진:
    - `signIn(): Promise<boolean>`
    - `resume(): Promise<void>`. `syncActive`일 때 시작 시 호출한다. 세션이 없으면 상태를 `needs-login`으로 둔다.
    - `signOut(): Promise<void>`
    - `flush(): Promise<void>`
    - `syncNow(): Promise<void>`. 올리기와 받는 중인 이미지 다시 받기를 한다.
    - `settingsChanged(value): Promise<void>`
    - `stop(): void`
    - `getStatus(): { state, pending, email, lastSyncedAt }`
      - `state ∈ 'off'|'syncing'|'synced'|'offline'|'error'|'needs-login'`
    - `onStatus(cb): void`

**동작 (설계 6.4·6.5를 이 인터페이스로 옮긴 것)**
- **`signIn`**
  1. `remote.signIn()`으로 로그인한다.
  2. 저장된 `syncUid`가 다른 계정이면 `hooks.confirm('다른 Google 계정입니다. 이 기기의 오답을 이 계정에 합칠까요?')`로 묻는다. 거절하면 `remote.signOut()` 후 `false`를 돌려준다.
  3. `syncUid`·`syncEmail`·`syncActive=true`를 저장하고 `db.setTracking(true)`를 켠다.
  4. `syncCheckpoint:<uid>`가 없거나 계정이 바뀌었으면 `db.enqueueAll()`을 하고 체크포인트를 0으로 둔다.
  5. 구독을 시작하고 `flush`를 한다.
- **받기**
  - `onBatch`에서 `outbox`를 Map으로 만든다.
  - 변경마다 `decideIncoming`으로 판정한다. `apply`면 `deleted`인지에 따라 `deleteIds` 또는 `fromRemoteNote(data, local, syncState?.imageHash)`를 모으고, 대기 항목이 있으면 `clear`에 넣는다.
  - `applyRemote`로 한 번에 저장한다. 체크포인트는 묶음의 최대 `serverAt`으로 올린다.
  - 그다음 `refreshView()`를 부른다.
  - `editingId()`가 지워진 id에 들어 있으면 `toast('편집 중인 오답이 다른 기기에서 삭제되었습니다. 저장하면 새로 등록됩니다.')`를 띄운다.
  - 마지막으로 받는 중인 이미지를 받는다.
- **받는 중인 이미지 받기**
  - 모든 노트 중 `question.image`가 있고 `blob === null`인 것마다 `fetchImage`로 받는다.
  - 정보 문서의 `hash`가 노트와 같을 때만 `joinImage`로 합친다. 결과가 있으면 `setImageIfPending`으로 저장한다. 실패하면 조용히 다음 기회로 넘긴다.
- **`flush`**
  - `outbox`를 순서대로 처리하고, 하나라도 실패하면 멈춘다. 이미 돌고 있으면 끝난 뒤 한 번 더 돈다.
  - `delete` 항목이거나 노트가 없으면 `tombstone`을 올린다.
  - `put` 항목이면 이미지를 이렇게 처리한다.
    - `blob`이 있으면 `sha256Hex`로 해시를 구한다. `syncState.imageHash`와 다를 때만 `makeImageUpload`로 올릴 데이터를 만든다.
    - `blob`이 `null`이면 `image.hash`를 쓰고 업로드는 하지 않는다.
  - 성공하면 `clearOutbox(id, changedAt)`를 하고, 업로드했으면 `setSyncState`도 한다.
  - `settingsDirty`가 있으면 `pushSettings`도 한다.
  - 실패하면 `navigator.onLine`에 따라 상태를 `offline` 또는 `error`로 둔다.
- **`db.onLocalChange`** → `flushDelayMs` 뒤에 `flush`를 한다. 모아 두었다가 한 번만 부른다.
- **과목 기준**
  - `settingsChanged`: `settingsChangedAt`=지금, `settingsDirty=true`를 저장한 뒤 `pushSettings`를 한다. 성공하면 `settingsDirty`를 지운다.
  - `watchUser`로 받은 `settingsChangedAt`이 로컬보다 크면 `applyStandard`를 하고, 로컬 `settingsChangedAt`을 그 값으로 바꾼다.
- **`signOut`**: 구독을 끊고, `remote.signOut()`을 하고, `syncActive=false`로 둔다. `syncUid`와 추적은 유지한다. 상태는 `off`.
- **`resume`**: `onAuth` 첫 값이 `null`이면 `needs-login`, 사용자가 있으면 구독을 시작하고 `flush`를 한다.

- [ ] **Step 1: `tests/fake-remote.js`를 만든다** (위 인터페이스대로. 원격 저장은 `structuredClone`으로 복사해 기기 간 객체 공유를 막는다.)

- [ ] **Step 2: 실패하는 테스트를 쓴다 (`tests/sync.test.js`)**

공통 준비: `device(remote)`는 새 `createDB(uniq())`와 `Sync.create({ db, remote, hooks, flushDelayMs: null })`를 만든다. `hooks`는 호출을 기록하는 가짜다. 기본으로 `confirm`은 `true`, `getStandard`는 `'2026'`.

```js
test('local put reaches other device', async () => {
  const r = new FakeRemote(); const A = await device(r); const B = await device(r);
  await A.sync.signIn(); await B.sync.signIn();
  await A.db.putNote(note('a')); await A.sync.flush(); await r.deliver();
  assert(await B.db.getNote('a'), 'B has a'); assertEqual(await A.db.getOutbox(), []);
});
test('newer change wins in both directions', async () => {
  // A가 오프라인에서 수정(changedAt 늦음), B가 먼저 수정·업로드 → A가 받은 뒤 올림 → B가 A 값을 받음
  // 반대로 A의 대기 변경이 더 오래되면 원격이 적용되고 A outbox가 비워짐
});
test('delete propagates and is not resurrected by stale device', async () => {
  // A 삭제 → B 반영. B가 삭제 전에 받은 같은 노트를 outbox 없이 들고 있어도 다시 올라가지 않음
});
test('multi-part image arrives byte-identical', async () => {
  // A에 960,000바이트 이미지 노트 → B: deliver 직후 image.blob === null(받는 중),
  // 받는 중 이미지 처리 후 sha256Hex(B blob) === sha256Hex(A blob), r.partWrites === 2
});
test('review update does not re-upload image', async () => {
  // 이미지 노트 올린 뒤 review만 바꿔 putNote → flush → r.partWrites 그대로
});
test('pending image is not re-uploaded', async () => {
  // B가 받는 중 상태(blob null)에서 putNote(review 변경) → flush →
  // 원격 note.question.image.hash 그대로, r.partWrites 그대로, 원격 이미지 바이트 그대로
});
test('offline push keeps outbox and recovers', async () => {
  // r.failNext(1) → flush → outbox 1건, getStatus().state === 'offline' 또는 'error' → flush → outbox 0
});
test('first sign-in merges both sides', async () => {
  // A(로그인 전) 노트 x, 원격에 B가 올린 y → A.signIn → A에 x,y / 원격에 x,y
});
test('different account asks before merging', async () => {
  // A syncUid='old', r.user={uid:'u2'}, hooks.confirm → false: signIn() === false, 추적 대상 그대로, 원격 비어 있음
});
test('delete while signed out propagates on re-login', async () => {
  // A,B 동기화 → A.signOut → A 삭제 → A.signIn(같은 uid) → B에서 사라짐
});
test('redelivery is harmless', async () => {
  // 같은 변경 두 번 deliver(체크포인트 >=) → 노트 그대로, 더 새로운 로컬 대기 변경은 outbox에 남음
});
test('sample notes stay local', async () => {
  // sample-1 putNote → flush → r.notes에 없음
});
test('subject standard syncs', async () => {
  // A.settingsChanged('2027') → deliver → B hooks.applyStandard 호출 인자 '2027'
});
test('editing note deleted elsewhere shows toast', async () => {
  // B hooks.editingId → 'a', A가 a 삭제 → deliver → B toast 메시지 일치
});
```

각 테스트의 주석 줄은 그대로 assertion으로 옮긴다(값은 주석에 적힌 것).

- [ ] **Step 3: 테스트를 실행해 실패하는지 확인한다.** 예상: `Sync is not defined`.
- [ ] **Step 4: `js/sync.js`를 위 동작대로 구현하고 `tests/index.html`에 스크립트와 테스트를 추가한다**
- [ ] **Step 5: 테스트를 실행해 통과하는지 확인한다.** 예상: `FAIL 0`.
- [ ] **Step 6: 커밋**

```bash
git add js/sync.js tests/fake-remote.js tests/sync.test.js tests/index.html
git commit -m "오답 동기화 엔진과 가짜 원격 테스트 추가"
```

---

### Task 4: 앱 화면 연결 (헤더 상태, 설정 패널, 받는 중 이미지)

**Files:**
- Create: `js/sync-ui.js`
- Modify: `js/app.js`, `index.html`, `css/style.css`

**Interfaces:**
- Consumes: `Sync.create`, 엔진 메서드(Task 3), `window.FirebaseRemote`(Task 5). 이 Task에서는 없을 수 있으므로 없으면 로그인 버튼을 비활성화한다.
- Produces (`App`에 추가로 내보냄):
  - `ready: Promise<void>`. `start()` 끝에서 resolve한다. 시작에 실패해도 resolve한다.
  - `applyStandard(value): Promise<void>`. `standard`·셀렉트 값을 바꾸고, 필터와 설정 저장, 현재 화면 다시 그리기를 한다. 동기화로 되돌려 보내지는 **않는다**.
  - `refreshView(): Promise<void>`. 현재 화면이 홈·목록·설정이면 `route()`를 다시 부른다.
  - `editingId(): string|null`. 폼이 열려 있고 수정 중이면 `formState.id`.
  - `hasImageData(image): boolean`. `Boolean(image && image.blob)`.
- `index.html`
  - `.header-inner`에 `<button type="button" class="sync-status" id="sync-status" hidden></button>`를 추가한다.
  - 설정 화면 맨 위에 `<div class="panel" id="sync-panel">`를 추가한다. 설계 6.1의 두 상태 문구와 버튼 `#sync-login`, `#sync-now`, `#sync-logout`, 그리고 `#sync-info`(이메일·마지막 동기화·uid)를 둔다.
  - 최종 스크립트 순서: `db.js`, `app.js`, `review.js`, `stats.js`, `firebase-config.js`, `sync-core.js`, `sync.js`, `firebase-remote.js`, `sync-ui.js`. `firebase-config.js`와 `firebase-remote.js` 태그는 그 파일을 만드는 Task 5에서 추가한다.

- [ ] **Step 1: `app.js`에서 이미지가 없을 수 있는 세 곳을 고친다**
  - `createQuestion`(`js/app.js:286`): `hasImageData`가 거짓이면 `<p class="image-pending">이미지 받는 중…</p>`를 그린다.
  - 폼 미리보기(`js/app.js:526-529`): 크기 표시를 비우고 같은 문구를 보여 준다.
  - 내보내기 `toBackupNote`(`js/app.js:856`): 받는 중 이미지는 `image: null`로 내보낸다.
- [ ] **Step 2: `App.ready`, `applyStandard`, `refreshView`, `editingId`, `hasImageData`를 추가한다.** `#subject-standard` 변경 처리기 끝에서 `window.SyncUI?.settingsChanged(standard)`를 부른다.
- [ ] **Step 3: `js/sync-ui.js`를 만든다 (전역 `SyncUI`)**
  - `App.ready.then(init)`.
  - `init`
    - `file:`이면 패널 버튼을 비활성화하고 "파일로 연 경우에는 동기화를 쓸 수 없습니다."를 표시한다.
    - 아니면 `syncActive`일 때만 `FirebaseRemote.create(window.FIREBASE_CONFIG)`를 기다려 엔진을 만들고 `resume()`을 부른다. 불러오기가 실패하면 상태를 `offline`으로 둔다.
  - 로그인 버튼을 누를 때 엔진이 없으면 그때 만든다.
  - `online` 이벤트가 오면 `syncNow()`.
  - `onStatus`로 헤더 문구를 갱신한다. `off`이면 헤더를 숨긴다. `error`·`needs-login` 상태를 누르면 `#settings`로 간다.
  - `settingsChanged(value)`는 엔진이 있을 때만 전달한다.
  - hooks는 `App`의 함수, `App.toast`, `window.confirm`으로 채운다.
- [ ] **Step 4: 스타일 추가.** `.sync-status`는 작은 글자에 상태별 점 색을 쓴다. 다크 모드 변수를 사용한다. `.image-pending`은 점선 테두리 상자.
- [ ] **Step 5: 테스트를 실행해 기존 테스트가 모두 통과하는지 확인한다.** 예상: `FAIL 0`.
- [ ] **Step 6: 브라우저에서 직접 확인한다** (`python -m http.server`로 띄운 `http://localhost:8000`)
  - 로그인하지 않은 상태에서 헤더 상태가 보이지 않는다.
  - 등록·수정·삭제·복습·내보내기가 전과 같다.
  - 설정에 동기화 패널이 보인다.
  - 개발자 도구에서 노트 하나의 `question.image.blob`을 `null`로 바꾼 뒤 목록·복습·수정 화면에 "이미지 받는 중…"이 보이고, 내보내기가 실패하지 않는다.
  - `file:`로 열면 패널이 비활성화된다.
- [ ] **Step 7: 커밋**

```bash
git add js/sync-ui.js js/app.js index.html css/style.css
git commit -m "동기화 상태 표시와 설정 패널, 받는 중 이미지 표시 추가"
```

---

### Task 5: Firebase 어댑터, 보안 규칙, 준비 안내

**Files:**
- Create: `js/firebase-remote.js`, `js/firebase-config.js`, `firestore.rules`, `docs/firebase-setup.md`
- Modify: `README.md`, `index.html`(안내문 문구)

**Interfaces:**
- Consumes: Task 3의 Remote 인터페이스(그대로 구현).
- Produces:
  - `window.FIREBASE_CONFIG`(`firebase-config.js`). 값이 비어 있으면 `FirebaseRemote.create`가 "Firebase 설정이 비어 있습니다. docs/firebase-setup.md를 보세요." 오류를 던진다.
  - `FirebaseRemote.create(config): Promise<Remote>`.
    - SDK를 `https://www.gstatic.com/firebasejs/<고정 버전>/firebase-{app,auth,firestore}.js`에서 동적 `import()`한다. 버전은 구현 시점의 최신 안정판으로, 세 URL 모두 같은 버전이어야 한다.

- [ ] **Step 1: `js/firebase-remote.js`를 구현한다**
  - **`watchNotes`**
    - `query(collection(db,'users',uid,'notes'), where('serverAt','>=', Timestamp.fromMillis(sinceMs)))`를 `onSnapshot`으로 구독한다.
    - `docChanges()` 중 `removed`이거나 `doc.metadata.hasPendingWrites`인 것은 뺀다.
    - `serverAt`은 `toMillis()`로 바꾼다.
  - **`pushNote`**
    - 노트에 `serverAt: serverTimestamp()`를 붙인다.
    - 이미지 조각은 `Bytes.fromUint8Array`로 바꾸고 `{ hash, data }`로 쓴다.
    - Global Constraints의 9 MB 기준에 따라 `writeBatch` 하나로 쓰거나, 조각 → 정보 → 노트 순서로 나눠 쓴다.
  - **`fetchImage`**: 정보 문서를 읽고, `partCount`개 조각을 `getDoc`으로 읽어 `toUint8Array()`로 바꾼다.
  - **`pushSettings`**: `setDoc(doc(db,'users',uid), data, { merge: true })`
  - **`onAuth` / `signIn` / `signOut`**: `onAuthStateChanged`, `signInWithPopup(auth, new GoogleAuthProvider())`, `signOut`
- [ ] **Step 2: `firestore.rules`를 쓴다.** 설계 6.6의 규칙을 그대로 쓰고, 본인 uid 자리는 `"REPLACE_WITH_YOUR_UID"`로 둔다. 다른 경로는 모두 거부한다.
- [ ] **Step 3: `docs/firebase-setup.md`를 쓴다.** 설계 7절의 다섯 단계에 다음을 덧붙인다.
  - 각 단계에서 콘솔의 어느 메뉴를 누르는지.
  - 승인된 도메인: GitHub Pages 주소, `localhost`.
  - Firestore 위치: `asia-northeast3`.
  - uid는 설정 패널의 `#sync-info`에서 복사한다.
  - 규칙을 콘솔의 Firestore → 규칙에 붙여 넣고 게시한다.
- [ ] **Step 3-1: `index.html`에 `js/firebase-config.js`(`stats.js` 다음)와 `js/firebase-remote.js`(`sync.js` 다음) 스크립트 태그를 추가한다**
- [ ] **Step 4: README와 앱 안내문을 고친다** (설계 8절)
  - "서버로 전송되지 않습니다"를 다음 뜻으로 바꾼다: 로그인하지 않으면 이 브라우저에만 저장되고, 로그인하면 본인의 Firebase 프로젝트에도 저장된다.
  - "동기화는 백업이 아닙니다. 한 기기에서 지우면 모든 기기에서 지워집니다."를 추가한다.
- [ ] **Step 5: 테스트를 실행해 통과하는지 확인한다.** 예상: `FAIL 0`.
- [ ] **Step 6: 실제 Firebase로 직접 확인한다** (사용자가 `docs/firebase-setup.md`대로 프로젝트를 만든 뒤, `localhost`와 GitHub Pages 두 곳에서)
  1. PC에서 로그인하면 기존 오답이 올라가고, 휴대폰에서 로그인하면 내려온다.
  2. PC에서 등록·수정·복습·삭제하면 몇 초 안에 휴대폰 화면에 반영된다. 반대 방향도 확인한다.
  3. 1 MB가 넘는 사진을 첨부하면 휴대폰에서 "받는 중" 뒤에 원본 화질로 보인다.
  4. 휴대폰을 비행기 모드로 두고 복습한 뒤 해제하면 PC에 반영되고, 헤더가 `오프라인 (변경 n건 대기)` → `동기화됨`으로 바뀐다.
  5. 다른 Google 계정으로 로그인하면 규칙 때문에 `동기화 오류`가 뜨고, 데이터가 보이지 않는다.
  6. 과목 기준을 바꾸면 다른 기기에도 바뀐다.
- [ ] **Step 7: 커밋**

```bash
git add js/firebase-remote.js js/firebase-config.js firestore.rules docs/firebase-setup.md README.md index.html
git commit -m "Firebase 어댑터와 보안 규칙, 준비 안내 추가"
```
