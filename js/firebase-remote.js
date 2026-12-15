'use strict';

/**
 * Firebase(Auth + Firestore)로 구현한 Remote. 인터페이스는 js/sync.js 머리말을 본다.
 * SDK는 create()를 부를 때 gstatic에서 동적 import()로 받는다. 앱 시작은 이 파일을 기다리지 않는다.
 *
 * Firestore 구조:
 *   users/{uid}                          { subjectStandard, settingsChangedAt }
 *   users/{uid}/notes/{id}               오답(이미지 본문 제외) + changedAt, deleted, serverAt
 *   users/{uid}/images/{id}              { name, type, size, hash, partCount }
 *   users/{uid}/images/{id}/parts/{hash}-{i}    { hash, data: Bytes }
 *
 * 조각 문서 이름에 이미지 해시를 넣어, 새 이미지의 조각이 예전 이미지의 조각을 덮어쓰지 않게 한다.
 * 그래서 정보 문서가 바뀌기 전까지는 예전 이미지를 그대로 받을 수 있다(예전 조각은 지우지 않는다).
 */
const FirebaseRemote = (() => {
  const SDK_VERSION = '13.4.0';
  const SDK_BASE = `https://www.gstatic.com/firebasejs/${SDK_VERSION}`;
  // 한 번의 쓰기 요청 한도(10 MiB)보다 여유 있게 잡은 값. 넘으면 조각을 먼저 따로 쓴다.
  const SINGLE_WRITE_LIMIT = 9000000;
  // 노트 문서 크기 추정치(바이트). 정확할 필요는 없고, 한도 계산에 더할 여유분이다.
  const estimateSize = (value) => new Blob([JSON.stringify(value)]).size;

  const isConfigured = (config) => Boolean(config && config.apiKey && config.projectId);

  async function create(config) {
    if (!isConfigured(config)) {
      throw new Error('Firebase 설정이 비어 있습니다. docs/firebase-setup.md를 보세요.');
    }
    const [appSdk, authSdk, fs] = await Promise.all([
      import(`${SDK_BASE}/firebase-app.js`),
      import(`${SDK_BASE}/firebase-auth.js`),
      import(`${SDK_BASE}/firebase-firestore.js`),
    ]);

    const app = appSdk.initializeApp(config);
    const auth = authSdk.getAuth(app);
    // 오답에 undefined 값이 섞여 있어도 저장이 실패하지 않게 한다.
    const db = fs.initializeFirestore(app, { ignoreUndefinedProperties: true });

    const noteRef = (uid, id) => fs.doc(db, 'users', uid, 'notes', id);
    const imageRef = (uid, id) => fs.doc(db, 'users', uid, 'images', id);
    const partRef = (uid, id, hash, index) => fs.doc(db, 'users', uid, 'images', id, 'parts', `${hash}-${index}`);
    const userRef = (uid) => fs.doc(db, 'users', uid);
    const toUser = (user) => (user ? { uid: user.uid, email: user.email } : null);

    /** 구독 콜백이 겹쳐 돌지 않도록 차례로 처리한다. */
    function serial(handler, onError) {
      let chain = Promise.resolve();
      return (value) => {
        chain = chain.then(() => handler(value)).catch(onError);
      };
    }

    return {
      onAuth(listener) {
        return authSdk.onAuthStateChanged(auth, (user) => listener(toUser(user)));
      },

      async signIn() {
        const result = await authSdk.signInWithPopup(auth, new authSdk.GoogleAuthProvider());
        return toUser(result.user);
      },

      signOut: () => authSdk.signOut(auth),

      watchNotes(uid, sinceMs, onBatch, onError) {
        const notes = fs.query(
          fs.collection(db, 'users', uid, 'notes'),
          fs.where('serverAt', '>=', fs.Timestamp.fromMillis(sinceMs)),
        );
        const deliver = serial(onBatch, onError);
        return fs.onSnapshot(notes, (snapshot) => {
          const changes = snapshot.docChanges()
            // 이 기기에서 쓴 뒤 아직 서버가 확정하지 않은 변경은 건너뛴다.
            // 노트는 트랜잭션으로만 쓰므로 이 기기의 로컬 대기 쓰기가 생기지 않는다.
            .filter((change) => change.type !== 'removed' && !change.doc.metadata.hasPendingWrites)
            .map((change) => {
              const data = change.doc.data();
              const serverAt = data.serverAt ? data.serverAt.toMillis() : 0;
              return { id: change.doc.id, data: { ...data, serverAt }, serverAt };
            });
          deliver(changes);
        }, onError);
      },

      watchUser(uid, onData, onError) {
        const deliver = serial(onData, onError);
        return fs.onSnapshot(userRef(uid), (snapshot) => {
          // 이 기기가 막 올린 설정은 이미 알고 있으므로 건너뛴다.
          if (snapshot.metadata.hasPendingWrites) return;
          deliver(snapshot.exists() ? snapshot.data() : null);
        }, onError);
      },

      /** 원격이 더 나중에 바뀌었으면 쓰지 않고 'stale'을 돌려준다. */
      async pushNote(uid, doc, image) {
        const ref = noteRef(uid, doc.id);
        const parts = image
          ? image.parts.map((data, index) => [
            partRef(uid, doc.id, image.meta.hash, index),
            { hash: image.meta.hash, data: fs.Bytes.fromUint8Array(data) },
          ])
          : [];
        const large = Boolean(image) && image.meta.size + estimateSize(doc) > SINGLE_WRITE_LIMIT;

        if (large) {
          // 조각을 먼저 쓴다. 조각 이름에 해시가 있어 예전 이미지의 조각은 그대로 남으므로,
          // 아래 트랜잭션이 'stale'로 끝나도 예전 이미지는 깨지지 않는다.
          for (const [partDoc, value] of parts) await fs.setDoc(partDoc, value);
        }

        return fs.runTransaction(db, async (tx) => {
          const current = await tx.get(ref);
          if (current.exists() && current.get('changedAt') > doc.changedAt) return 'stale';
          if (image) {
            if (!large) parts.forEach(([partDoc, value]) => tx.set(partDoc, value));
            tx.set(imageRef(uid, doc.id), image.meta);
          }
          tx.set(ref, { ...doc, serverAt: fs.serverTimestamp() });
          return 'written';
        });
      },

      async fetchImage(uid, id) {
        const metaSnapshot = await fs.getDoc(imageRef(uid, id));
        if (!metaSnapshot.exists()) return null;
        const meta = metaSnapshot.data();
        const snapshots = await Promise.all(
          Array.from({ length: meta.partCount }, (_, index) => fs.getDoc(partRef(uid, id, meta.hash, index))),
        );
        return {
          meta,
          parts: snapshots.map((snapshot) => (snapshot.exists()
            ? { hash: snapshot.get('hash'), data: snapshot.get('data').toUint8Array() }
            : null)),
        };
      },

      async getNote(uid, id) {
        const snapshot = await fs.getDoc(noteRef(uid, id));
        if (!snapshot.exists()) return null;
        const data = snapshot.data();
        const serverAt = data.serverAt ? data.serverAt.toMillis() : 0;
        return { id, data: { ...data, serverAt }, serverAt };
      },

      pushSettings: (uid, data) => fs.setDoc(userRef(uid), data, { merge: true }),
    };
  }

  return { create, isConfigured, SDK_VERSION };
})();

// 최상위 const는 window 속성이 되지 않는다. sync-ui.js가 window로 찾으므로 명시적으로 내보낸다.
window.FirebaseRemote = FirebaseRemote;
