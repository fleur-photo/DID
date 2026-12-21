// メモの写真の保存場所（Firestore、無料プランの範囲で使う）
//
// 方針
// - Firebase Storage は有料プラン（Blaze）が必要なので使わない。
// - 写真は端末で長い辺1280pxのJPEGに縮めてから、1枚 = 1ドキュメントで保存する。
//     users/{uid}/v5/photos/items/{写真ID}   { v: "data:image/jpeg;base64,...", memo: メモID, at: 日時 }
// - メモ本体（v5/notes）には写真IDだけを持たせる。写真はメモを表示する時にだけ読む。
//   起動時に全部の写真を読み込まないので、通信量と読み込み回数が増えない。
// - Firestore の1ドキュメントは最大1MiB。縮めた写真はその中に収まるように作る（index.html の memoPhotoResize）。

import { doc, setDoc, getDoc, deleteDoc } from "firebase/firestore";
import { db, auth } from "./firebase.js";

const cache = new Map();

function photoRef(id) {
  const uid = auth.currentUser?.uid;
  if (!uid) throw new Error("ログインしていません");
  return doc(db, "users", uid, "v5", "photos", "items", id);
}

// 保存する。電波がなくても端末内にためて、つながったら送られる（Firestore の端末内キャッシュ）。
export function putPhoto(id, dataUrl, memoId) {
  cache.set(id, dataUrl);
  return setDoc(photoRef(id), { v: dataUrl, memo: memoId, at: new Date().toISOString() });
}

// 読む。一度読んだ写真は、この画面を開いている間は覚えておく。
export async function getPhoto(id) {
  if (cache.has(id)) return cache.get(id);
  const snapshot = await getDoc(photoRef(id));
  const value = snapshot.exists() ? snapshot.data()?.v : null;
  if (typeof value === "string" && value.startsWith("data:image/")) {
    cache.set(id, value);
    return value;
  }
  return null;
}

export function deletePhoto(id) {
  cache.delete(id);
  return deleteDoc(photoRef(id));
}
