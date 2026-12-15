'use strict';

/**
 * IndexedDB 접근 계층.
 *
 * notes 스토어의 오답 1건 구조:
 * {
 *   id, createdAt, updatedAt,                       // 날짜는 ISO 문자열
 *   source: { site, round, number },
 *   subjects: { 2026: 과목id|'none', 2027: 과목id|'none' },
 *   unit, tags: [],
 *   question: {
 *     text, choices: [4개],
 *     code: { language, content } | null,
 *     image: { name, type, blob, hash? } | null     // 동기화로 받는 중이면 blob이 null이고 hash가 있다
 *   },
 *   answer: 1~4, myAnswer: 1~4 | null,
 *   errorType: 'concept' | 'confusion' | 'misread' | 'guess',
 *   confusion: { a, b } | null,
 *   explanation, memo: { acronym, summary },
 *   practical: boolean, importance: 1~3,
 *   review: { count, lastAt, nextAt, streak, wrongCount, graduated }
 *                                                   // lastAt, nextAt은 'YYYY-MM-DD'
 * }
 *
 * 동기화용 스토어:
 * - outbox: { id, op: 'put' | 'delete', changedAt }  아직 올리지 못한 변경. 오답마다 마지막 하나만 남는다.
 * - syncState: { id, imageHash }                       마지막으로 올렸거나 받은 이미지의 해시.
 */
function createDB(dbName) {
  const DB_VERSION = 2;
  const NOTES = 'notes';
  const SETTINGS = 'settings';
  const OUTBOX = 'outbox';
  const SYNC_STATE = 'syncState';

  // Safari의 시크릿 모드는 이미지 저장을 거부하면서 오류 정보를 주지 않는다.
  const unknownError = () => new Error(
    '브라우저가 저장을 거부했습니다. 시크릿 모드라면 이미지가 저장되지 않을 수 있으니 일반 모드에서 사용해 주세요.',
  );

  const isSample = (id) => String(id).startsWith('sample-');

  let dbPromise = null;
  let tracking = false;
  const changeListeners = [];

  function open() {
    if (dbPromise) return dbPromise;

    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(dbName, DB_VERSION);

      request.onupgradeneeded = () => {
        const db = request.result;
        for (const [name, keyPath] of [[NOTES, 'id'], [SETTINGS, 'key'], [OUTBOX, 'id'], [SYNC_STATE, 'id']]) {
          if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath });
        }
      };

      request.onsuccess = () => {
        const db = request.result;
        // 다른 탭에서 DB 버전을 올릴 때 이 탭이 막지 않도록 연결을 닫는다.
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        // 계정을 연결한 적이 있으면 로그아웃 중에도 변경을 기록해 둔다.
        const read = db.transaction(SETTINGS, 'readonly').objectStore(SETTINGS).get('syncUid');
        read.onsuccess = () => {
          tracking = Boolean(read.result && read.result.value);
          resolve(db);
        };
        read.onerror = () => resolve(db);
      };

      request.onerror = () => reject(request.error);
    });

    // 실패한 연결을 캐시하면 재시도할 수 없으므로 비운다.
    dbPromise.catch(() => {
      dbPromise = null;
    });

    return dbPromise;
  }

  /**
   * 트랜잭션이 실제로 커밋된 뒤에 결과를 돌려준다.
   * work(stores, tx)는 { 스토어 이름: objectStore }를 받고, 요청을 돌려주면 그 결과가 반환값이 된다.
   */
  async function run(storeNames, mode, work) {
    const names = Array.isArray(storeNames) ? storeNames : [storeNames];
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(names, mode);
      const stores = Object.fromEntries(names.map((name) => [name, tx.objectStore(name)]));
      let outcome;
      try {
        outcome = Array.isArray(storeNames) ? work(stores, tx) : work(stores[names[0]], tx);
      } catch (error) {
        tx.abort();
        reject(error);
        return;
      }
      tx.oncomplete = () => resolve(outcome instanceof IDBRequest ? outcome.result : outcome);
      tx.onerror = () => reject(tx.error || unknownError());
      tx.onabort = () => reject(tx.error || unknownError());
    });
  }

  /**
   * 화면에서 생긴 쓰기. 추적 중이면 같은 트랜잭션에서 outbox에도 적는다.
   * 다른 탭에서 계정을 연결했을 수 있으므로, 추적 중이 아니면 같은 트랜잭션에서 syncUid를 확인한다.
   */
  async function writeNotes(op, items) {
    const ids = op === 'put' ? items.map((note) => note.id) : items;
    const outcome = await run([NOTES, OUTBOX, SETTINGS], 'readwrite', (stores) => {
      const changedAt = new Date().toISOString();
      const result = { tracked: tracking, last: null };
      items.forEach((item) => {
        result.last = op === 'put' ? stores[NOTES].put(item) : stores[NOTES].delete(item);
      });
      const record = () => ids.forEach((id) => {
        if (!isSample(id)) stores[OUTBOX].put({ id, op, changedAt });
      });
      if (tracking) {
        record();
      } else {
        const linked = stores[SETTINGS].get('syncUid');
        linked.onsuccess = () => {
          if (!linked.result || !linked.result.value) return;
          tracking = true;
          result.tracked = true;
          record();
        };
      }
      return result;
    });
    if (outcome.tracked && ids.some((id) => !isSample(id))) {
      changeListeners.forEach((listener) => listener());
    }
    return outcome.last ? outcome.last.result : undefined;
  }

  /** 저장된 항목의 changedAt이 같을 때만 지운다. 그사이 생긴 새 변경은 남긴다. */
  function clearIfSame(store, { id, changedAt }) {
    const request = store.get(id);
    request.onsuccess = () => {
      if (request.result && request.result.changedAt === changedAt) store.delete(id);
    };
  }

  return {
    open,

    close() {
      if (!dbPromise) return;
      const closing = dbPromise;
      dbPromise = null;
      closing.then((db) => db.close()).catch(() => {});
    },

    getAllNotes: () => run(NOTES, 'readonly', (store) => store.getAll()),
    getNote: (id) => run(NOTES, 'readonly', (store) => store.get(id)),
    putNote: (note) => writeNotes('put', [note]),
    /** 여러 건을 한 트랜잭션으로 저장한다. 하나라도 실패하면 모두 취소된다. */
    putNotes: (notes) => writeNotes('put', notes),

    getAllNoteIds: () => run(NOTES, 'readonly', (store) => store.getAllKeys()),

    deleteNotes: (ids) => writeNotes('delete', ids),
    deleteNote: (id) => writeNotes('delete', [id]),

    async getSetting(key) {
      const row = await run(SETTINGS, 'readonly', (store) => store.get(key));
      return row ? row.value : undefined;
    },
    setSetting: (key, value) =>
      run(SETTINGS, 'readwrite', (store) => store.put({ key, value })),

    // ------------------------------------------------------------ 동기화용

    setTracking(on) {
      tracking = Boolean(on);
    },
    isTracking: () => tracking,

    /** 추적된 쓰기가 커밋된 뒤 호출된다. */
    onLocalChange(listener) {
      changeListeners.push(listener);
    },

    getOutbox: () => run(OUTBOX, 'readonly', (store) => store.getAll()),

    clearOutbox: (id, changedAt) =>
      run(OUTBOX, 'readwrite', (store) => clearIfSame(store, { id, changedAt })),

    /** 처음 계정을 연결할 때 이 기기의 오답 전부를 올릴 목록에 넣는다. */
    async enqueueAll() {
      const notes = (await run(NOTES, 'readonly', (store) => store.getAll()))
        .filter((note) => !isSample(note.id));
      await run(OUTBOX, 'readwrite', (store) => {
        notes.forEach((note) => store.put({ id: note.id, op: 'put', changedAt: note.updatedAt }));
      });
      return notes.length;
    },

    /**
     * 원격에서 받은 변경을 한 트랜잭션으로 저장한다. outbox에는 적지 않는다.
     * changedAt: { id: 원격 changedAt }. 주면, 그사이 생긴 더 새로운 로컬 변경이 있는 오답은 건너뛴다.
     */
    applyRemote: ({ puts = [], deleteIds = [], clear = [], changedAt = {} }) =>
      run([NOTES, OUTBOX, SYNC_STATE], 'readwrite', (stores) => {
        const unlessNewerLocal = (id, apply) => {
          if (!(id in changedAt)) {
            apply();
            return;
          }
          const request = stores[OUTBOX].get(id);
          request.onsuccess = () => {
            if (!request.result || request.result.changedAt <= changedAt[id]) apply();
          };
        };
        puts.forEach((note) => unlessNewerLocal(note.id, () => stores[NOTES].put(note)));
        deleteIds.forEach((id) => unlessNewerLocal(id, () => {
          stores[NOTES].delete(id);
          stores[SYNC_STATE].delete(id);
        }));
        clear.forEach((row) => clearIfSame(stores[OUTBOX], row));
      }),

    getSyncState: (id) => run(SYNC_STATE, 'readonly', (store) => store.get(id)),
    setSyncState: (row) => run(SYNC_STATE, 'readwrite', (store) => store.put(row)),
    /** 다른 계정으로 바꿀 때: 이미지를 새 계정에 다시 올리도록 기록을 비운다. */
    clearSyncState: () => run(SYNC_STATE, 'readwrite', (store) => store.clear()),

    /** 받는 중인 이미지(같은 hash, blob 없음)일 때만 blob을 채운다. 채웠으면 true. */
    setImageIfPending: (id, hash, blob) =>
      run([NOTES, SYNC_STATE], 'readwrite', (stores) => {
        const result = { filled: false };
        const request = stores[NOTES].get(id);
        request.onsuccess = () => {
          const note = request.result;
          const image = note && note.question && note.question.image;
          if (!image || image.blob || image.hash !== hash) return;
          stores[NOTES].put({ ...note, question: { ...note.question, image: { ...image, blob } } });
          stores[SYNC_STATE].put({ id, imageHash: hash });
          result.filled = true;
        };
        return result;
      }).then((result) => result.filled),
  };
}

const DB = createDB('ipe-cbt-wrongnote');
