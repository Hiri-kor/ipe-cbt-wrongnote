'use strict';

/**
 * Firebase 웹 앱 설정. docs/firebase-setup.md의 순서대로 Firebase 프로젝트를 만든 뒤,
 * 콘솔의 "프로젝트 설정 → 내 앱 → SDK 설정 및 구성"에 나오는 값을 붙여 넣는다.
 *
 * 이 값들은 공개되어도 되는 식별자다. 데이터 접근은 firestore.rules의 보안 규칙이 막는다.
 * 값이 비어 있으면 설정 화면의 로그인 버튼이 꺼진다.
 */
window.FIREBASE_CONFIG = {
  apiKey: 'AIzaSyBorl09aTVW4K2P-D6Cw2LXaVep6Khn-BE',
  authDomain: 'cbt-wrongnote.firebaseapp.com',
  projectId: 'cbt-wrongnote',
  storageBucket: 'cbt-wrongnote.firebasestorage.app',
  messagingSenderId: '720828436798',
  appId: '1:720828436798:web:6f5e44679880cbba2f9c6f',
};
