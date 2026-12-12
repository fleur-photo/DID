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
  pullCloudData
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

  window.dispatchEvent(
    new CustomEvent("firebase-auth-changed", {
      detail: user
    })
  );
});
