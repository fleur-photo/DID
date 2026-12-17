import { db, auth } from "./firebase.js";

import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
  sendPasswordResetEmail
} from "firebase/auth";

import {
  checkCloudData,
  uploadInitialData,
  downloadCloudData,
  syncCloudData,
  pullCloudData,
  startLiveSync,
  stopLiveSync
} from "./firebase-sync.js";

window.firebaseDb = db;
window.firebaseAuth = auth;

window.firebaseAuthApi = {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut,
  sendPasswordResetEmail
};

window.firebaseSyncApi = {
  checkCloudData,
  uploadInitialData,
  downloadCloudData,
  syncCloudData,
  pullCloudData
};

onAuthStateChanged(auth, (user) => {
  window.firebaseCurrentUser = user;

  // ログイン中はクラウドの変更をリアルタイムで受け取る。
  if (user) startLiveSync(user);
  else stopLiveSync();

  window.dispatchEvent(
    new CustomEvent("firebase-auth-changed", {
      detail: user
    })
  );
});
