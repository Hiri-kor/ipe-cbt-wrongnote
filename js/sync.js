'use strict';

/**
 * 기기 간 동기화 엔진.
 * 이 기기의 IndexedDB가 원본이다. db의 outbox에 쌓인 변경을 원격으로 올리고, 원격 변경을 받아 적용한다.
 *
 * Remote 인터페이스(FirebaseRemote, 테스트의 FakeRemote가 구현):
 *   onAuth(cb(user|null)) → 해제 함수       첫 호출로 복원된 세션을 알린다
 *   signIn() → { uid, email },  signOut()
 *   watchNotes(uid, sinceMs, onBatch(changes), onError) → 해제 함수
 *       changes = [{ id, data, serverAt }]. serverAt >= sinceMs인 것만, 구독 직후 첫 묶음은 반드시 보낸다
 *   watchUser(uid, onData(data|null), onError) → 해제 함수
 *   pushNote(uid, doc, image|null) → 'written' | 'stale'   원격이 더 나중에 바뀌었으면 쓰지 않는다
 *   getNote(uid, id) → { id, data, serverAt } | null        'stale'일 때 지금의 원격 값을 받아 맞춘다
 *   fetchImage(uid, id) → { meta, parts: [{ hash, data }] } | null
 *   pushSettings(uid, { subjectStandard, settingsChangedAt })
 */
const Sync = (() => {
  const DELETED_WHILE_EDITING = '편집 중인 오답이 다른 기기에서 삭제되었습니다. 저장하면 새로 등록됩니다.';
  const OTHER_ACCOUNT = '이 기기는 다른 Google 계정과 동기화하던 기기입니다. 이 기기의 오답을 새 계정에 합칠까요?';

  const checkpointKey = (uid) => `syncCheckpoint:${uid}`;
  const noop = () => {};

  function create({
    db, remote, hooks = {}, flushDelayMs = 1000, isOnline = () => navigator.onLine !== false,
  }) {
    const hook = {
      applyStandard: hooks.applyStandard || noop,
      getStandard: hooks.getStandard || (() => '2026'),
      refreshView: hooks.refreshView || noop,
      editingId: hooks.editingId || (() => null),
      toast: hooks.toast || noop,
      confirm: hooks.confirm || (() => false),
    };

    let uid = null;
    let email = null;
    let unsubscribers = [];
    // 구독이 오류로 끝나면 false. Firestore 구독은 오류 뒤 다시 살아나지 않으므로 새로 구독해야 한다.
    let watching = false;
    let status = { state: 'off', pending: 0, email: null, lastSyncedAt: null };
    const statusListeners = [];
    let flushing = null;
    let flushAgain = false;
    let fetching = null;
    let fetchAgain = false;
    // 받은 묶음을 처리하다 실패하면, 다시 구독할 때까지 체크포인트를 올리지 않는다(실패한 문서를 다시 받기 위해).
    let checkpointFrozen = false;
    let timer = 0;

    /** 상태는 바로 바꾸고, 대기 중인 변경 수는 읽은 뒤 채워서 알린다. */
    async function setStatus(changes) {
      status = { ...status, ...changes, email };
      try {
        status = { ...status, pending: (await db.getOutbox()).length };
      } catch (error) {
        console.warn('대기 중인 변경 수를 읽지 못했습니다.', error);
      }
      statusListeners.forEach((listener) => listener(status));
    }

    function scheduleFlush() {
      if (flushDelayMs === null || !uid) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        flush().catch((error) => console.warn('동기화 실패', error));
      }, flushDelayMs);
    }

    db.onLocalChange(() => {
      if (uid) scheduleFlush();
      else setStatus({});
    });

    // ------------------------------------------------------------ 받기

    /** 마지막으로 맞춘 이미지 해시. 기록이 다르면 로컬 본문의 해시를 직접 확인한다. */
    async function syncedImageHash(id, local, doc) {
      const remoteHash = doc.question && doc.question.image && doc.question.image.hash;
      if (!remoteHash) return undefined;
      const state = await db.getSyncState(id);
      if (state && state.imageHash === remoteHash) return remoteHash;
      const blob = local && local.question && local.question.image && local.question.image.blob;
      if (blob && (await SyncCore.sha256Hex(blob)) === remoteHash) {
        await db.setSyncState({ id, imageHash: remoteHash });
        return remoteHash;
      }
      return state ? state.imageHash : undefined;
    }

    async function handleNotes(changes) {
      const owner = uid;
      if (!owner || changes.length === 0) {
        if (owner) await setStatus({ state: status.state === 'syncing' ? 'synced' : status.state });
        return;
      }
      let latest;
      try {
        latest = await applyChanges(changes);
      } catch (error) {
        checkpointFrozen = true;
        throw error;
      }
      if (uid !== owner) return;
      const checkpoint = (await db.getSetting(checkpointKey(owner))) || 0;
      if (!checkpointFrozen && latest > checkpoint) await db.setSetting(checkpointKey(owner), latest);
      await setStatus({ lastSyncedAt: new Date().toISOString() });
      await fetchPendingImages();
    }

    /** 원격 변경을 로컬에 적용하고, 묶음의 가장 큰 serverAt을 돌려준다. */
    async function applyChanges(changes) {
      const outbox = new Map((await db.getOutbox()).map((row) => [row.id, row]));
      const puts = [];
      const deleteIds = [];
      const clear = [];
      const changedAt = {};
      let latest = 0;

      for (const { id, data, serverAt } of changes) {
        latest = Math.max(latest, serverAt);
        const pending = outbox.get(id);
        if (SyncCore.decideIncoming(data, pending) !== 'apply') continue;
        if (pending) clear.push({ id, changedAt: pending.changedAt });
        changedAt[id] = data.changedAt;
        if (data.deleted) {
          deleteIds.push(id);
          continue;
        }
        const local = await db.getNote(id);
        puts.push(SyncCore.fromRemoteNote(data, local, await syncedImageHash(id, local, data)));
      }

      // 위에서 읽은 뒤 사용자가 같은 오답을 또 바꿨다면, 저장소가 트랜잭션 안에서 다시 확인해 건너뛴다.
      await db.applyRemote({ puts, deleteIds, clear, changedAt });

      await hook.refreshView();
      const editing = hook.editingId();
      if (editing && deleteIds.includes(editing)) hook.toast(DELETED_WHILE_EDITING);
      return latest;
    }

    async function handleUser(data) {
      if (!data || !data.settingsChangedAt) return;
      const local = await db.getSetting('settingsChangedAt');
      if (local && data.settingsChangedAt <= local) return;
      await db.setSetting('settingsChangedAt', data.settingsChangedAt);
      await db.setSetting('settingsDirty', false);
      await hook.applyStandard(data.subjectStandard);
    }

    const troubleState = () => (isOnline() ? 'error' : 'offline');

    function handleError(error) {
      console.warn('동기화 구독 오류. 지금 동기화나 다시 연결될 때 새로 구독합니다.', error);
      watching = false;
      setStatus({ state: troubleState() });
    }

    /**
     * 본문을 아직 받지 못한 이미지를 받는다. 실패하면 다음 기회에 다시 시도한다.
     * 도는 중에 새로 받는 중인 이미지가 생기면 한 번 더 돈다.
     */
    function fetchPendingImages() {
      if (fetching) {
        fetchAgain = true;
        return fetching;
      }
      fetching = (async () => {
        do {
          fetchAgain = false;
          await fetchOnce();
        } while (fetchAgain && uid);
      })().finally(() => {
        fetching = null;
      });
      return fetching;
    }

    async function fetchOnce() {
      const owner = uid;
      let filled = false;
      for (const note of await db.getAllNotes()) {
        const image = note.question && note.question.image;
        if (uid !== owner || !owner) return;
        if (!image || image.blob || !image.hash) continue;
        try {
          const got = await remote.fetchImage(owner, note.id);
          if (!got || got.meta.hash !== image.hash) continue;
          const blob = await SyncCore.joinImage(got.meta, got.parts);
          if (blob && await db.setImageIfPending(note.id, image.hash, blob)) filled = true;
        } catch (error) {
          console.warn('이미지를 받지 못했습니다. 다음에 다시 시도합니다.', error);
        }
      }
      if (filled) await hook.refreshView();
    }

    // ------------------------------------------------------------ 올리기

    /**
     * 원격이 더 나중에 바뀌어 쓰지 않았을 때('stale'): 그 원격 값을 이미 받았을 수 있으므로
     * 지금의 원격 값을 직접 받아 적용한다. 체크포인트는 건드리지 않는다.
     */
    async function settle(owner, entry, result) {
      await db.clearOutbox(entry.id, entry.changedAt);
      if (result !== 'stale' || uid !== owner) return;
      const current = await remote.getNote(owner, entry.id);
      if (current && uid === owner) await applyChanges([current]);
    }

    async function pushEntry(owner, entry) {
      const note = entry.op === 'put' ? await db.getNote(entry.id) : undefined;
      if (!note) {
        const result = await remote.pushNote(owner, SyncCore.tombstone(entry.id, entry.changedAt), null);
        await settle(owner, entry, result);
        return;
      }

      const image = note.question && note.question.image;
      let hash = null;
      let upload = null;
      if (image && image.blob) {
        hash = await SyncCore.sha256Hex(image.blob);
        const state = await db.getSyncState(note.id);
        if (!state || state.imageHash !== hash) upload = await SyncCore.makeImageUpload(image, hash);
      } else if (image && image.hash) {
        // 아직 받는 중인 이미지: 원격 이미지는 그대로 두고 해시만 다시 적는다.
        hash = image.hash;
      }

      const result = await remote.pushNote(owner, SyncCore.toRemoteNote(note, entry.changedAt, hash), upload);
      if (upload && result === 'written') await db.setSyncState({ id: note.id, imageHash: hash });
      await settle(owner, entry, result);
    }

    /**
     * outbox를 차례로 올린다. 한 항목이 거절돼도 나머지는 계속 올리고, 오프라인이면 멈춘다.
     * 도중에 로그아웃하면 상태를 건드리지 않고 조용히 멈춘다.
     */
    async function flushOnce() {
      const owner = uid;
      await setStatus({ state: 'syncing' });
      let failed = false;
      for (const entry of await db.getOutbox()) {
        if (uid !== owner) return;
        try {
          await pushEntry(owner, entry);
        } catch (error) {
          if (uid !== owner) return;
          console.warn(`오답 ${entry.id}을(를) 올리지 못했습니다. 다음에 다시 시도합니다.`, error);
          failed = true;
          if (!isOnline()) break;
        }
      }
      if (uid !== owner) return;
      try {
        if (!failed && await db.getSetting('settingsDirty')) {
          await remote.pushSettings(owner, {
            subjectStandard: hook.getStandard(),
            settingsChangedAt: await db.getSetting('settingsChangedAt'),
          });
          await db.setSetting('settingsDirty', false);
        }
      } catch (error) {
        if (uid !== owner) return;
        console.warn('과목 기준을 올리지 못했습니다. 다음에 다시 시도합니다.', error);
        failed = true;
      }
      if (uid !== owner) return;
      // 받기가 끊겼거나 오프라인이면, 올릴 것이 없어도 '동기화됨'이 아니다.
      await setStatus(!failed && watching && isOnline()
        ? { state: 'synced', lastSyncedAt: new Date().toISOString() }
        : { state: troubleState() });
    }

    function flush() {
      if (!uid) return Promise.resolve();
      if (flushing) {
        flushAgain = true;
        return flushing;
      }
      flushing = (async () => {
        do {
          flushAgain = false;
          await flushOnce();
        } while (flushAgain && uid);
      })().finally(() => {
        flushing = null;
      });
      return flushing;
    }

    // ------------------------------------------------------------ 연결

    async function subscribe() {
      unsubscribe();
      const since = (await db.getSetting(checkpointKey(uid))) || 0;
      checkpointFrozen = false;
      watching = true;
      unsubscribers.push(remote.watchNotes(uid, since, handleNotes, handleError));
      unsubscribers.push(remote.watchUser(uid, handleUser, handleError));
    }

    async function begin(user) {
      stop();
      uid = user.uid;
      email = user.email;
      await setStatus({ state: 'syncing' });
      await subscribe();
      await flush();
    }

    function unsubscribe() {
      unsubscribers.forEach((off) => off());
      unsubscribers = [];
      watching = false;
    }

    function stop() {
      unsubscribe();
      clearTimeout(timer);
    }

    async function signIn() {
      const user = await remote.signIn();
      const linked = await db.getSetting('syncUid');
      const otherAccount = Boolean(linked) && linked !== user.uid;
      if (otherAccount && !hook.confirm(OTHER_ACCOUNT)) {
        await remote.signOut();
        return false;
      }
      await db.setSetting('syncUid', user.uid);
      await db.setSetting('syncEmail', user.email);
      await db.setSetting('syncActive', true);
      db.setTracking(true);
      // 이미지 기록은 옛 계정 기준이므로, 계정이 바뀌면 비워서 새 계정에 다시 올린다.
      if (otherAccount) await db.clearSyncState();
      if (otherAccount || (await db.getSetting(checkpointKey(user.uid))) === undefined) {
        await db.enqueueAll();
        await db.setSetting(checkpointKey(user.uid), 0);
      }
      await begin(user);
      return true;
    }

    /** 시작할 때 이전 로그인 세션을 이어 간다. 세션이 없으면 다시 로그인하라고 알린다. */
    async function resume() {
      if (!await db.getSetting('syncActive')) {
        await setStatus({ state: 'off' });
        return;
      }
      email = (await db.getSetting('syncEmail')) || null;
      const user = await new Promise((resolve) => {
        let settled = false;
        let unsubscribe = null;
        unsubscribe = remote.onAuth((value) => {
          if (settled) return;
          settled = true;
          resolve(value);
          if (unsubscribe) unsubscribe();
        });
        if (settled) unsubscribe();
      });
      if (!user || user.uid !== await db.getSetting('syncUid')) {
        await setStatus({ state: 'needs-login' });
        return;
      }
      await begin(user);
    }

    /** 로그아웃해도 계정 연결과 변경 기록은 남겨, 다시 로그인하면 그동안의 변경을 올린다. */
    async function signOut() {
      stop();
      uid = null;
      await db.setSetting('syncActive', false);
      await remote.signOut();
      await setStatus({ state: 'off' });
    }

    async function settingsChanged() {
      await db.setSetting('settingsChangedAt', new Date().toISOString());
      await db.setSetting('settingsDirty', true);
      await flush();
    }

    async function syncNow() {
      if (uid && !watching) await subscribe();
      await flush();
      await fetchPendingImages();
    }

    return {
      signIn,
      resume,
      signOut,
      flush,
      syncNow,
      settingsChanged,
      stop,
      getStatus: () => status,
      onStatus(listener) {
        statusListeners.push(listener);
      },
    };
  }

  return { create };
})();
