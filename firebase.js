
import { initializeApp } from "firebase/app";
import { initializeFirestore } from "firebase/firestore";
import { getAuth } from "firebase/auth";

const firebaseConfig = {
  apiKey: "AIzaSyDfOUGKA36qxPh5Xd7noZu1m2KiL3-F2YE",
  authDomain: "did-4c977.firebaseapp.com",
  projectId: "did-4c977",
  storageBucket: "did-4c977.firebasestorage.app",
  messagingSenderId: "16092567392",
  appId: "1:16092567392:web:029096f9844b8134907005"
};

const app = initializeApp(firebaseConfig);

export const db = initializeFirestore(app, {
  experimentalForceLongPolling: true,
  experimentalAutoDetectLongPolling: false
});
export const auth = getAuth(app);
