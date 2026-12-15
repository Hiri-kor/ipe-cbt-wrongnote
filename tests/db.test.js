'use strict';

const note = (id, extra = {}) => ({
  id,
  updatedAt: '2026-01-01T00:00:00.000Z',
  question: { text: id, choices: ['', '', '', ''], code: null, image: null },
  review: {},
  ...extra,
});

test('tracking off writes no outbox', async () => {
  const db = createDB(uniq());
  await db.putNote(note('a'));
  assertEqual(await db.getOutbox(), []);
});

test('tracking on records put and delete, last one wins', async () => {
  const db = createDB(uniq());
  await db.open();
  db.setTracking(true);
  await db.putNote(note('a'));
  await db.deleteNote('a');
  const box = await db.getOutbox();
  assertEqual(box.map((row) => [row.id, row.op]), [['a', 'delete']]);
});

test('sample notes are never tracked', async () => {
  const db = createDB(uniq());
  await db.open();
  db.setTracking(true);
  await db.putNotes([note('sample-1'), note('b')]);
  await db.deleteNotes(['sample-1']);
  assertEqual((await db.getOutbox()).map((row) => row.id), ['b']);
});

test('tracking starts on when syncUid exists', async () => {
  const name = uniq();
  const first = createDB(name);
  await first.setSetting('syncUid', 'u1');
  first.close();
  const second = createDB(name);
  await second.open();
  assert(second.isTracking(), 'tracking');
});

test('local change listener fires after tracked write', async () => {
  const db = createDB(uniq());
  await db.open();
  let calls = 0;
  db.onLocalChange(() => { calls += 1; });
  await db.putNote(note('a'));
  assertEqual(calls, 0, 'untracked');
  db.setTracking(true);
  await db.putNote(note('a'));
  assertEqual(calls, 1, 'tracked');
});

test('clearOutbox keeps newer change', async () => {
  const db = createDB(uniq());
  await db.open();
  db.setTracking(true);
  await db.putNote(note('a'));
  const [first] = await db.getOutbox();
  await wait(5);
  await db.putNote(note('a', { unit: 'x' }));
  await db.clearOutbox('a', first.changedAt);
  assertEqual((await db.getOutbox()).length, 1);
});

test('clearOutbox removes matching change', async () => {
  const db = createDB(uniq());
  await db.open();
  db.setTracking(true);
  await db.putNote(note('a'));
  const [first] = await db.getOutbox();
  await db.clearOutbox('a', first.changedAt);
  assertEqual(await db.getOutbox(), []);
});

test('applyRemote does not enqueue and deletes syncState', async () => {
  const db = createDB(uniq());
  await db.open();
  db.setTracking(true);
  await db.putNote(note('a'));
  const [pending] = await db.getOutbox();
  await db.setSyncState({ id: 'a', imageHash: 'h' });
  await db.applyRemote({ puts: [note('b')], deleteIds: ['a'], clear: [{ id: 'a', changedAt: pending.changedAt }] });
  assertEqual(await db.getOutbox(), []);
  assertEqual(await db.getSyncState('a'), undefined);
  assertEqual(await db.getNote('a'), undefined);
  assert(await db.getNote('b'), 'b saved');
});

test('enqueueAll uses updatedAt and skips samples', async () => {
  const db = createDB(uniq());
  await db.putNotes([note('a'), note('sample-x')]);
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
  assertEqual(await db.setImageIfPending('missing', 'h1', new Blob(['x'])), false);
});

test('upgrade from version 1 keeps notes', async () => {
  const name = uniq();
  await new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('notes', { keyPath: 'id' });
      request.result.createObjectStore('settings', { keyPath: 'key' });
    };
    request.onsuccess = () => {
      const tx = request.result.transaction('notes', 'readwrite');
      tx.objectStore('notes').put(note('old'));
      tx.oncomplete = () => {
        request.result.close();
        resolve();
      };
    };
    request.onerror = () => reject(request.error);
  });
  const db = createDB(name);
  assert(await db.getNote('old'), 'old note kept');
  assertEqual(await db.getOutbox(), []);
});

test('applyRemote skips notes with newer pending local change', async () => {
  const db = createDB(uniq());
  await db.open();
  db.setTracking(true);
  await db.putNote(note('a', { unit: 'local' }));
  await db.putNote(note('b', { unit: 'local' }));
  await db.applyRemote({
    puts: [note('a', { unit: 'remote' })],
    deleteIds: ['b'],
    changedAt: { a: '2000-01-01T00:00:00.000Z', b: '2000-01-01T00:00:00.000Z' },
  });
  assertEqual((await db.getNote('a')).unit, 'local');
  assertEqual((await db.getNote('b')).unit, 'local');
});

test('clearSyncState empties image hashes', async () => {
  const db = createDB(uniq());
  await db.setSyncState({ id: 'a', imageHash: 'h' });
  await db.clearSyncState();
  assertEqual(await db.getSyncState('a'), undefined);
});

test('another tab linking an account makes this tab track writes', async () => {
  const name = uniq();
  const tab1 = createDB(name);
  await tab1.open();
  const tab2 = createDB(name);
  await tab2.setSetting('syncUid', 'u1');
  await tab1.putNote(note('a'));
  assertEqual((await tab1.getOutbox()).map((row) => row.id), ['a']);
});
