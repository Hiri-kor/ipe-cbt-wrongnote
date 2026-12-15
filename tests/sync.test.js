'use strict';

/** 기기 하나: 자기 IndexedDB, 서버를 공유하는 원격 client, 호출을 기록하는 hooks. */
async function device(server, { confirm = true, standard = '2026' } = {}) {
  const db = createDB(uniq());
  await db.open();
  const state = { confirm, standard, editing: null, online: true };
  const calls = { applyStandard: [], toast: [], refresh: 0, confirm: [] };
  const hooks = {
    applyStandard: async (value) => { calls.applyStandard.push(value); state.standard = value; },
    getStandard: () => state.standard,
    refreshView: async () => { calls.refresh += 1; },
    editingId: () => state.editing,
    toast: (message) => calls.toast.push(message),
    confirm: (message) => { calls.confirm.push(message); return state.confirm; },
  };
  const sync = Sync.create({
    db, remote: server.client(), hooks, flushDelayMs: null, isOnline: () => state.online,
  });
  return { db, sync, calls, state };
}

const syncNote = (id, extra = {}) => ({
  id,
  updatedAt: '2026-01-01T00:00:00.000Z',
  question: { text: id, choices: ['', '', '', ''], code: null, image: null },
  review: { count: 0 },
  ...extra,
});

const withImage = (id, blob) => syncNote(id, {
  question: { text: id, choices: ['', '', '', ''], code: null, image: { name: 'p.jpg', type: 'image/jpeg', blob } },
});

/** 두 기기를 같은 계정으로 연결해 둔다. */
async function pair() {
  const server = new FakeRemote();
  const A = await device(server);
  const B = await device(server);
  await A.sync.signIn();
  await B.sync.signIn();
  await server.deliver();
  return { server, A, B };
}

async function share(server, from, note) {
  await from.db.putNote(note);
  await from.sync.flush();
  await server.deliver();
}

test('local put reaches other device', async () => {
  const { server, A, B } = await pair();
  await share(server, A, syncNote('a'));
  assert(await B.db.getNote('a'), 'B has a');
  assertEqual(await A.db.getOutbox(), []);
  assertEqual(A.sync.getStatus().state, 'synced');
});

test('newer remote change replaces older pending local change', async () => {
  const { server, A, B } = await pair();
  await share(server, A, syncNote('a'));
  await A.db.putNote(syncNote('a', { unit: 'fromA' })); // A는 아직 올리지 못함
  await wait(5);
  await share(server, B, syncNote('a', { unit: 'fromB' }));
  assertEqual((await A.db.getNote('a')).unit, 'fromB');
  assertEqual(await A.db.getOutbox(), []);
});

test('newer pending local change survives older remote change', async () => {
  const { server, A, B } = await pair();
  await share(server, A, syncNote('a'));
  await B.db.putNote(syncNote('a', { unit: 'B3' }));
  await wait(5);
  await A.db.putNote(syncNote('a', { unit: 'A3' })); // A가 더 나중에 바꿈, 아직 안 올림
  await B.sync.flush();
  await server.deliver();
  assertEqual((await A.db.getNote('a')).unit, 'A3');
  assertEqual((await A.db.getOutbox()).length, 1);
  await A.sync.flush();
  await server.deliver();
  assertEqual((await B.db.getNote('a')).unit, 'A3');
});

test('older change pushed late does not overwrite newer remote', async () => {
  const { server, A, B } = await pair();
  await share(server, A, syncNote('a'));
  await B.db.putNote(syncNote('a', { unit: 'old' }));
  await wait(5);
  await share(server, A, syncNote('a', { unit: 'new' }));
  // B는 받기 전에 자기의 오래된 변경을 올린다.
  await B.sync.flush();
  await server.deliver();
  assertEqual(server.notes.get('u1/a').unit, 'new');
  assertEqual((await B.db.getNote('a')).unit, 'new');
});

test('delete propagates and is not resurrected by stale device', async () => {
  const { server, A, B } = await pair();
  await share(server, A, syncNote('a'));
  await A.db.deleteNote('a');
  await A.sync.flush();
  await server.deliver();
  assertEqual(await B.db.getNote('a'), undefined);
  assertEqual(server.notes.get('u1/a').deleted, true);
  // 예전 백업으로 같은 오답을 가진 새 기기가 처음 로그인해도 되살아나지 않는다.
  const C = await device(server);
  await C.db.putNote(syncNote('a'));
  await C.sync.signIn();
  await server.deliver();
  await C.sync.flush();
  await server.deliver();
  assertEqual(server.notes.get('u1/a').deleted, true);
  assertEqual(await C.db.getNote('a'), undefined);
});

test('multi-part image arrives byte-identical', async () => {
  const { server, A, B } = await pair();
  const blob = randomBlob(960000);
  await share(server, A, withImage('a', blob));
  const received = (await B.db.getNote('a')).question.image;
  assert(received.blob, 'B has image');
  assertEqual(await SyncCore.sha256Hex(received.blob), await SyncCore.sha256Hex(blob));
  assertEqual(server.partWrites, 2);
});

test('review update does not re-upload image', async () => {
  const { server, A } = await pair();
  await share(server, A, withImage('a', randomBlob(1000)));
  const stored = await A.db.getNote('a');
  await share(server, A, { ...stored, review: { count: 1 } });
  assertEqual(server.partWrites, 1);
  assertEqual(server.notes.get('u1/a').review.count, 1);
});

test('pending image is not re-uploaded', async () => {
  const { server, A, B } = await pair();
  const blob = randomBlob(1000);
  const hash = await SyncCore.sha256Hex(blob);
  server.failFetch = true;
  await share(server, A, withImage('a', blob));
  const pending = await B.db.getNote('a');
  assertEqual(pending.question.image.blob, null);
  await share(server, B, { ...pending, review: { count: 5 } });
  assertEqual(server.notes.get('u1/a').question.image.hash, hash);
  assertEqual(server.notes.get('u1/a').review.count, 5);
  assertEqual(server.partWrites, 1);
  assertEqual(server.images.get('u1/a').meta.hash, hash);
  // 받기가 다시 되면 이미지가 채워진다.
  server.failFetch = false;
  await B.sync.syncNow();
  assertEqual(await SyncCore.sha256Hex((await B.db.getNote('a')).question.image.blob), hash);
});

test('offline push keeps outbox and recovers', async () => {
  const { server, A } = await pair();
  server.failNext(1);
  await A.db.putNote(syncNote('a'));
  await A.sync.flush();
  assertEqual((await A.db.getOutbox()).length, 1);
  assert(['offline', 'error'].includes(A.sync.getStatus().state), A.sync.getStatus().state);
  await A.sync.flush();
  assertEqual(await A.db.getOutbox(), []);
  assertEqual(A.sync.getStatus().state, 'synced');
});

test('first sign-in merges both sides', async () => {
  const server = new FakeRemote();
  const A = await device(server);
  const B = await device(server);
  await B.sync.signIn();
  await server.deliver();
  await share(server, B, syncNote('y'));
  await A.db.putNote(syncNote('x'));
  await A.sync.signIn();
  await server.deliver();
  await A.sync.flush();
  await server.deliver();
  assertEqual((await A.db.getAllNoteIds()).sort(), ['x', 'y']);
  assertEqual((await B.db.getAllNoteIds()).sort(), ['x', 'y']);
});

test('different account asks before merging', async () => {
  const server = new FakeRemote();
  const A = await device(server, { confirm: false });
  await A.db.setSetting('syncUid', 'old');
  await A.db.putNote(syncNote('x'));
  server.user = { uid: 'u2', email: 'other@example.com' };
  assertEqual(await A.sync.signIn(), false);
  assertEqual(A.calls.confirm.length, 1);
  assertEqual(await A.db.getSetting('syncUid'), 'old');
  assertEqual(server.notes.size, 0);
});

test('delete while signed out propagates on re-login', async () => {
  const { server, A, B } = await pair();
  await share(server, A, syncNote('a'));
  await A.sync.signOut();
  assertEqual(A.sync.getStatus().state, 'off');
  await A.db.deleteNote('a');
  await A.sync.signIn();
  await server.deliver();
  await A.sync.flush();
  await server.deliver();
  assertEqual(await B.db.getNote('a'), undefined);
});

test('redelivery is harmless', async () => {
  const { server, A, B } = await pair();
  await share(server, A, syncNote('a', { unit: 'first' }));
  await wait(5);
  await B.db.putNote(syncNote('a', { unit: 'local newer' }));
  // 다시 시작하면 체크포인트(>=) 때문에 같은 원격 변경을 한 번 더 받는다.
  // 시작하며 올리기가 실패해 로컬 변경이 아직 대기 중인 상황을 만든다.
  B.sync.stop();
  server.failNext(1);
  await B.sync.resume();
  await server.deliver();
  assertEqual((await B.db.getNote('a')).unit, 'local newer');
  assertEqual((await B.db.getOutbox()).length, 1);
  assertEqual((await A.db.getNote('a')).unit, 'first');
});

test('sample notes stay local', async () => {
  const { server, A } = await pair();
  await share(server, A, syncNote('sample-1'));
  assertEqual(server.notes.size, 0);
});

test('subject standard syncs', async () => {
  const { server, A, B } = await pair();
  A.state.standard = '2027';
  await A.sync.settingsChanged('2027');
  await server.deliver();
  assertEqual(B.calls.applyStandard, ['2027']);
  assertEqual(A.calls.applyStandard, []);
});

test('editing note deleted elsewhere shows toast', async () => {
  const { server, A, B } = await pair();
  await share(server, A, syncNote('a'));
  B.state.editing = 'a';
  await A.db.deleteNote('a');
  await A.sync.flush();
  await server.deliver();
  assertEqual(B.calls.toast, ['편집 중인 오답이 다른 기기에서 삭제되었습니다. 저장하면 새로 등록됩니다.']);
});

test('resume without session needs login', async () => {
  const server = new FakeRemote();
  const A = await device(server);
  await A.sync.signIn();
  // 새로고침: 같은 DB, 로그인 세션이 없는 새 client
  const again = Sync.create({ db: A.db, remote: server.client(), hooks: {}, flushDelayMs: null });
  await again.resume();
  assertEqual(again.getStatus().state, 'needs-login');
});

test('local edit during remote apply is not overwritten', async () => {
  const { server, A, B } = await pair();
  await share(server, A, syncNote('a', { unit: 'first' }));
  await A.db.putNote(syncNote('a', { unit: 'second' }));
  await A.sync.flush();
  // B가 원격 변경을 처리하는 도중(getNote를 기다리는 사이)에 사용자가 같은 오답을 저장한다.
  const original = B.db.getNote;
  let injected = false;
  B.db.getNote = async (id) => {
    if (!injected) {
      injected = true;
      await wait(5);
      await B.db.putNote(syncNote('a', { unit: 'user edit' }));
    }
    return original(id);
  };
  await server.deliver();
  B.db.getNote = original;
  assertEqual((await B.db.getNote('a')).unit, 'user edit');
  await B.sync.flush();
  await server.deliver();
  assertEqual((await A.db.getNote('a')).unit, 'user edit');
});

test('broken subscription is restarted by syncNow', async () => {
  const { server, A, B } = await pair();
  server.breakWatchers();
  await wait(0);
  assertEqual(B.sync.getStatus().state, 'error');
  await B.sync.flush();
  assertEqual(B.sync.getStatus().state, 'error', 'stays error while not watching');
  await share(server, A, syncNote('a'));
  await B.sync.syncNow();
  await server.deliver();
  assert(await B.db.getNote('a'), 'B receives after resubscribe');
  assertEqual(B.sync.getStatus().state, 'synced');
});

test('accepting a different account uploads images there', async () => {
  const server = new FakeRemote();
  const A = await device(server);
  await A.sync.signIn();
  await server.deliver();
  await share(server, A, withImage('a', randomBlob(1000)));
  await A.sync.signOut();
  server.user = { uid: 'u2', email: 'other@example.com' };
  assertEqual(await A.sync.signIn(), true);
  await server.deliver();
  await A.sync.flush();
  assert(server.images.has('u2/a'), 'image uploaded to new account');
  assertEqual(server.notes.get('u2/a').question.image.hash, server.images.get('u2/a').meta.hash);
});

test('failed batch is received again after resubscribe', async () => {
  const { server, A, B } = await pair();
  const original = B.db.applyRemote;
  let failOnce = true;
  B.db.applyRemote = (args) => {
    if (failOnce) {
      failOnce = false;
      return Promise.reject(new Error('disk full'));
    }
    return original(args);
  };
  await share(server, A, syncNote('b'));
  await share(server, A, syncNote('c')); // 실패 뒤 더 나중 묶음이 성공해도
  B.db.applyRemote = original;
  await B.sync.syncNow();
  await server.deliver();
  assert(await B.db.getNote('b'), 'failed document arrives after resubscribe');
});

test('stale push pulls the current remote note', async () => {
  const { server, A, B } = await pair();
  await share(server, A, syncNote('a', { unit: 'remote' }));
  // 시계가 뒤처진 기기에서 수정: changedAt이 원격보다 이르다.
  const realIso = Date.prototype.toISOString;
  Date.prototype.toISOString = () => '2000-01-01T00:00:00.000Z';
  try {
    await B.db.putNote(syncNote('a', { unit: 'behind clock' }));
  } finally {
    Date.prototype.toISOString = realIso;
  }
  await B.sync.flush();
  assertEqual((await B.db.getNote('a')).unit, 'remote');
  assertEqual(await B.db.getOutbox(), []);
});

test('sign-out during flush stops quietly', async () => {
  const { server, A } = await pair();
  await A.db.putNotes([syncNote('a'), syncNote('b')]);
  server.beforePush = async () => {
    server.beforePush = null;
    await A.sync.signOut();
  };
  await A.sync.flush();
  assertEqual(A.sync.getStatus().state, 'off');
  assertEqual(await A.db.getSetting('syncCheckpoint:null'), undefined);
  assertEqual((await A.db.getOutbox()).map((row) => row.id).sort(), ['a', 'b']);
});

test('one rejected note does not block the others', async () => {
  const { server, A } = await pair();
  server.failIds.add('bad');
  await A.db.putNotes([syncNote('bad'), syncNote('good')]);
  await A.sync.flush();
  assert(server.notes.has('u1/good'), 'good uploaded');
  assertEqual((await A.db.getOutbox()).map((row) => row.id), ['bad']);
  assertEqual(A.sync.getStatus().state, 'error');
});

test('offline with empty outbox is not shown as synced', async () => {
  const { A } = await pair();
  A.state.online = false;
  await A.sync.flush();
  assertEqual(A.sync.getStatus().state, 'offline');
});

test('image that becomes pending during a fetch run is fetched too', async () => {
  const { server, A, B } = await pair();
  server.failFetch = true;
  await share(server, A, withImage('x', randomBlob(1000)));
  server.failFetch = false;
  let kicked = null;
  server.beforeFetch = async () => {
    if (kicked) return;
    await A.db.putNote(withImage('y', randomBlob(1000)));
    await A.sync.flush();
    kicked = server.deliver(); // 기다리지 않는다: 받기가 이미지 받기 도중에 끼어든다
    // B가 y를 저장하고 이미지 받기를 다시 요청할 때까지, 진행 중인 받기를 붙잡아 둔다.
    while (!await B.db.getNote('y')) await wait(5);
    await wait(50);
  };
  await B.sync.syncNow();
  await kicked;
  server.beforeFetch = null;
  assert((await B.db.getNote('x')).question.image.blob, 'x fetched');
  assert((await B.db.getNote('y')).question.image.blob, 'y fetched');
});
