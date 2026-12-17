// テスト共通の準備。必ず Firebase エミュレータ（練習用の偽物のFirebase）につなぐ。
// 本番のFirebaseには絶対につながないよう、エミュレータの環境変数がないときは止める。
import { connectFirestoreEmulator, collection, doc, getDoc, getDocs } from "firebase/firestore";
import { connectAuthEmulator, createUserWithEmailAndPassword, signOut } from "firebase/auth";
import { db, auth } from "../firebase.js";

if (!process.env.FIRESTORE_EMULATOR_HOST) {
  throw new Error("テストは `npm test`（エミュレータ経由）で実行してください。本番には接続しません。");
}

const [host, port] = process.env.FIRESTORE_EMULATOR_HOST.split(":");
connectFirestoreEmulator(db, host, Number(port));
connectAuthEmulator(auth, `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST || "127.0.0.1:9099"}`, {
  disableWarnings: true
});

export { db, auth };

let userCount = 0;
export let lastEmail = "";

export async function signInNewUser() {
  await signOut(auth).catch(() => {});
  userCount += 1;
  lastEmail = `tester${Date.now()}${userCount}@example.com`;
  const credential = await createUserWithEmailAndPassword(auth, lastEmail, "password123");
  return credential.user;
}

// 「別の端末」を再現するため、独立したFirebase接続をもう1つ作る。
let otherCount = 0;
export async function otherDeviceDb() {
  const { initializeApp } = await import("firebase/app");
  const { getFirestore } = await import("firebase/firestore");
  const { getAuth, signInWithEmailAndPassword } = await import("firebase/auth");
  otherCount += 1;
  const app = initializeApp(db.app.options, `other-${otherCount}`);
  const otherDb = getFirestore(app);
  const otherAuth = getAuth(app);
  connectFirestoreEmulator(otherDb, host, Number(port));
  connectAuthEmulator(otherAuth, `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST || "127.0.0.1:9099"}`, {
    disableWarnings: true
  });
  await signInWithEmailAndPassword(otherAuth, lastEmail, "password123");
  return { app, db: otherDb };
}

const DEVICE = "test-device";

export function stamp(record, updatedAt = "2026-12-01T00:00:00.000Z", revision = 1) {
  return {
    ...record,
    syncMeta: {
      version: 1,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt,
      deviceId: DEVICE,
      revision
    }
  };
}

// アプリの stampSyncRecord と同じやり方で「編集」する（元の版の印を ancestors に残す）。
export function edit(record, changes, updatedAt, deviceId = "test-device") {
  const old = record.syncMeta;
  return {
    ...record,
    ...changes,
    syncMeta: {
      ...old,
      updatedAt,
      deviceId,
      revision: old.revision + 1,
      ancestors: [
        ...(old.ancestors || []),
        `${old.updatedAt}|${old.deviceId || ""}|${old.revision}`
      ].slice(-30)
    }
  };
}

export function emptyData() {
  return {
    members: [],
    switches: [],
    notes: [],
    messages: [],
    meds: [],
    doses: [],
    currentMember: "",
    sync: { tombstones: [], conflicts: [] },
    settings: {
      systemName: "テスト家",
      sharedTasks: { must: [], please: [], care: [] },
      connections: [],
      abilityItems: [],
      profileOptions: {}
    }
  };
}

export function member(id, name, updatedAt, revision) {
  return stamp({ id, name }, updatedAt, revision);
}

export function note(id, body, updatedAt, revision) {
  return stamp({ id, title: "", body, when: "2026-12-01T00:00" }, updatedAt, revision);
}

export async function listIds(path) {
  const snapshot = await getDocs(collection(db, path));
  return snapshot.docs.map(item => item.id).sort();
}

export async function readDoc(path) {
  const snapshot = await getDoc(doc(db, path));
  return snapshot.exists() ? snapshot.data() : null;
}
