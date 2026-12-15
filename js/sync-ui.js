'use strict';

/**
 * 동기화 화면 연결: 헤더의 상태 표시와 설정 화면의 "기기 간 동기화" 패널.
 * Firebase는 로그인해 둔 상태일 때만, 앱이 다 뜬 뒤에 불러온다.
 */
const SyncUI = (() => {
  const $ = (selector) => document.querySelector(selector);

  const STATE_TEXT = {
    synced: () => '동기화됨',
    syncing: () => '동기화 중…',
    offline: (status) => `오프라인 (변경 ${status.pending}건 대기)`,
    error: () => '동기화 오류',
    'needs-login': () => '다시 로그인 필요',
  };

  let engine = null;
  let creating = null;
  let status = { state: 'off', pending: 0, email: null, lastSyncedAt: null };

  const isFile = () => location.protocol === 'file:';

  function createEngine() {
    if (engine) return Promise.resolve(engine);
    if (!creating) {
      creating = (async () => {
        if (!window.FirebaseRemote) throw new Error('동기화 모듈을 불러오지 못했습니다.');
        const remote = await window.FirebaseRemote.create(window.FIREBASE_CONFIG);
        engine = Sync.create({
          db: DB,
          remote,
          hooks: {
            applyStandard: App.applyStandard,
            getStandard: App.getStandard,
            refreshView: App.refreshView,
            editingId: App.editingId,
            toast: (message) => App.toast(message, 6000),
            confirm: (message) => window.confirm(message),
          },
        });
        engine.onStatus(render);
        return engine;
      })().catch((error) => {
        creating = null;
        throw error;
      });
    }
    return creating;
  }

  function formatTime(iso) {
    return iso ? new Date(iso).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' }) : '';
  }

  function setMessage(text) {
    $('#sync-message').textContent = text || '';
  }

  async function render(next = status) {
    status = next;
    const { state } = status;

    const badge = $('#sync-status');
    badge.hidden = state === 'off';
    badge.className = `sync-status is-${state}`;
    badge.textContent = STATE_TEXT[state] ? STATE_TEXT[state](status) : '';

    const signedIn = state !== 'off' && state !== 'needs-login';
    $('#sync-signed-in').hidden = !signedIn;
    $('#sync-signed-out').hidden = signedIn;
    if (signedIn) {
      const uid = await DB.getSetting('syncUid');
      const last = status.lastSyncedAt ? ` · 마지막 동기화 ${formatTime(status.lastSyncedAt)}` : '';
      $('#sync-info').textContent = `${status.email || ''} 계정으로 동기화 중${last} · uid: ${uid || ''}`;
    }
    if (state === 'needs-login') setMessage('로그인이 만료되었습니다. 다시 로그인해 주세요.');
  }

  async function signIn() {
    setMessage('');
    try {
      const ready = await createEngine();
      if (await ready.signIn()) App.toast('로그인했습니다. 동기화를 시작합니다.');
    } catch (error) {
      // 로그인 창을 사용자가 닫은 경우는 오류로 보지 않는다.
      if (error && /popup-closed|cancelled-popup/.test(error.code || '')) return;
      // 첫 클릭은 Firebase를 불러오느라 늦어져 브라우저가 로그인 창을 막을 수 있다. 두 번째 클릭은 바로 열린다.
      if (error && error.code === 'auth/popup-blocked') {
        setMessage('브라우저가 로그인 창을 막았습니다. 준비가 끝났으니 "Google로 로그인"을 한 번 더 눌러 주세요.');
        return;
      }
      console.warn(error);
      setMessage((error && error.message) || '로그인하지 못했습니다.');
    }
  }

  async function signOut() {
    if (!engine) return;
    try {
      await engine.signOut();
      setMessage('');
      App.toast('로그아웃했습니다. 이 기기의 오답은 그대로 남고, 바꾼 내용은 다음에 로그인할 때 올라갑니다.', 6000);
    } catch (error) {
      App.reportError('로그아웃하지 못했습니다.', error);
    }
  }

  async function syncNow() {
    if (!engine) return;
    await engine.syncNow();
  }

  /** 과목 기준을 바꿨을 때. 로그아웃 중이어도 기록해 두었다가 다음 로그인 때 올린다. */
  async function settingsChanged() {
    try {
      if (engine) {
        await engine.settingsChanged();
      } else if (await DB.getSetting('syncUid')) {
        await DB.setSetting('settingsChangedAt', new Date().toISOString());
        await DB.setSetting('settingsDirty', true);
      }
    } catch (error) {
      console.warn('과목 기준을 동기화하지 못했습니다.', error);
    }
  }

  /** 다시 연결되면 이어서 동기화한다. 오프라인으로 열어 Firebase를 못 불러왔으면 지금 불러온다. */
  async function resumeOnline() {
    try {
      if (engine) {
        await engine.syncNow();
      } else if (!isFile() && await DB.getSetting('syncActive')) {
        await (await createEngine()).resume();
        setMessage('');
      }
    } catch (error) {
      console.warn('다시 연결된 뒤 동기화를 시작하지 못했습니다.', error);
    }
  }

  async function init() {
    $('#sync-login').addEventListener('click', signIn);
    $('#sync-logout').addEventListener('click', signOut);
    $('#sync-now').addEventListener('click', syncNow);
    $('#sync-status').addEventListener('click', () => {
      if (status.state === 'error' || status.state === 'needs-login') location.hash = '#settings';
    });
    window.addEventListener('online', resumeOnline);

    if (isFile()) {
      $('#sync-login').disabled = true;
      setMessage('파일로 연 경우에는 동기화를 쓸 수 없습니다. 웹 주소로 열어 주세요.');
      return;
    }
    if (!window.FirebaseRemote || !window.FirebaseRemote.isConfigured(window.FIREBASE_CONFIG)) {
      $('#sync-login').disabled = true;
      setMessage('Firebase 설정이 아직 없습니다. 저장소의 docs/firebase-setup.md를 보고 설정해 주세요.');
      return;
    }

    if (!await DB.getSetting('syncActive')) return;
    render({ ...status, state: 'syncing' });
    try {
      await (await createEngine()).resume();
    } catch (error) {
      console.warn('동기화를 시작하지 못했습니다.', error);
      render({ ...status, state: navigator.onLine === false ? 'offline' : 'error' });
      setMessage((error && error.message) || '');
    }
  }

  App.ready.then(init).catch((error) => console.warn('동기화 화면을 준비하지 못했습니다.', error));

  return { settingsChanged };
})();

// 최상위 const는 window 속성이 되지 않는다. app.js가 window.SyncUI로 찾으므로 명시적으로 내보낸다.
window.SyncUI = SyncUI;
