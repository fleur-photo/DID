import { initializeApp } from "firebase/app";
import {
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  memoryLocalCache,
  connectFirestoreEmulator
} from "firebase/firestore";
import { getAuth, connectAuthEmulator } from "firebase/auth";

const firebaseConfig = {
  apiKey: "AIzaSyDfOUGKA36qxPh5Xd7noZu1m2KiL3-F2YE",
  authDomain: "did-4c977.firebaseapp.com",
  projectId: "did-4c977",
  storageBucket: "did-4c977.firebasestorage.app",
  messagingSenderId: "16092567392",
  appId: "1:16092567392:web:029096f9844b8134907005"
};

const app = initializeApp(firebaseConfig);

// ブラウザでは、Firestore のデータと「まだ送れていない書き込み」を端末内（IndexedDB）にも保存する。
// 電波がないときに入れた記録も、次につながったときに自動で送られる。
export const db = initializeFirestore(app, {
  localCache:
    typeof indexedDB !== "undefined"
      ? persistentLocalCache({ tabManager: persistentMultipleTabManager() })
      : memoryLocalCache()
});
export const auth = getAuth(app);

// 開発用: 自分のパソコン（localhost）で ?emulator を付けて開いたときだけ、練習用のFirebaseにつなぐ。
// 本番のサイトでは絶対に使われない。
if (
  typeof location !== "undefined" &&
  ["localhost", "127.0.0.1"].includes(location.hostname) &&
  new URLSearchParams(location.search).has("emulator")
) {
  connectFirestoreEmulator(db, "127.0.0.1", 8080);
  connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
}
