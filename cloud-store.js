// MEMORIA のクラウド保存（schemaVersion 5 / 即時保存方式）
//
// 方針
// - Firestore を「本体」にする。記録を入れた瞬間に Firestore へ書き込む。
// - 電波がないときは Firestore が端末内にためておき、つながったら自動で送る（persistentLocalCache）。
// - ほかの端末の変更は onSnapshot でリアルタイムに受け取り、画面に反映する。
// - 「競合」は作らない。同じ記録を2台で直した場合は、あとから保存した方が残る。
//
// 保存場所（README「データの保存場所」も参照）
//   users/{uid}/sync/v5                    目印（移行の状態）
//   users/{uid}/v5/{種類}/items/{ID}        記録1件 = 1ドキュメント { v: JSON文字列, pos: 並び順 }
//   users/{uid}/v5/settings/fields/{名前}   設定1項目 = 1ドキュメント { v: JSON文字列 }
//   users/{uid}/v5/deleted/items/{種類~ID}  削除した記録の一覧（古い端末からの復活防止）
//
// 値をJSON文字列で保存するのは、Firestoreが保存できない形（配列の中の配列など）を避けるため。

import {
  doc,
  collection,
  getDoc,
  onSnapshot,
  writeBatch,
  runTransaction,
  setDoc
} from "firebase/firestore";

import { db, auth } from "./firebase.js";

export const SCHEMA_VERSION = 5;

// data の中の「記録の一覧」と、その保存先の名前。
export const RECORD_LISTS = [
  { path: ["members"], name: "members" },
  { path: ["switches"], name: "switches" },
  { path: ["notes"], name: "notes" },
  { path: ["messages"], name: "messages" },
  { path: ["meds"], name: "meds" },
  { path: ["doses"], name: "doses" },
  { path: ["settings", "sharedTasks", "must"], name: "sharedTasksMust" },
  { path: ["settings", "sharedTasks", "please"], name: "sharedTasksPlease" },
  { path: ["settings", "sharedTasks", "care"], name: "sharedTasksCare" },
  { path: ["settings", "connections"], name: "connections", optional: true },
  { path: ["settings", "abilityItems"], name: "abilityItems", optional: true },
  { path: ["settings", "switchMethodItems"], name: "switchMethodItems", optional: true },
  { path: ["settings", "rouletteHistory"], name: "rouletteHistory", optional: true },
  { path: ["settings", "genderItems"], name: "genderItems", optional: true },
  { path: ["settings", "roleItems"], name: "roleItems", optional: true },
  // 通知（30日分）。アプリが自分で作る記録。
  { path: ["notices"], name: "notices", optional: true },
  // ポップアップ交代（1回分のまとめと、個々の交代）。個々の交代を別にするのは、2台で同時に記録しても消えないようにするため。
  { path: ["popups"], name: "popups", optional: true },
  { path: ["popupTaps"], name: "popupTaps", optional: true }
];

// クラウドに送らない、この端末だけの項目。
export const DEVICE_ONLY_SETTINGS = new Set([
  "autoSyncEnabled",
  "autoSyncPending"
]);

// 記録の一覧として別に保存する settings の項目。
const LIST_SETTINGS = new Set(
  RECORD_LISTS.filter(list => list.path[0] === "settings")
    .map(list => list.path[1])
);

// ---------------------------------------------------------------------------
// data ⇔ 保存用の形 の変換（Firestoreに依存しないので、テストしやすい）
// ---------------------------------------------------------------------------

function getPath(target, path) {
  let value = target;
  for (const key of path) {
    if (value === undefined || value === null) return undefined;
    value = value[key];
  }
  return value;
}

function setPath(target, path, value) {
  let parent = target;
  for (const key of path.slice(0, -1)) {
    if (!parent[key] || typeof parent[key] !== "object") parent[key] = {};
    parent = parent[key];
  }
  if (value === undefined) delete parent[path[path.length - 1]];
  else parent[path[path.length - 1]] = value;
}

export function stableStringify(value) {
  if (Array.isArray(value)) {
    return `[${value.map(item => stableStringify(item === undefined ? null : item)).join(",")}]`;
  }
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .filter(key => value[key] !== undefined)
      .sort()
      .map(key => `${JSON.stringify(key)}:${stableStringify(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function encodeId(id) {
  return encodeURIComponent(String(id));
}

// data を「保存する単位」に分ける。
// 戻り値: Map<"種類/ID" または "settings/名前", { list, id, pos, json }>
export function toEntries(data) {
  const entries = new Map();
  const presentLists = [];

  for (const list of RECORD_LISTS) {
    const items = getPath(data, list.path);

    if (items === undefined && list.optional) continue;
    if (!Array.isArray(items)) continue;

    presentLists.push(list.name);

    items.forEach((item, pos) => {
      if (!item || typeof item !== "object" || typeof item.id !== "string" || !item.id) {
        throw new Error(`${list.name} にIDのない記録があります。`);
      }
      entries.set(`${list.name}/${item.id}`, {
        list: list.name,
        id: item.id,
        pos,
        json: stableStringify(item)
      });
    });
  }

  const settings = data.settings || {};
  const fields = { ...settings };

  for (const key of LIST_SETTINGS) delete fields[key];
  for (const key of DEVICE_ONLY_SETTINGS) delete fields[key];

  // sharedTasks は中身を一覧として保存するので、ここでは扱わない。
  delete fields.sharedTasks;

  fields.currentMember = data.currentMember ?? "";
  fields.__lists = presentLists.filter(name =>
    RECORD_LISTS.find(list => list.name === name).optional
  ).sort();

  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    entries.set(`settings/${key}`, {
      list: "settings",
      id: key,
      pos: 0,
      json: stableStringify(value)
    });
  }

  return entries;
}

// 保存用の形から data を組み立てる。
export function fromEntries(entries, base = {}) {
  // 別のアカウントの控えしかない時などは、手元の控えを null で渡されることがある
  base = base || {};
  const fields = {};
  for (const entry of entries.values()) {
    if (entry.list === "settings") fields[entry.id] = JSON.parse(entry.json);
  }

  const lists = new Set(fields.__lists || []);
  const data = {
    members: [],
    switches: [],
    notes: [],
    messages: [],
    meds: [],
    doses: [],
    currentMember: typeof fields.currentMember === "string" ? fields.currentMember : "",
    sync: { tombstones: [], conflicts: [] },
    settings: {}
  };

  delete fields.__lists;
  delete fields.currentMember;

  data.settings = {
    ...fields,
    sharedTasks: { must: [], please: [], care: [] }
  };

  // この端末だけの項目は、手元の値を引き継ぐ。
  for (const key of DEVICE_ONLY_SETTINGS) {
    if (base.settings?.[key] !== undefined) data.settings[key] = base.settings[key];
  }

  const grouped = new Map();
  for (const entry of entries.values()) {
    if (entry.list === "settings") continue;
    if (!grouped.has(entry.list)) grouped.set(entry.list, []);
    grouped.get(entry.list).push(entry);
  }

  for (const list of RECORD_LISTS) {
    const items = (grouped.get(list.name) || [])
      .sort((a, b) => a.pos - b.pos || (a.id < b.id ? -1 : 1))
      .map(entry => JSON.parse(entry.json));

    if (list.optional && !lists.has(list.name) && !items.length) continue;
    setPath(data, list.path, items);
  }

  return data;
}

// 2つの保存単位の一覧を比べて、書き込みと削除の一覧を作る。
export function diffEntries(before, after) {
  const writes = [];
  const deletes = [];

  for (const [key, entry] of after) {
    const old = before.get(key);
    if (!old || old.json !== entry.json || old.pos !== entry.pos) writes.push(entry);
  }

  for (const [key, entry] of before) {
    if (!after.has(key)) deletes.push(entry);
  }

  return { writes, deletes };
}

function updatedAtOf(record) {
  const time = Date.parse(record?.syncMeta?.updatedAt || record?.updatedAt || "");
  return Number.isFinite(time) ? time : 0;
}

// 移行と「端末に残っていた記録の取り込み」に使う。競合は作らず、新しい方を残す。
// deleted: Map<"種類/ID", 削除日時(ms)>
export function mergeNewest(cloud, incoming, deleted = new Map()) {
  const result = structuredClone(cloud);

  for (const list of RECORD_LISTS) {
    const cloudItems = getPath(result, list.path);
    const incomingItems = getPath(incoming, list.path);

    if (!Array.isArray(incomingItems)) continue;

    const merged = Array.isArray(cloudItems) ? [...cloudItems] : [];
    const index = new Map(merged.map((item, i) => [item.id, i]));

    for (const item of incomingItems) {
      if (!item?.id) continue;
      const deletedAt = deleted.get(`${list.name}/${item.id}`);
      if (deletedAt !== undefined && deletedAt >= updatedAtOf(item)) continue;

      if (!index.has(item.id)) {
        index.set(item.id, merged.length);
        merged.push(item);
      } else if (updatedAtOf(item) > updatedAtOf(merged[index.get(item.id)])) {
        merged[index.get(item.id)] = item;
      }
    }

    // 手元の削除記録の方が新しければ、クラウドの記録も消す。
    const kept = merged.filter(item => {
      const deletedAt = deleted.get(`${list.name}/${item.id}`);
      return deletedAt === undefined || deletedAt < updatedAtOf(item);
    });

    if (kept.length || cloudItems !== undefined || !list.optional) {
      setPath(result, list.path, kept);
    }
  }

  // 設定は、クラウドにない項目だけを手元から補う。
  result.settings = result.settings || {};
  for (const [key, value] of Object.entries(incoming?.settings || {})) {
    if (LIST_SETTINGS.has(key) || key === "sharedTasks" || DEVICE_ONLY_SETTINGS.has(key)) continue;
    if (result.settings[key] === undefined && value !== undefined) {
      result.settings[key] = structuredClone(value);
    }
  }

  if (!result.currentMember && incoming?.currentMember) {
    result.currentMember = incoming.currentMember;
  }

  return result;
}

// 旧形式の削除記録（tombstones）を Map にする。
export function tombstoneMap(sync) {
  const map = new Map();
  const names = {
    "sharedTasks.must": "sharedTasksMust",
    "sharedTasks.please": "sharedTasksPlease",
    "sharedTasks.care": "sharedTasksCare"
  };

  for (const item of sync?.tombstones || []) {
    const time = Date.parse(item?.deletedAt || "");
    if (!item?.collection || !item?.id || !Number.isFinite(time)) continue;
    const key = `${names[item.collection] || item.collection}/${item.id}`;
    map.set(key, Math.max(map.get(key) ?? 0, time));
  }

  return map;
}

// ---------------------------------------------------------------------------
// Firestore とのやりとり
// ---------------------------------------------------------------------------

function userRef(uid) {
  return doc(db, "users", uid);
}

function markerRef(uid) {
  return doc(userRef(uid), "sync", "v5");
}

function itemsRef(uid, list) {
  return collection(userRef(uid), "v5", list, list === "settings" ? "fields" : "items");
}

function entryRef(uid, entry) {
  return doc(itemsRef(uid, entry.list), encodeId(entry.id));
}

const LISTEN_TARGETS = [...RECORD_LISTS.map(list => list.name), "settings", "deleted"];

const state = {
  uid: null,
  unsubscribers: [],
  entries: new Map(),
  deleted: new Map(),
  ready: new Set(),
  fromServer: new Set(),
  pending: new Set(),
  marker: undefined,
  markerFromServer: false,
  error: null,
  onChange: null,
  onStatus: null
};

function emitStatus() {
  state.onStatus?.(syncStatus());
}

export function syncStatus() {
  if (state.error) return "error";
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return state.pending.size ? "offline-pending" : "offline";
  }
  if (state.pending.size) return "syncing";
  return "synced";
}

export function stopCloud() {
  for (const unsubscribe of state.unsubscribers) {
    try { unsubscribe(); } catch { /* 停止時のエラーは無視 */ }
  }
  Object.assign(state, {
    uid: null,
    unsubscribers: [],
    entries: new Map(),
    deleted: new Map(),
    ready: new Set(),
    fromServer: new Set(),
    pending: new Set(),
    marker: undefined,
    markerFromServer: false,
    error: null
  });
}

function decodeEntry(list, snapshot) {
  const value = snapshot.data();
  return {
    list,
    id: decodeURIComponent(snapshot.id),
    pos: Number(value.pos) || 0,
    json: String(value.v)
  };
}

// 受信を始める。onChange(entries) はクラウドの内容が変わるたびに呼ばれる。
export function startCloud(uid, { onChange, onStatus } = {}) {
  stopCloud();
  state.uid = uid;
  state.onChange = onChange || null;
  state.onStatus = onStatus || null;

  for (const target of LISTEN_TARGETS) {
    state.unsubscribers.push(onSnapshot(
      itemsRef(uid, target),
      { includeMetadataChanges: true },
      snapshot => {
        let changed = false;

        for (const change of snapshot.docChanges()) {
          changed = true;
          const id = decodeURIComponent(change.doc.id);

          if (target === "deleted") {
            if (change.type === "removed") state.deleted.delete(id);
            else state.deleted.set(id, Number(change.doc.data().at) || 0);
            continue;
          }

          const key = `${target}/${id}`;
          if (change.type === "removed") state.entries.delete(key);
          else state.entries.set(key, decodeEntry(target, change.doc));
        }

        state.ready.add(target);
        if (!snapshot.metadata.fromCache) state.fromServer.add(target);
        if (snapshot.metadata.hasPendingWrites) state.pending.add(target);
        else state.pending.delete(target);

        emitStatus();
        if (changed && cloudReady()) state.onChange?.(state.entries);
      },
      error => {
        console.warn("クラウドの受信を停止しました:", error);
        state.error = error;
        emitStatus();
      }
    ));
  }

  state.unsubscribers.push(onSnapshot(
    markerRef(uid),
    { includeMetadataChanges: true },
    snapshot => {
      state.marker = snapshot.exists() ? snapshot.data() : null;
      if (!snapshot.metadata.fromCache) state.markerFromServer = true;
    },
    error => {
      state.error = error;
      emitStatus();
    }
  ));
}

export function cloudReady() {
  return LISTEN_TARGETS.every(target => state.ready.has(target)) && state.marker !== undefined;
}

// 端末内の控え（Firestore のキャッシュ）だけで開いてよいか。
// 目印が「移行済み」で、記録が1件以上あるときだけ。控えが消えていたら、サーバーの返事を待つ。
export function cloudCacheUsable() {
  return cloudReady() && state.marker?.status === "ready" && state.entries.size > 0;
}

export function cloudMarkerFromServer() {
  return state.markerFromServer === true;
}

export function cloudFromServer() {
  return LISTEN_TARGETS.every(target => state.fromServer.has(target));
}

export async function waitCloud({ server = true, timeout = 30000 } = {}) {
  const deadline = Date.now() + timeout;

  while (!cloudReady() || (server && !cloudFromServer())) {
    if (state.error) {
      throw new Error(
        state.error.code === "permission-denied"
          ? "クラウドを読む権限がありません。Firestoreのセキュリティルールを更新してください。"
          : `クラウドに接続できませんでした: ${state.error.message || state.error}`
      );
    }
    if (Date.now() > deadline) {
      throw new Error("クラウドの読み込みに時間がかかっています。通信環境を確認してください。");
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

export function cloudEntries() {
  return state.entries;
}

export function cloudDeleted() {
  return state.deleted;
}

export function cloudMarker() {
  return state.marker;
}

// 書き込み。Firestore は端末内に先に反映し、通信できたときに送る。
// 戻り値の Promise はサーバーに届いたときに完了する（画面を止めないよう、待たなくてよい）。
export function writeEntries(uid, { writes, deletes }) {
  if (!writes.length && !deletes.length) return Promise.resolve(0);

  const now = Date.now();
  const operations = [
    ...writes.map(entry => ({ type: "set", entry })),
    ...deletes.map(entry => ({ type: "delete", entry }))
  ];
  const commits = [];
  const encoder = new TextEncoder();
  let batch = writeBatch(db);
  let count = 0;
  let bytes = 0;

  const flush = () => {
    if (!count) return;
    commits.push(batch.commit());
    batch = writeBatch(db);
    count = 0;
    bytes = 0;
  };

  for (const operation of operations) {
    const { entry } = operation;
    const size = encoder.encode(entry.json).length + 1024;

    if (size > 1000 * 1024) {
      throw new Error("1件のデータが大きすぎて保存できません（画像を小さくしてください）。");
    }
    if (count >= 200 || bytes + size > 4 * 1024 * 1024) flush();

    if (operation.type === "set") {
      batch.set(entryRef(uid, entry), { v: entry.json, pos: entry.pos });
    } else {
      batch.delete(entryRef(uid, entry));
      if (entry.list !== "settings") {
        batch.set(
          doc(itemsRef(uid, "deleted"), encodeId(`${entry.list}/${entry.id}`)),
          { at: now }
        );
        count += 1;
      }
    }

    count += 1;
    bytes += size;
  }

  flush();
  return Promise.all(commits).then(() => operations.length);
}

// 初めて新形式を使うとき、目印を「移行中」にして1台だけが移行する。
// 移行中の印がこれより古ければ、止まったものとみなして引き継ぐ。
export const MIGRATION_STALE_MS = 60000;

export async function claimMigration(uid, info) {
  return runTransaction(db, async transaction => {
    const current = await transaction.get(markerRef(uid));
    if (current.exists()) {
      // 移行の途中で止まったまま（通信が切れた・アプリを閉じた）の印は、しばらくたったら引き継ぐ。
      // 引き継がないと、このアカウントはずっと「読み込んでいます」のままになる。
      const value = current.data();
      const started = Date.parse(value?.startedAt || "");
      const stale = value?.status !== "ready" &&
        (!Number.isFinite(started) || Date.now() - started > MIGRATION_STALE_MS);
      if (!stale) return false;
    }
    transaction.set(markerRef(uid), {
      schemaVersion: SCHEMA_VERSION,
      status: "migrating",
      startedAt: new Date().toISOString(),
      ...info
    });
    return true;
  });
}

export async function finishMigration(uid, info) {
  await setDoc(markerRef(uid), {
    schemaVersion: SCHEMA_VERSION,
    status: "ready",
    readyAt: new Date().toISOString(),
    ...info
  }, { merge: true });
}

export async function updateMarker(uid, info) {
  await setDoc(markerRef(uid), info, { merge: true });
}

export async function readLegacyPointer(uid) {
  const snapshot = await getDoc(doc(userRef(uid), "sync", "main"));
  if (!snapshot.exists()) return null;
  const value = snapshot.data();
  return value.status === "ready" && value.uploadId ? value : null;
}

export function currentUid() {
  return auth.currentUser?.uid || null;
}
