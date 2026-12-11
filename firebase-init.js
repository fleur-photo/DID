
import { db, auth } from "./firebase.js";

import {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
  sendPasswordResetEmail
} from "firebase/auth";

window.firebaseDb = db;
window.firebaseAuth = auth;

window.firebaseAuthApi = {
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut,
  sendPasswordResetEmail
};

onAuthStateChanged(auth, (user) => {
  window.firebaseCurrentUser = user;

  window.dispatchEvent(
    new CustomEvent("firebase-auth-changed", {
      detail: user
    })
  );
});
