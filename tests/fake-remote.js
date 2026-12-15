'use strict';

/**
 * 메모리에서 Firestore를 흉내 내는 가짜 원격 서버. 테스트에서만 쓴다.
 * 기기마다 client()로 Remote 인터페이스를 만들고, 여러 client가 같은 서버를 공유한다.
 * 변경은 자동으로 전달하지 않는다. 테스트가 deliver()를 불러야 구독자에게 간다.
 */
class FakeRemote {
  constructor() {
    this.user = { uid: 'u1', email: 'me@example.com' };
    this.notes = new Map(); // `${uid}/${id}` → 문서(serverAt 포함)
    this.images = new Map(); // `${uid}/${id}` → { meta, parts: [{ hash, data }] }
    this.users = new Map(); // uid → { data, version }
    this.clock = 0;
    this.failures = 0;
    this.failFetch = false;
    this.partWrites = 0;
    this.watchers = new Set();
    this.failIds = new Set(); // 이 id의 pushNote는 항상 실패한다
    this.beforePush = null; // pushNote 직전에 await하는 테스트 고리
    this.beforeFetch = null; // fetchImage 직전에 await하는 테스트 고리
  }

  failNext(count) {
    this.failures = count;
  }

  maybeFail() {
    if (this.failures > 0) {
      this.failures -= 1;
      throw new Error('fake network error');
    }
  }

  /** 모든 구독에 오류를 보내고 끝낸다. Firestore onSnapshot은 오류 뒤 다시 살아나지 않는다. */
  breakWatchers(error = new Error('permission-denied')) {
    for (const watcher of [...this.watchers]) {
      this.watchers.delete(watcher);
      watcher.onError(error);
    }
  }

  /** 대기 중인 변경을 모든 구독자에게 보내고, 처리가 끝날 때까지 기다린다. */
  async deliver() {
    for (const watcher of [...this.watchers]) {
      if (this.watchers.has(watcher)) await watcher.flush();
    }
  }

  client() {
    const server = this;
    let current = null;
    const authListeners = new Set();
    const announce = () => authListeners.forEach((listener) => listener(current));
    const requireUser = (uid) => {
      if (!current || current.uid !== uid) throw new Error('permission-denied');
    };

    return {
      onAuth(listener) {
        authListeners.add(listener);
        listener(current);
        return () => authListeners.delete(listener);
      },

      async signIn() {
        current = { ...server.user };
        announce();
        return current;
      },

      async signOut() {
        current = null;
        announce();
      },

      watchNotes(uid, sinceMs, onBatch, onError) {
        const sent = new Map();
        let initial = true;
        const watcher = {
          onError,
          async flush() {
            const batch = [];
            for (const [key, doc] of server.notes) {
              if (!key.startsWith(`${uid}/`) || doc.serverAt < sinceMs) continue;
              if (sent.get(doc.id) === doc.serverAt) continue;
              sent.set(doc.id, doc.serverAt);
              batch.push({ id: doc.id, data: structuredClone(doc), serverAt: doc.serverAt });
            }
            if (batch.length || initial) {
              initial = false;
              // Firebase 어댑터처럼, 처리 중 예외는 구독을 끝내지 않고 onError로 알린다.
              try {
                await onBatch(batch);
              } catch (error) {
                onError(error);
              }
            }
          },
        };
        server.watchers.add(watcher);
        return () => server.watchers.delete(watcher);
      },

      watchUser(uid, onData, onError) {
        let seen = -1;
        const watcher = {
          onError,
          async flush() {
            const row = server.users.get(uid);
            const version = row ? row.version : 0;
            if (version === seen) return;
            seen = version;
            await onData(row ? structuredClone(row.data) : null);
          },
        };
        server.watchers.add(watcher);
        return () => server.watchers.delete(watcher);
      },

      async pushNote(uid, doc, image) {
        if (server.beforePush) await server.beforePush(doc);
        requireUser(uid);
        server.maybeFail();
        if (server.failIds.has(doc.id)) throw new Error('fake rejected document');
        const key = `${uid}/${doc.id}`;
        const existing = server.notes.get(key);
        if (existing && existing.changedAt > doc.changedAt) return 'stale';
        if (image) {
          server.images.set(key, {
            meta: structuredClone(image.meta),
            parts: image.parts.map((data) => ({ hash: image.meta.hash, data: data.slice() })),
          });
          server.partWrites += image.parts.length;
        }
        server.clock += 1;
        server.notes.set(key, { ...structuredClone(doc), serverAt: server.clock });
        return 'written';
      },

      async getNote(uid, id) {
        requireUser(uid);
        const doc = server.notes.get(`${uid}/${id}`);
        return doc ? { id, data: structuredClone(doc), serverAt: doc.serverAt } : null;
      },

      async fetchImage(uid, id) {
        if (server.beforeFetch) await server.beforeFetch(id);
        requireUser(uid);
        if (server.failFetch) throw new Error('fake fetch error');
        const row = server.images.get(`${uid}/${id}`);
        return row ? structuredClone(row) : null;
      },

      async pushSettings(uid, data) {
        requireUser(uid);
        server.maybeFail();
        const row = server.users.get(uid);
        server.users.set(uid, { data: { ...(row ? row.data : {}), ...data }, version: (row ? row.version : 0) + 1 });
      },
    };
  }
}
