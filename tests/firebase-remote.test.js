'use strict';

test('firebase config check', () => {
  assertEqual(FirebaseRemote.isConfigured(undefined), false);
  assertEqual(FirebaseRemote.isConfigured({ apiKey: '', projectId: '' }), false);
  assertEqual(FirebaseRemote.isConfigured({ apiKey: 'k', projectId: 'p', authDomain: 'p.firebaseapp.com', appId: 'a' }), true);
});

test('create rejects empty config without loading the SDK', async () => {
  let message = '';
  try {
    await FirebaseRemote.create({ apiKey: '' });
  } catch (error) {
    message = error.message;
  }
  assertEqual(message, 'Firebase 설정이 비어 있습니다. docs/firebase-setup.md를 보세요.');
});

test('FirebaseRemote is reachable as window property', () => {
  // sync-ui.js는 window.FirebaseRemote로 찾는다. 최상위 const는 window 속성이 되지 않는다.
  assert(window.FirebaseRemote === FirebaseRemote, 'window.FirebaseRemote');
});
