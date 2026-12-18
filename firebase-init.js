import { auth } from "./firebase.js";

import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
  sendPasswordResetEmail
} from "firebase/auth";

// 旧形式（snapshots）の読み込みだけに使う。新形式では書き込まない。
import { downloadCloudData as downloadLegacyData } from "./firebase-sync.js";

import {
  openSession,
  saveData,
  closeSession,
  syncStatus
} from "./cloud-session.js";

// フレンド・DM・グループ・パートナー（users の外の、人に見せるための場所）
import * as social from "./social.js";

window.firebaseAuth = auth;
window.memoriaSocial = social;

window.firebaseAuthApi = {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut,
  sendPasswordResetEmail
};

// アカウントの削除（設定 > アカウントを削除）。使うときだけ読み込む。
window.memoriaAccount = {
  deleteAccount: (...args) => import("./account-delete.js").then(m => m.deleteAccount(...args))
};

window.memoriaCloud = {
  openSession: (uid, options) =>
    openSession(uid, { ...options, loadLegacy: downloadLegacyData }),
  saveData,
  closeSession,
  syncStatus
};

onAuthStateChanged(auth, (user) => {
  window.firebaseCurrentUser = user;
  window.firebaseAuthResolved = true;

  window.dispatchEvent(
    new CustomEvent("firebase-auth-changed", {
      detail: user
    })
  );
});
