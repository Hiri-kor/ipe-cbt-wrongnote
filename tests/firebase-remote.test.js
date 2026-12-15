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
