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
 *     image: { name, type, blob } | null
 *   },
 *   answer: 1~4, myAnswer: 1~4 | null,
 *   errorType: 'concept' | 'confusion' | 'misread' | 'guess',
 *   confusion: { a, b } | null,
 *   explanation, memo: { acronym, summary },
 *   practical: boolean, importance: 1~3,
 *   review: { count, lastAt, nextAt, streak, wrongCount, graduated }
 *                                                   // lastAt, nextAt은 'YYYY-MM-DD'
 * }
 */
const DB = (() => {
  const DB_NAME = 'ipe-cbt-wrongnote';
  const DB_VERSION = 1;
  const NOTES = 'notes';
  const SETTINGS = 'settings';

  // Safari의 시크릿 모드는 이미지 저장을 거부하면서 오류 정보를 주지 않는다.
  const unknownError = () => new Error(
    '브라우저가 저장을 거부했습니다. 시크릿 모드라면 이미지가 저장되지 않을 수 있으니 일반 모드에서 사용해 주세요.',
  );

  let dbPromise = null;

  function open() {
    if (dbPromise) return dbPromise;

    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(NOTES)) {
          db.createObjectStore(NOTES, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(SETTINGS)) {
          db.createObjectStore(SETTINGS, { keyPath: 'key' });
        }
      };

      request.onsuccess = () => {
        const db = request.result;
        // 다른 탭에서 DB 버전을 올릴 때 이 탭이 막지 않도록 연결을 닫는다.
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };

      request.onerror = () => reject(request.error);
    });

    // 실패한 연결을 캐시하면 재시도할 수 없으므로 비운다.
    dbPromise.catch(() => {
      dbPromise = null;
    });

    return dbPromise;
  }

  /** 트랜잭션이 실제로 커밋된 뒤에 요청 결과를 돌려준다. */
  async function run(storeName, mode, makeRequest) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      const request = makeRequest(tx.objectStore(storeName));
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = () => reject(tx.error || unknownError());
      tx.onabort = () => reject(tx.error || unknownError());
    });
  }

  return {
    open,

    getAllNotes: () => run(NOTES, 'readonly', (store) => store.getAll()),
    getNote: (id) => run(NOTES, 'readonly', (store) => store.get(id)),
    putNote: (note) => run(NOTES, 'readwrite', (store) => store.put(note)),
    /** 여러 건을 한 트랜잭션으로 저장한다. 하나라도 실패하면 모두 취소된다. */
    putNotes: (notes) => run(NOTES, 'readwrite', (store) => {
      const requests = notes.map((note) => store.put(note));
      return requests[requests.length - 1];
    }),

    getAllNoteIds: () => run(NOTES, 'readonly', (store) => store.getAllKeys()),

    deleteNotes: (ids) => run(NOTES, 'readwrite', (store) => {
      const requests = ids.map((id) => store.delete(id));
      return requests[requests.length - 1];
    }),

    deleteNote: (id) => run(NOTES, 'readwrite', (store) => store.delete(id)),

    async getSetting(key) {
      const row = await run(SETTINGS, 'readonly', (store) => store.get(key));
      return row ? row.value : undefined;
    },
    setSetting: (key, value) =>
      run(SETTINGS, 'readwrite', (store) => store.put({ key, value })),
  };
})();
