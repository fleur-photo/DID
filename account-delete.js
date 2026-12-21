// アカウントの削除。
//
// 手順:
//   1. パスワードで本人をもう一度確かめる（Firebase は、ログインから時間がたった状態での
//      アカウント削除を断るため。確かめ直しておけば必ず通る）
//   2. クラウドにある、この人の記録をすべて消す（今の形式 v5 と、昔の形式の両方）
//   3. ログイン情報（Firebase Authentication のユーザー）を消す
//   4. この端末に残っているクラウドの控え（IndexedDB）を消す
//
// 記録はルール上「本人だけが読み書きできる」場所 users/{uid} の下にしかないので、
// 本人のログインのまま消せる。ブラウザからは「下にどんな集まりがあるか」を一覧できないため、
// これまでに使ったことのある場所をすべて名前で並べて消す。

import { auth, db } from "./firebase.js";
import { RECORD_LISTS } from "./cloud-store.js";
import {
  collection,
  doc,
  getDocs,
  writeBatch,
  terminate,
  clearIndexedDbPersistence
} from "firebase/firestore";
import {
  EmailAuthProvider,
  reauthenticateWithCredential,
  deleteUser
} from "firebase/auth";

// 昔の形式（snapshots 方式）で使っていた集まりの名前
const LEGACY_LISTS = ["members", "switches", "notes", "messages", "meds", "doses"];
const SNAPSHOT_LISTS = [...LEGACY_LISTS, "profile", "rouletteHistory", "tombstones", "conflicts"];

// 1回の書き込みにまとめられる上限は 500 件。余裕を持って 400 件ずつ消す。
async function deleteRefs(refs) {
  for (let i = 0; i < refs.length; i += 400) {
    const batch = writeBatch(db);
    for (const ref of refs.slice(i, i + 400)) batch.delete(ref);
    await batch.commit();
  }
}

async function refsIn(path) {
  const snapshot = await getDocs(collection(db, ...path));
  return snapshot.docs.map(item => item.ref);
}

// この人のクラウドの記録をすべて消す。戻り値は消した件数。
export async function deleteAllCloudRecords(uid) {
  const base = ["users", uid];
  const refs = [];

  // 今の形式 v5
  for (const list of RECORD_LISTS) refs.push(...await refsIn([...base, "v5", list.name, "items"]));
  refs.push(...await refsIn([...base, "v5", "settings", "fields"]));
  refs.push(...await refsIn([...base, "v5", "deleted", "items"]));
  // メモの写真（photo-store.js）
  refs.push(...await refsIn([...base, "v5", "photos", "items"]));

  // 昔の形式
  for (const name of LEGACY_LISTS) refs.push(...await refsIn([...base, name]));
  // snapshots/{番号} は、中身だけが書かれて親の文書そのものは無いことが多い。
  // 親を一覧しても見つからないので、番号は syncStaging の文書名と sync の uploadId からも集める。
  const snapshotParents = await refsIn([...base, "snapshots"]);
  const stagingRefs = await refsIn([...base, "syncStaging"]);
  const syncSnapshot = await getDocs(collection(db, ...base, "sync"));
  const uploadIds = new Set([
    ...snapshotParents.map(ref => ref.id),
    ...stagingRefs.map(ref => ref.id),
    ...syncSnapshot.docs.map(item => item.data()?.uploadId).filter(id => typeof id === "string" && id)
  ]);
  for (const id of uploadIds) {
    for (const child of SNAPSHOT_LISTS) refs.push(...await refsIn([...base, "snapshots", id, child]));
  }
  refs.push(...snapshotParents, ...stagingRefs);
  refs.push(...syncSnapshot.docs.map(item => item.ref));
  refs.push(...await refsIn([...base, "profile"]));
  refs.push(doc(db, ...base));

  await deleteRefs(refs);
  return refs.length;
}

// 本人の確かめ直し。パスワードが違えば Firebase のエラー（auth/wrong-password など）を投げる。
export async function confirmPassword(password) {
  const user = auth.currentUser;
  if (!user || !user.email) throw Object.assign(new Error("ログインしていません。"), { code: "auth/no-current-user" });
  await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, password));
  return user;
}

// アカウントを削除する。onStep で進み具合を画面に伝える。
export async function deleteAccount(password, { onStep = () => {}, beforeDelete = () => {} } = {}) {
  const user = await confirmPassword(password);
  onStep("records");
  // 画面側の自動保存や受信を止めてから消す（消している途中に書き戻されないように）
  await beforeDelete();
  // フレンド・チャットなど、users の外に置いた自分の分も消す（相手の記録は消さない）
  const { removeSocialData } = await import("./social.js");
  await removeSocialData(user.uid);
  await deleteAllCloudRecords(user.uid);
  onStep("account");
  await deleteUser(user);
  onStep("device");
  try {
    await terminate(db);
    await clearIndexedDbPersistence(db);
  } catch {
    // 端末の控えが消せなくても、クラウドとログイン情報は消えている。次に開いたときに使われることはない。
  }
}
