'use strict';

/** 지정한 크기의 무작위 바이트 Blob. getRandomValues는 한 번에 65,536바이트까지만 채운다. */
function randomBlob(size, type = 'image/jpeg') {
  const bytes = new Uint8Array(size);
  for (let offset = 0; offset < size; offset += 65536) {
    crypto.getRandomValues(bytes.subarray(offset, Math.min(size, offset + 65536)));
  }
  return new Blob([bytes], { type });
}

test('sha256Hex known vector', async () => {
  assertEqual(await SyncCore.sha256Hex(new Blob(['abc'])),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('splitBytes sizes', () => {
  assertEqual(SyncCore.PART_SIZE, 900000);
  assertEqual(SyncCore.splitBytes(new Uint8Array(2000000)).map((part) => part.length), [900000, 900000, 200000]);
  assertEqual(SyncCore.splitBytes(new Uint8Array(0)), []);
});

test('isSample', () => {
  assertEqual([SyncCore.isSample('sample-1'), SyncCore.isSample('abc')], [true, false]);
});

test('image round trip is byte-identical', async () => {
  const blob = randomBlob(960000);
  const hash = await SyncCore.sha256Hex(blob);
  const upload = await SyncCore.makeImageUpload({ name: 'a.jpg', type: 'image/jpeg', blob }, hash);
  assertEqual(upload.meta, { name: 'a.jpg', type: 'image/jpeg', size: 960000, hash, partCount: 2 });
  const back = await SyncCore.joinImage(upload.meta, upload.parts.map((data) => ({ hash, data })));
  assertEqual(await SyncCore.sha256Hex(back), hash);
  assertEqual(back.type, 'image/jpeg');
});

test('joinImage rejects mixed versions', async () => {
  const meta = { name: 'a', type: 'image/jpeg', size: 2, hash: 'h', partCount: 2 };
  assertEqual(await SyncCore.joinImage(meta, [
    { hash: 'h', data: new Uint8Array([1]) },
    { hash: 'old', data: new Uint8Array([2]) },
  ]), null);
  assertEqual(await SyncCore.joinImage(meta, [{ hash: 'h', data: new Uint8Array([1]) }]), null);
});

test('joinImage rejects corrupted bytes', async () => {
  const blob = new Blob(['hello']);
  const hash = await SyncCore.sha256Hex(blob);
  const meta = { name: 'a', type: '', size: 5, hash, partCount: 1 };
  assertEqual(await SyncCore.joinImage(meta, [{ hash, data: new TextEncoder().encode('hellO') }]), null);
});

test('decideIncoming', () => {
  assertEqual(SyncCore.decideIncoming({ changedAt: '2026-01-02' }), 'apply');
  assertEqual(SyncCore.decideIncoming({ changedAt: '2026-01-02' }, { changedAt: '2026-01-02' }), 'apply');
  assertEqual(SyncCore.decideIncoming({ changedAt: '2026-01-03' }, { changedAt: '2026-01-02' }), 'apply');
  assertEqual(SyncCore.decideIncoming({ changedAt: '2026-01-01' }, { changedAt: '2026-01-02' }), 'keepLocal');
});

test('toRemoteNote strips blob', () => {
  const local = { id: 'a', question: { text: 't', image: { name: 'n', type: 'image/jpeg', blob: new Blob(['x']) } } };
  const doc = SyncCore.toRemoteNote(local, 'c', 'h');
  assertEqual(doc.question.image, { name: 'n', type: 'image/jpeg', hash: 'h' });
  assertEqual([doc.changedAt, doc.deleted, doc.question.text], ['c', false, 't']);
  assert(local.question.image.blob, 'input not mutated');
  assertEqual(SyncCore.toRemoteNote({ id: 'b', question: { image: null } }, 'c', null).question.image, null);
});

test('tombstone', () => {
  assertEqual(SyncCore.tombstone('a', 'c'), { id: 'a', deleted: true, changedAt: 'c' });
});

test('fromRemoteNote image rules', () => {
  const doc = {
    id: 'a', changedAt: 'c', deleted: false, serverAt: 1,
    question: { text: 't', image: { name: 'n', type: 't', hash: 'h' } },
  };
  const blob = new Blob(['x']);
  const kept = SyncCore.fromRemoteNote(doc, { question: { image: { name: 'n', type: 't', blob } } }, 'h');
  assertEqual(kept.question.image.blob, blob);
  assertEqual(kept.question.image.hash, 'h');
  assertEqual(['changedAt', 'deleted', 'serverAt'].filter((key) => key in kept), []);
  assertEqual(SyncCore.fromRemoteNote(doc, undefined, undefined).question.image,
    { name: 'n', type: 't', hash: 'h', blob: null });
  // 로컬 blob이 있어도 마지막으로 맞춘 해시와 다르면 새 이미지를 받아야 한다.
  assertEqual(SyncCore.fromRemoteNote(doc, { question: { image: { name: 'n', type: 't', blob } } }, 'old')
    .question.image.blob, null);
  assertEqual(SyncCore.fromRemoteNote({ ...doc, question: { text: 't', image: null } }).question.image, null);
});
