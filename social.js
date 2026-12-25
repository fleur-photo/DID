// フレンド・DM・グループ・パートナー（TODO 5〜8）のクラウドとのやり取りをまとめたもの。
// 自分の記録（users/{uid}）とは別の場所（profiles・friendships・shares・chats など）を使う。
// 画面（index.html）からは window.memoriaSocial 経由で使い、変化があると "social-changed" を送る。

import QR from "qrcode";
import { db } from "./firebase.js";
import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  onSnapshot,
  query,
  where,
  runTransaction,
  writeBatch,
  serverTimestamp,
  deleteField,
  limit,
  getCountFromServer
} from "firebase/firestore";

// 画面が読む今の状態。リスナーが届くたびに書き換える。
const state = {
  uid: null,
  profile: null,
  incoming: [], // 自分あてのフレンド申請
  outgoing: [], // 自分が出したフレンド申請
  friendships: [],
  profiles: {}, // uid → 公開プロフィール（フレンド・申請・チャット相手）
  shares: {}, // 見せてもらっている写し：相手uid → 内容
  myShares: {}, // 自分が書いた写し：相手uid → 内容（見せる範囲の設定の確認用）
  partnerLinks: [], // 自分が関わるパートナーの関係
  inbox: [], // パートナーが記録したもの（自分あて）
  chats: [],
  messages: {}, // chatId → メッセージの配列（開いているチャットだけ）
  unread: {}, // chatId → まだ読んでいないメッセージの数
  ready: false
};

let unsubs = [];
let chatUnsubs = new Map();
let profileUnsubs = new Map();

const pairOf = (a, b) => (a < b ? `${a}_${b}` : `${b}_${a}`);
const otherOf = (users, me) => users.find(u => u !== me) || "";

function changed(kind = "") {
  window.dispatchEvent(new CustomEvent("social-changed", { detail: { kind } }));
}

function watchProfile(uid) {
  if (!uid || profileUnsubs.has(uid)) return;
  profileUnsubs.set(
    uid,
    onSnapshot(
      doc(db, "profiles", uid),
      snap => {
        state.profiles[uid] = snap.exists() ? { uid, ...snap.data() } : null;
        changed("profile");
      },
      () => {}
    )
  );
}

function listen(q, apply, kind) {
  unsubs.push(
    onSnapshot(
      q,
      snap => {
        apply(snap.docs.map(d => ({ id: d.id, ...d.data() })));
        changed(kind);
      },
      error => console.warn("social:", kind, error?.code || error)
    )
  );
}

// トークごとの未読の数。最後に読んだ時刻より後のメッセージを数える（数えるだけなので、中身は読み込まない）。
const unreadKeys = new Map();
async function refreshUnread() {
  const me = state.uid;
  let touched = false;
  for (const c of state.chats) {
    const last = (c.lastReadAt || {})[me] || "";
    if (!c.lastMessageAt || c.lastMessageAt <= last) {
      if (state.unread[c.id]) { state.unread[c.id] = 0; touched = true; }
      unreadKeys.delete(c.id);
      continue;
    }
    const key = c.lastMessageAt + "|" + last;
    if (unreadKeys.get(c.id) === key) continue;
    unreadKeys.set(c.id, key);
    try {
      const snap = await getCountFromServer(query(collection(db, "chats", c.id, "messages"), where("when", ">", last)));
      if (unreadKeys.get(c.id) !== key) continue;
      state.unread[c.id] = Math.max(1, snap.data().count);
    } catch {
      state.unread[c.id] = 1;
    }
    touched = true;
  }
  for (const id of Object.keys(state.unread)) if (!state.chats.some(c => c.id === id)) { delete state.unread[id]; touched = true; }
  if (touched) changed("unread");
}

export function start(uid) {
  if (state.uid === uid) return;
  stop();
  state.uid = uid;
  listen(query(collection(db, "friendRequests"), where("to", "==", uid)), list => {
    state.incoming = list;
    list.forEach(r => watchProfile(r.from));
  }, "requests");
  listen(query(collection(db, "friendRequests"), where("from", "==", uid)), list => {
    state.outgoing = list;
    list.forEach(r => watchProfile(r.to));
  }, "requests");
  listen(query(collection(db, "friendships"), where("users", "array-contains", uid)), list => {
    state.friendships = list;
    list.forEach(f => watchProfile(otherOf(f.users, uid)));
  }, "friends");
  listen(query(collection(db, "shares"), where("viewer", "==", uid)), list => {
    state.shares = Object.fromEntries(list.map(s => [s.owner, s]));
  }, "shares");
  listen(query(collection(db, "shares"), where("owner", "==", uid)), list => {
    state.myShares = Object.fromEntries(list.map(s => [s.viewer, s]));
  }, "myShares");
  const links = { did: [], partner: [] };
  listen(query(collection(db, "partnerLinks"), where("did", "==", uid)), list => {
    links.did = list;
    state.partnerLinks = [...links.did, ...links.partner];
    list.forEach(l => watchProfile(l.partner));
  }, "partners");
  listen(query(collection(db, "partnerLinks"), where("partner", "==", uid)), list => {
    links.partner = list;
    state.partnerLinks = [...links.did, ...links.partner];
    list.forEach(l => watchProfile(l.did));
  }, "partners");
  listen(query(collection(db, "partnerInbox"), where("did", "==", uid)), list => {
    state.inbox = list;
  }, "inbox");
  listen(query(collection(db, "chats"), where("members", "array-contains", uid)), list => {
    state.chats = list;
    list.forEach(c => c.members.forEach(watchProfile));
    refreshUnread();
  }, "chats");
  watchProfile(uid);
  unsubs.push(
    onSnapshot(doc(db, "profiles", uid), snap => {
      state.profile = snap.exists() ? { uid, ...snap.data() } : null;
      state.ready = true;
      changed("me");
    }, () => {})
  );
}

export function stop() {
  unsubs.forEach(u => u());
  unsubs = [];
  chatUnsubs.forEach(u => u());
  chatUnsubs = new Map();
  profileUnsubs.forEach(u => u());
  profileUnsubs = new Map();
  Object.assign(state, {
    uid: null, profile: null, incoming: [], outgoing: [], friendships: [], profiles: {},
    shares: {}, myShares: {}, partnerLinks: [], inbox: [], chats: [], messages: {}, unread: {}, ready: false
  });
  unreadKeys.clear();
}

export function getState() {
  return state;
}

/* ---------- 公開プロフィール ---------- */

// アカウントの種類は最初の1回だけ書く（ルールで変えられない）。
export async function publishProfile(fields) {
  const uid = state.uid;
  if (!uid) return;
  const ref = doc(db, "profiles", uid);
  const snap = await getDoc(ref);
  const body = { ...fields, updatedAt: serverTimestamp() };
  if (snap.exists()) {
    delete body.type;
    await updateDoc(ref, body);
  } else {
    await setDoc(ref, { type: fields.type === "partner" ? "partner" : "did", ...body });
  }
}

export const FRIEND_ID = /^[A-Za-z0-9_]{4,20}$/;

// フレンドIDを決める・変える。重複はトランザクションで防ぐ。
export async function claimFriendId(next) {
  const uid = state.uid;
  if (!FRIEND_ID.test(next)) throw new Error("invalid");
  const key = next.toLowerCase();
  const old = state.profile?.friendIdKey || "";
  await runTransaction(db, async tx => {
    const ref = doc(db, "friendIds", key);
    const taken = await tx.get(ref);
    if (taken.exists() && taken.data().uid !== uid) throw new Error("taken");
    tx.set(ref, { uid });
    if (old && old !== key) tx.delete(doc(db, "friendIds", old));
    tx.update(doc(db, "profiles", uid), { friendId: next, friendIdKey: key, updatedAt: serverTimestamp() });
  });
}

export async function findByFriendId(text) {
  const key = String(text || "").trim().replace(/^@/, "").toLowerCase();
  if (!/^[a-z0-9_]{4,20}$/.test(key)) return null;
  const snap = await getDoc(doc(db, "friendIds", key));
  if (!snap.exists()) return null;
  const prof = await getDoc(doc(db, "profiles", snap.data().uid));
  return prof.exists() ? { uid: prof.id, ...prof.data() } : null;
}

export async function getProfile(uid) {
  const prof = await getDoc(doc(db, "profiles", uid));
  return prof.exists() ? { uid, ...prof.data() } : null;
}

/* ---------- フレンド ---------- */

export async function sendRequest(to) {
  const from = state.uid;
  // 相手からの申請がもう来ていれば、そのまま承認する
  if (state.incoming.some(r => r.from === to)) return acceptRequest(to);
  await setDoc(doc(db, "friendRequests", `${from}_${to}`), { from, to, createdAt: serverTimestamp() });
}

export async function cancelRequest(to) {
  await deleteDoc(doc(db, "friendRequests", `${state.uid}_${to}`));
}

export async function acceptRequest(from) {
  const me = state.uid;
  const users = [me, from].sort();
  await setDoc(doc(db, "friendships", pairOf(me, from)), { users, createdAt: serverTimestamp() });
  await deleteDoc(doc(db, "friendRequests", `${from}_${me}`)).catch(() => {});
  await deleteDoc(doc(db, "friendRequests", `${me}_${from}`)).catch(() => {});
}

export async function declineRequest(from) {
  await deleteDoc(doc(db, "friendRequests", `${from}_${state.uid}`));
}

// フレンド解除。見せていた写しとパートナーの関係も消す（相手から自分の記録は見えなくなる）。
export async function unfriend(other) {
  const me = state.uid;
  const quiet = p => p.catch(() => {});
  await quiet(deleteDoc(doc(db, "shares", `${me}_${other}`)));
  await quiet(deleteDoc(doc(db, "shares", `${other}_${me}`)));
  await quiet(deleteDoc(doc(db, "partnerLinks", `${me}_${other}`)));
  await quiet(deleteDoc(doc(db, "partnerLinks", `${other}_${me}`)));
  await deleteDoc(doc(db, "friendships", pairOf(me, other)));
}

// ブロック：フレンドを解除し、相手からの申請を消し、もう申請できないようにする。
export async function block(other) {
  const me = state.uid;
  await setDoc(doc(db, "blocks", `${me}_${other}`), { blocker: me, blocked: other, createdAt: serverTimestamp() });
  await deleteDoc(doc(db, "friendRequests", `${other}_${me}`)).catch(() => {});
  await deleteDoc(doc(db, "friendRequests", `${me}_${other}`)).catch(() => {});
  if (state.friendships.some(f => f.users.includes(other))) await unfriend(other);
}

export async function listBlocks() {
  const snap = await getDocs(query(collection(db, "blocks"), where("blocker", "==", state.uid)));
  return snap.docs.map(d => d.data());
}

export async function unblock(other) {
  await deleteDoc(doc(db, "blocks", `${state.uid}_${other}`));
}

/* ---------- 見せる範囲の写し ---------- */

// payload は画面側で「見せてよい項目だけ」を詰めたもの。前と同じなら書かない。
const lastWritten = new Map();
export async function writeShare(viewer, payload) {
  const me = state.uid;
  const text = JSON.stringify(payload);
  if (lastWritten.get(viewer) === text) return;
  await setDoc(doc(db, "shares", `${me}_${viewer}`), { owner: me, viewer, ...payload, updatedAt: serverTimestamp() });
  lastWritten.set(viewer, text);
}

/* ---------- パートナー ---------- */

export async function setPartner(partner, { canMeds, canSwitches }) {
  const me = state.uid;
  await setDoc(doc(db, "partnerLinks", `${me}_${partner}`), {
    did: me, partner, canMeds: !!canMeds, canSwitches: !!canSwitches, updatedAt: serverTimestamp()
  });
}

export async function removePartner(did, partner) {
  await deleteDoc(doc(db, "partnerLinks", `${did}_${partner}`));
}

// パートナーが服薬・交代を記録する。DIDの端末が受け取って自分の記録に入れる。
export async function sendPartnerRecord(did, kind, record) {
  const me = state.uid;
  const ref = doc(collection(db, "partnerInbox"));
  await setDoc(ref, { did, partner: me, kind, record, partnerName: state.profile?.name || "", createdAt: serverTimestamp() });
}

export async function consumeInbox(id) {
  await deleteDoc(doc(db, "partnerInbox", id));
}

/* ---------- DM とグループ ---------- */

export async function openDm(other) {
  const me = state.uid;
  const pair = pairOf(me, other);
  const id = `dm_${pair}`;
  if (!state.chats.some(c => c.id === id)) {
    await setDoc(doc(db, "chats", id), {
      type: "dm", pair, members: [me, other].sort(), createdAt: serverTimestamp(), lastMessageAt: null, lastText: "", lastReadAt: {}
    });
  }
  return id;
}

export async function createGroup(name, members) {
  const me = state.uid;
  const ref = doc(collection(db, "chats"));
  const list = [...new Set([me, ...members])].slice(0, 10);
  await setDoc(ref, {
    type: "group", name, admin: me, members: list, createdAt: serverTimestamp(), lastMessageAt: null, lastText: "", lastReadAt: {}
  });
  return ref.id;
}

export async function updateGroup(chatId, fields) {
  await updateDoc(doc(db, "chats", chatId), fields);
}

export async function leaveGroup(chatId) {
  const chat = state.chats.find(c => c.id === chatId);
  if (!chat) return;
  await updateDoc(doc(db, "chats", chatId), { members: chat.members.filter(u => u !== state.uid), lastReadAt: chat.lastReadAt || {} });
}

export async function deleteChat(chatId) {
  await deleteDoc(doc(db, "chats", chatId));
}

export function watchChat(chatId) {
  if (chatUnsubs.has(chatId)) return;
  chatUnsubs.set(
    chatId,
    onSnapshot(
      query(collection(db, "chats", chatId, "messages"), limit(500)),
      snap => {
        state.messages[chatId] = snap.docs
          .map(d => ({ id: d.id, ...d.data() }))
          .sort((a, b) => String(a.when).localeCompare(String(b.when)) || a.id.localeCompare(b.id));
        changed("messages:" + chatId);
      },
      error => console.warn("social: messages", error?.code || error)
    )
  );
}

export function unwatchChat(chatId) {
  chatUnsubs.get(chatId)?.();
  chatUnsubs.delete(chatId);
}

export async function sendMessage(chatId, message) {
  const me = state.uid;
  const when = new Date().toISOString();
  const ref = doc(collection(db, "chats", chatId, "messages"));
  await setDoc(ref, { ...message, from: me, when, reactions: {} });
  const last = message.image ? "画像" : String(message.text || "").slice(0, 80);
  await updateDoc(doc(db, "chats", chatId), { lastMessageAt: when, lastText: last, [`lastReadAt.${me}`]: when });
}

export async function markRead(chatId) {
  const me = state.uid;
  const chat = state.chats.find(c => c.id === chatId);
  if (!chat?.lastMessageAt) return;
  if ((chat.lastReadAt || {})[me] >= chat.lastMessageAt) return;
  await updateDoc(doc(db, "chats", chatId), { [`lastReadAt.${me}`]: chat.lastMessageAt });
}

export async function react(chatId, messageId, kind) {
  const me = state.uid;
  const msg = (state.messages[chatId] || []).find(m => m.id === messageId);
  const same = msg?.reactions?.[me] === kind;
  await updateDoc(doc(db, "chats", chatId, "messages", messageId), {
    [`reactions.${me}`]: same ? deleteField() : kind
  });
}

export async function deleteMessage(chatId, messageId) {
  await deleteDoc(doc(db, "chats", chatId, "messages", messageId));
}

/* ---------- アカウント削除のとき ---------- */

// 自分の公開プロフィール、フレンド関係、見せていた写し、チャットの参加を消す。
// 他の人の記録（相手が送ったメッセージなど）は消さない。
export async function removeSocialData(uid) {
  const quiet = p => p.catch(() => {});
  const all = async (q, fn) => {
    const snap = await getDocs(q).catch(() => ({ docs: [] }));
    for (const d of snap.docs) await quiet(fn(d));
  };
  const c = name => collection(db, name);
  await all(query(c("shares"), where("owner", "==", uid)), d => deleteDoc(d.ref));
  await all(query(c("shares"), where("viewer", "==", uid)), d => deleteDoc(d.ref));
  await all(query(c("partnerLinks"), where("did", "==", uid)), d => deleteDoc(d.ref));
  await all(query(c("partnerLinks"), where("partner", "==", uid)), d => deleteDoc(d.ref));
  await all(query(c("partnerInbox"), where("did", "==", uid)), d => deleteDoc(d.ref));
  await all(query(c("friendRequests"), where("from", "==", uid)), d => deleteDoc(d.ref));
  await all(query(c("friendRequests"), where("to", "==", uid)), d => deleteDoc(d.ref));
  await all(query(c("blocks"), where("blocker", "==", uid)), d => deleteDoc(d.ref));
  await all(query(c("chats"), where("members", "array-contains", uid)), d => {
    const chat = d.data();
    if (chat.type === "dm" || chat.admin === uid) return deleteDoc(d.ref);
    return updateDoc(d.ref, { members: chat.members.filter(u => u !== uid), lastReadAt: chat.lastReadAt || {} });
  });
  await all(query(c("friendships"), where("users", "array-contains", uid)), d => deleteDoc(d.ref));
  const prof = await getDoc(doc(db, "profiles", uid)).catch(() => null);
  const key = prof?.exists() ? prof.data().friendIdKey : "";
  if (key) await quiet(deleteDoc(doc(db, "friendIds", key)));
  await quiet(deleteDoc(doc(db, "profiles", uid)));
}

/* ---------- QRコード ---------- */

// プロフィールのQRコード（SVG）。中身は「このアプリのURL#add=フレンドID」。
// iPhone のカメラで読んでも、アプリ内の読み取りでも、フレンド申請の画面が開く。
// QRコードを作る部品は、あとから読み込むと、通信や更新のタイミングで読み込みに失敗することがあるので、
// アプリ本体に最初から入れておく（数十KBと小さい）。
export async function qrSvg(text) {
  return QR.toString(text, { type: "svg", margin: 1, errorCorrectionLevel: "M", color: { dark: "#1f4456", light: "#ffffff" } });
}

// カメラの1コマや写真（ImageData）からQRコードを読む。読めなければ空文字。
// 写真から読むとき（both=true）は、白黒が反対のQRコードも試す（1回だけなので遅くならない）。
export async function readQr(imageData, both = false) {
  const { default: jsQR } = await import("jsqr");
  const hit = jsQR(imageData.data, imageData.width, imageData.height, { inversionAttempts: both ? "attemptBoth" : "dontInvert" });
  return hit?.data || "";
}

export { pairOf, otherOf, writeBatch };
