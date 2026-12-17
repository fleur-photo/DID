import {
  collection,
  doc,
  getDoc,
  getDocs,
  deleteDoc,
  onSnapshot,
  setDoc,
  writeBatch,
  runTransaction
} from "firebase/firestore";

import { db, auth } from "./firebase.js";
import { validateSyncData, mergeSyncData, mergeProfileOptions } from "./sync-merge.js";
import { serializeHistory, restoreHistory, restoreLegacyHistory } from "./history-storage.js";

import {
  safeRouletteSettings,
  serializeRoulette,
  restoreRoulette
} from "./roulette-storage.js";

const COLLECTIONS = [
  "members",
  "switches",
  "notes",
  "messages",
  "meds",
  "doses"
];

const CHUNK_SIZE = 400;
const MAX_CHUNK_BYTES = 4 * 1024 * 1024;

function splitEntries(entries) {
  const encoder = new TextEncoder();
  const chunks = [];
  let chunk = [];
  let bytes = 0;

  for (const entry of entries) {
    const size =
      encoder.encode(JSON.stringify(entry.value)).length +
      encoder.encode(entry.ref.path).length +
      1024;

    if (
      chunk.length &&
      (
        chunk.length >= CHUNK_SIZE ||
        bytes + size > MAX_CHUNK_BYTES
      )
    ) {
      chunks.push(chunk);
      chunk = [];
      bytes = 0;
    }

    chunk.push(entry);
    bytes += size;
  }

  if (chunk.length) chunks.push(chunk);

  return chunks;
}

function getUserRef() {
  const user = auth.currentUser;

  if (!user) {
    throw new Error("ログインが必要です。");
  }

  return doc(db, "users", user.uid);
}

function validateRecords(records, label) {
  if (!Array.isArray(records)) {
    throw new Error(`${label} の形式が正しくありません。`);
  }

  const ids = new Set();

  for (const record of records) {
    if (
      !record ||
      typeof record !== "object" ||
      Array.isArray(record) ||
      typeof record.id !== "string" ||
      !record.id
    ) {
      throw new Error(`${label} にIDのない記録があります。`);
    }

    if (ids.has(record.id)) {
      throw new Error(`${label} に同じIDが重複しています。`);
    }

    ids.add(record.id);
  }

  return records;
}

function validateSyncState(sync, label = "同期情報") {
  try {
    return validateSyncData(sync);
  } catch (error) {
    throw new Error(`${label} の検証に失敗しました: ${error.message}`);
  }
}

import { validateCurrentMemberState } from "./sync-merge.js";

function validateSettingsForSync(settings) {
  if (
    !settings ||
    typeof settings !== "object" ||
    Array.isArray(settings) ||
    typeof settings.systemName !== "string" ||
    !settings.sharedTasks ||
    typeof settings.sharedTasks !== "object" ||
    Array.isArray(settings.sharedTasks)
  ) {
    throw new Error("同期する設定情報の形式が正しくありません。");
  }

  const sharedTasks = {};

  for (const key of ["must", "please", "care"]) {
    sharedTasks[key] = validateRecords(
      settings.sharedTasks[key],
      `sharedTasks.${key}`
    );
  }

  return {
    systemName: settings.systemName,
    ...(settings.currentMemberState !== undefined
      ? {
          currentMemberState:
            validateCurrentMemberState(settings.currentMemberState)
        }
      : {}),
    sharedTasks,
    connections: validateRecords(
      settings.connections ?? [],
      "connections"
    ),
    ...(settings.switchMethodItems !== undefined
      ? {
          switchMethodItems: validateRecords(
            settings.switchMethodItems,
            "switchMethodItems"
          )
        }
      : {}),
    profileOptions: mergeProfileOptions(settings.profileOptions),
    abilityItems: validateRecords(
      settings.abilityItems ?? [],
      "abilityItems"
    )
  };
}

function safeSettingsForSync(settings) {
  const validated = validateSettingsForSync(settings);

  const sharedTasks = {};

  for (const key of ["must", "please", "care"]) {
    sharedTasks[key] = validated.sharedTasks[key].map(item => {
      if (
        typeof item.text !== "string" ||
        (item.syncMeta !== undefined &&
          (!item.syncMeta ||
           typeof item.syncMeta !== "object" ||
           Array.isArray(item.syncMeta)))
      ) {
        throw new Error(
          `sharedTasks.${key} に形式が正しくない記録があります。`
        );
      }

      return {
        id: item.id,
        text: item.text,
        ...(item.syncMeta !== undefined
          ? { syncMeta: item.syncMeta }
          : {})
      };
    });
  }

  return {
    systemName: validated.systemName,
    ...(validated.currentMemberState !== undefined
      ? { currentMemberState: validated.currentMemberState }
      : {}),
    ...safeRouletteSettings(settings),
    sharedTasks,
    connections: validated.connections.map(item => {
      if (
        typeof item.from !== "string" ||
        !item.from.trim() ||
        typeof item.to !== "string" ||
        !item.to.trim() ||
        item.from === item.to ||
        typeof item.easy !== "boolean" ||
        typeof item.instant !== "boolean" ||
        (item.syncMeta !== undefined &&
         (!item.syncMeta ||
          typeof item.syncMeta !== "object" ||
          Array.isArray(item.syncMeta)))
      ) {
        throw new Error("つながりの形式が正しくありません。");
      }

      return {
        id: item.id,
        from: item.from,
        to: item.to,
        easy: item.easy,
        instant: item.instant,
        ...(item.syncMeta !== undefined
          ? { syncMeta: item.syncMeta } : {})
      };
    }),
    ...(validated.switchMethodItems !== undefined
      ? {
          switchMethodItems: validated.switchMethodItems.map(item => {
            if (
              typeof item.name !== "string" ||
              !item.name.trim() ||
              !Number.isSafeInteger(item.order) ||
              item.order < 0 ||
              typeof item.archived !== "boolean" ||
              (item.syncMeta !== undefined &&
                (!item.syncMeta ||
                 typeof item.syncMeta !== "object" ||
                 Array.isArray(item.syncMeta)))
            ) {
              throw new Error(
                "交代方法の形式が正しくありません。"
              );
            }

            return {
              id: item.id,
              name: item.name,
              order: item.order,
              archived: item.archived,
              ...(item.syncMeta !== undefined
                ? { syncMeta: item.syncMeta }
                : {})
            };
          })
        }
      : {}),
    profileOptions: validated.profileOptions,
    abilityItems: validated.abilityItems.map(item => {
      if (
        typeof item.name !== "string" ||
        !item.name.trim() ||
        (item.archived !== undefined &&
         typeof item.archived !== "boolean") ||
        (item.syncMeta !== undefined &&
         (!item.syncMeta ||
          typeof item.syncMeta !== "object" ||
          Array.isArray(item.syncMeta)))
      ) {
        throw new Error("マスタ項目の形式が正しくありません。");
      }

      return {
        id: item.id,
        name: item.name,
        ...(item.archived !== undefined
          ? { archived: item.archived } : {}),
        ...(item.syncMeta !== undefined
          ? { syncMeta: item.syncMeta } : {})
      };
    })
  };
}

function safeSyncState(sync) {
  return validateSyncState(sync);
}

function buildHistoryEntries(snapshotRef, sync) {
  const serialized = serializeHistory(sync);
  const entries = [];

  for (const name of ["tombstones", "conflicts"]) {
    for (const item of serialized.records[name]) {
      entries.push({
        ref: doc(snapshotRef, name, item.id),
        value: item.value
      });
    }
  }

  return {
    entries,
    historyCounts: serialized.historyCounts
  };
}


function buildRouletteEntries(snapshotRef, settings, members) {
  const serialized = serializeRoulette(settings, members);
  const {
    rouletteHistory,
    pendingCall,
    ...profileSettings
  } = settings;

  return {
    settings: profileSettings,
    rouletteHistoryCount: serialized.rouletteHistoryCount,
    pendingCall: serialized.pendingCall,
    entries: serialized.records.map(item => ({
      ref: doc(snapshotRef, "rouletteHistory", item.id),
      value: item
    }))
  };
}


function validateEntries(entries) {
  const MAX_DOCUMENT_BYTES = 900 * 1024;
  const encoder = new TextEncoder();

  for (const entry of entries) {
    const serialized = JSON.stringify(entry.value);

    if (typeof serialized !== "string") {
      throw new Error("保存できない形式のデータがあります。");
    }

    const bytes = encoder.encode(serialized).length;

    if (bytes > MAX_DOCUMENT_BYTES) {
      throw new Error(
        `1件のデータが大きすぎます（${Math.ceil(bytes / 1024)} KiB）。アップロードを中止しました。`
      );
    }
  }
}


// ---------------------------------------------------------------------------
// 保存形式について（README「データの保存場所」も参照）
//
// 新形式（schemaVersion 4 / live）
//   users/{uid}/sync/live                … 目印（移行元や旧形式の取り込み状況）
//   users/{uid}/live/current/{種類}/{ID} … 記録を1件ずつ保存する。変更した分だけ書く。
//
// 旧形式（schemaVersion 1〜3 / snapshots）
//   users/{uid}/sync/main                … 旧形式の目印
//   users/{uid}/snapshots/{uploadId}/... … 同期のたびに作られた全件コピー
//   旧形式のデータは一切削除しない。移行元・控えとしてそのまま残す。
// ---------------------------------------------------------------------------

const LIVE_SCHEMA_VERSION = 4;
const LIVE_SUBCOLLECTIONS = [
  ...COLLECTIONS,
  "profile",
  "tombstones",
  "conflicts",
  "rouletteHistory"
];
const LIVE_READY_TIMEOUT_MS = 20000;

function livePointerRef(userRef) {
  return doc(userRef, "sync", "live");
}

function legacyPointerRef(userRef) {
  return doc(userRef, "sync", "main");
}

function liveRootRef(userRef) {
  return doc(userRef, "live", "current");
}

// Firestoreのマップは項目の順番を保証しないため、順番をそろえて比べる。
export function stableStringify(value) {
  if (Array.isArray(value)) {
    return `[${value.map(item => stableStringify(item)).join(",")}]`;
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

// Firestoreは undefined を保存できないため、JSONとして保存できる形にそろえる。
function plainValue(value) {
  return JSON.parse(JSON.stringify(value));
}

// --- 旧形式・新形式で共通の組み立て処理 ------------------------------------

// list(name) は [{ id, value }] を返す関数。
async function assembleCloudData(profile, version, list) {
  let history;

  if (version === 1) {
    history = restoreLegacyHistory(profile.sync);
  } else if (
    version === 2 ||
    version === 3 ||
    version === LIVE_SCHEMA_VERSION
  ) {
    history = restoreHistory(profile.historyCounts, {
      tombstones: await list("tombstones"),
      conflicts: await list("conflicts")
    });
  } else {
    throw new Error("未対応の保存形式です。");
  }

  const result = {
    members: [],
    switches: [],
    notes: [],
    messages: [],
    meds: [],
    doses: [],
    settings: safeSettingsForSync(profile.settings),
    sync: history
  };

  for (const name of COLLECTIONS) {
    const items = await list(name);

    result[name] = items.map(item => {
      const data = item.value;

      if (data.id !== undefined && data.id !== item.id) {
        throw new Error(
          `${name} にドキュメントIDと記録IDが一致しないデータがあります。`
        );
      }

      return { ...data, id: item.id };
    });

    validateRecords(result[name], name);
  }

  const roulette =
    version === 3 || version === LIVE_SCHEMA_VERSION
      ? restoreRoulette(profile, await list("rouletteHistory"))
      : {};

  result.settings = {
    ...safeSettingsForSync(profile.settings),
    ...roulette
  };

  return result;
}

function buildEntries(rootRef, data) {
  const settings = safeSettingsForSync(data.settings);
  const sync = safeSyncState(data.sync);
  const history = buildHistoryEntries(rootRef, sync);
  const roulette = buildRouletteEntries(rootRef, settings, data.members);
  const entries = [...history.entries, ...roulette.entries];

  for (const name of COLLECTIONS) {
    for (const item of validateRecords(data[name], name)) {
      entries.push({
        ref: doc(collection(rootRef, name), String(item.id)),
        value: item
      });
    }
  }

  // 件数情報を持つprofileは、ほかの記録を書き終えてから最後に書く。
  entries.push({
    ref: doc(rootRef, "profile", "main"),
    value: {
      settings: roulette.settings,
      rouletteHistoryCount: roulette.rouletteHistoryCount,
      pendingCall: roulette.pendingCall,
      historyCounts: history.historyCounts
    }
  });

  for (const entry of entries) {
    entry.value = plainValue(entry.value);
  }

  validateEntries(entries);

  return entries;
}

function safeDeviceData(localData) {
  if (
    !localData ||
    typeof localData !== "object" ||
    Array.isArray(localData)
  ) {
    throw new Error("端末データの形式が正しくありません。");
  }

  const result = {};

  for (const name of COLLECTIONS) {
    result[name] = validateRecords(localData[name], name);
  }

  result.settings = safeSettingsForSync(localData.settings);
  result.sync = safeSyncState(localData.sync);

  return result;
}

async function commitOperations(operations) {
  // profile（最後の要素）が必ず最後のまとまりに入るよう、順番どおりに分ける。
  for (const chunk of splitEntries(operations)) {
    const batch = writeBatch(db);

    for (const operation of chunk) {
      if (operation.type === "delete") {
        batch.delete(operation.ref);
      } else {
        batch.set(operation.ref, operation.value);
      }
    }

    await batch.commit();
  }
}

// --- 旧形式（snapshots）の読み込み。書き込みはしない --------------------------

async function readLegacyPointer(userRef) {
  const snapshot = await getDoc(legacyPointerRef(userRef));

  if (
    !snapshot.exists() ||
    snapshot.data().status !== "ready" ||
    !snapshot.data().uploadId
  ) {
    return null;
  }

  return snapshot.data();
}

export async function downloadLegacySnapshot(uploadId, schemaVersion = 3) {
  const userRef = getUserRef();
  const snapshotRef = doc(userRef, "snapshots", uploadId);
  const profileSnapshot = await getDoc(doc(snapshotRef, "profile", "main"));

  if (!profileSnapshot.exists()) {
    throw new Error("旧形式のプロフィールデータがありません。");
  }

  return assembleCloudData(
    profileSnapshot.data(),
    schemaVersion,
    async name => {
      const snapshot = await getDocs(collection(snapshotRef, name));
      return snapshot.docs.map(item => ({ id: item.id, value: item.data() }));
    }
  );
}

// --- 新形式（live）のリアルタイム受信 ----------------------------------------
// 一度受信を始めると、Firestoreは変わった記録だけを送ってくる。
// 同期のたびに全件を読み直さないので、読み取り回数を大きく減らせる。

const live = {
  uid: null,
  unsubscribers: [],
  docs: new Map(),
  ready: new Set(),
  livePointer: undefined,
  legacyPointer: undefined,
  error: null,
  waiters: []
};

function notifyLiveWaiters() {
  const waiters = live.waiters;
  live.waiters = [];
  for (const resolve of waiters) resolve();
}

function liveIsReady() {
  return (
    live.livePointer !== undefined &&
    live.legacyPointer !== undefined &&
    LIVE_SUBCOLLECTIONS.every(name => live.ready.has(name))
  );
}

function dispatchCloudChanged() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("firebase-cloud-changed"));
  }
}

export function stopLiveSync() {
  for (const unsubscribe of live.unsubscribers) {
    try {
      unsubscribe();
    } catch {
      // 停止時のエラーは無視してよい。
    }
  }

  live.uid = null;
  live.unsubscribers = [];
  live.docs = new Map();
  live.ready = new Set();
  live.livePointer = undefined;
  live.legacyPointer = undefined;
  live.error = null;
  notifyLiveWaiters();
}

export function startLiveSync(user) {
  if (user?.uid && live.uid === user.uid) return;

  stopLiveSync();

  if (!user?.uid) return;

  live.uid = user.uid;

  const userRef = doc(db, "users", user.uid);
  const rootRef = liveRootRef(userRef);

  const onError = error => {
    console.warn("クラウドの受信を停止しました:", error);
    live.error = error;
    notifyLiveWaiters();
  };

  for (const name of LIVE_SUBCOLLECTIONS) {
    live.unsubscribers.push(onSnapshot(
      collection(rootRef, name),
      snapshot => {
        let remoteChange = false;

        for (const change of snapshot.docChanges()) {
          const path = change.doc.ref.path;

          if (change.type === "removed") {
            live.docs.delete(path);
          } else {
            live.docs.set(path, change.doc.data());
          }

          if (!change.doc.metadata.hasPendingWrites) remoteChange = true;
        }

        const firstSnapshot = !live.ready.has(name);
        live.ready.add(name);
        notifyLiveWaiters();

        if (!firstSnapshot && remoteChange && liveIsReady()) {
          dispatchCloudChanged();
        }
      },
      onError
    ));
  }

  live.unsubscribers.push(onSnapshot(
    livePointerRef(userRef),
    snapshot => {
      live.livePointer = snapshot.exists() ? snapshot.data() : null;
      notifyLiveWaiters();
    },
    onError
  ));

  live.unsubscribers.push(onSnapshot(
    legacyPointerRef(userRef),
    snapshot => {
      const previous = live.legacyPointer;
      live.legacyPointer = snapshot.exists() ? snapshot.data() : null;
      notifyLiveWaiters();

      // 旧バージョンのアプリを使っている端末が同期した場合も取り込む。
      if (
        previous !== undefined &&
        previous?.uploadId !== live.legacyPointer?.uploadId
      ) {
        dispatchCloudChanged();
      }
    },
    onError
  ));
}

async function waitLiveReady() {
  const user = auth.currentUser;

  if (!user) throw new Error("ログインが必要です。");

  startLiveSync(user);

  const deadline = Date.now() + LIVE_READY_TIMEOUT_MS;

  while (!liveIsReady()) {
    if (live.error) {
      const code = live.error.code || "";
      throw new Error(
        code === "permission-denied"
          ? "クラウドの新しい保存場所を読む権限がありません。Firestoreのセキュリティルール（firestore.rules）を更新してください。"
          : `クラウドに接続できませんでした: ${live.error.message || live.error}`
      );
    }

    const remaining = deadline - Date.now();

    if (remaining <= 0) {
      throw new Error("クラウドの読み込みに時間がかかっています。通信環境を確認してください。");
    }

    await new Promise(resolve => {
      live.waiters.push(resolve);
      setTimeout(resolve, Math.min(remaining, 1000));
    });
  }
}

function listLive(rootRef, name) {
  const prefix = `${collection(rootRef, name).path}/`;
  const items = [];

  for (const [path, value] of live.docs) {
    if (path.startsWith(prefix) && !path.slice(prefix.length).includes("/")) {
      items.push({ id: path.slice(prefix.length), value });
    }
  }

  return items;
}

function readLiveData(userRef) {
  const rootRef = liveRootRef(userRef);
  const profile = live.docs.get(doc(rootRef, "profile", "main").path);

  if (!profile) {
    throw new Error("クラウドのプロフィールデータがまだ届いていません。");
  }

  return assembleCloudData(
    profile,
    LIVE_SCHEMA_VERSION,
    async name => listLive(rootRef, name)
  );
}

let lastWriteCount = 0;

// 直前の同期でクラウドに書き込んだ件数（テストと動作確認用）。
export function getLastWriteCount() {
  return lastWriteCount;
}

// 受信中のクラウドの内容と比べて、変わった記録だけを書き込む。
async function writeLiveDiff(userRef, data) {
  const rootRef = liveRootRef(userRef);
  const entries = buildEntries(rootRef, data);
  const wanted = new Set(entries.map(entry => entry.ref.path));
  const operations = [];

  for (const entry of entries) {
    const current = live.docs.get(entry.ref.path);

    if (
      current === undefined ||
      stableStringify(current) !== stableStringify(entry.value)
    ) {
      operations.push({ type: "set", ref: entry.ref, value: entry.value });
    }
  }

  const deletes = [];

  for (const name of LIVE_SUBCOLLECTIONS) {
    for (const item of listLive(rootRef, name)) {
      const ref = doc(collection(rootRef, name), item.id);
      if (!wanted.has(ref.path)) deletes.push({ type: "delete", ref });
    }
  }

  // profileを最後にするため、削除は先に行う。
  const profileIndex = operations.findIndex(
    operation => operation.ref.path === doc(rootRef, "profile", "main").path
  );
  const profile =
    profileIndex >= 0 ? operations.splice(profileIndex, 1) : [];

  const all = [...deletes, ...operations, ...profile];

  if (all.length) await commitOperations(all);

  lastWriteCount = all.length;
  return all.length;
}

// 受信の控えに目印がまだ届いていないことがあるため、なければサーバーに直接確かめる。
async function confirmPointers(userRef) {
  if (!live.livePointer) {
    const snapshot = await getDoc(livePointerRef(userRef));
    if (snapshot.exists()) live.livePointer = snapshot.data();
  }

  if (!live.legacyPointer) {
    const snapshot = await getDoc(legacyPointerRef(userRef));
    if (snapshot.exists()) live.legacyPointer = snapshot.data();
  }
}

// 旧形式から新形式へ1回だけ移す。旧形式のデータは消さない。
async function ensureLive(userRef) {
  await waitLiveReady();
  await confirmPointers(userRef);

  if (live.livePointer?.status === "ready") return "live";

  if (live.livePointer) {
    throw new Error("別の端末が初回アップロード中です。少し待ってから同期してください。");
  }

  const legacy = live.legacyPointer;

  if (!legacy?.uploadId || legacy.status !== "ready") return "empty";

  const legacyData = await downloadLegacySnapshot(
    legacy.uploadId,
    legacy.schemaVersion ?? 1
  );

  await writeLiveDiff(userRef, legacyData);

  const pointerRef = livePointerRef(userRef);

  await runTransaction(db, async transaction => {
    const current = await transaction.get(pointerRef);

    if (current.exists()) return;

    transaction.set(pointerRef, {
      schemaVersion: LIVE_SCHEMA_VERSION,
      status: "ready",
      migratedFromUploadId: legacy.uploadId,
      legacyImportedUploadId: legacy.uploadId,
      migratedAt: new Date().toISOString()
    });
  });

  await confirmPointers(userRef);

  return "migrated";
}

// 旧バージョンの端末が旧形式に書いた分があれば、統合対象に加える。
async function withLegacyUpdates(cloudData) {
  const legacy = live.legacyPointer;
  const imported = live.livePointer?.legacyImportedUploadId;

  if (
    !legacy?.uploadId ||
    legacy.status !== "ready" ||
    legacy.uploadId === imported
  ) {
    return { data: cloudData, importedUploadId: null };
  }

  const legacyData = await downloadLegacySnapshot(
    legacy.uploadId,
    legacy.schemaVersion ?? 1
  );

  return {
    data: mergeSyncData(cloudData, legacyData),
    importedUploadId: legacy.uploadId
  };
}

// --- 画面（index.html）から呼ばれる関数 ---------------------------------------
// 関数名と戻り値の形は、以前のバージョンと同じにしている。

export async function checkCloudData() {
  const userRef = getUserRef();

  await waitLiveReady();
  await confirmPointers(userRef);

  if (live.livePointer || live.legacyPointer?.uploadId) {
    return {
      hasData: true,
      activeUploadId: live.livePointer
        ? "live"
        : live.legacyPointer.uploadId,
      legacyData: false
    };
  }

  // さらに古い形式（ユーザー直下に保存していた頃）のデータがないか確認する。
  const legacyProfile = await getDoc(doc(userRef, "profile", "main"));
  const legacyCollections = await Promise.all(
    COLLECTIONS.map(name => getDocs(collection(userRef, name)))
  );
  const legacyCount = legacyCollections.reduce(
    (total, snapshot) => total + snapshot.size,
    0
  );
  const legacyData = legacyProfile.exists() || legacyCount > 0;

  return {
    hasData: legacyData,
    activeUploadId: null,
    legacyData
  };
}

export async function uploadInitialData(data) {
  const safeData = safeDeviceData(data);
  const userRef = getUserRef();
  const status = await checkCloudData();

  if (status.hasData) {
    throw new Error("クラウドに既存データがあります。上書きしません。");
  }

  const pointerRef = livePointerRef(userRef);

  // 先に「この端末が初回アップロードする」という目印を取る。
  // ほかの端末が先に取っていたら、何も書かずに止める。
  const claimed = await runTransaction(db, async transaction => {
    const current = await transaction.get(pointerRef);
    const legacy = await transaction.get(legacyPointerRef(userRef));

    if (current.exists() || legacy.exists()) return false;

    transaction.set(pointerRef, {
      schemaVersion: LIVE_SCHEMA_VERSION,
      status: "uploading",
      createdAt: new Date().toISOString()
    });

    return true;
  });

  if (!claimed) {
    throw new Error("クラウドに既存データがあります。上書きしません。");
  }

  try {
    await writeLiveDiff(userRef, safeData);
  } catch (error) {
    // 途中で失敗したら目印を外し、もう一度アップロードできるようにする。
    await deleteDoc(pointerRef).catch(() => {});
    throw error;
  }

  const ready = {
    schemaVersion: LIVE_SCHEMA_VERSION,
    status: "ready",
    createdAt: new Date().toISOString()
  };

  await setDoc(pointerRef, ready);
  live.livePointer = ready;

  return true;
}

export async function downloadCloudData() {
  const userRef = getUserRef();
  const state = await ensureLive(userRef);

  if (state === "empty") {
    throw new Error("同期可能なクラウドデータがありません。");
  }

  return readLiveData(userRef);
}

// クラウドの内容を取得して端末データと統合する。クラウドへは書き込まない。
export async function pullCloudData(localData) {
  const safeLocalData = safeDeviceData(localData);
  const cloud = await downloadCloudData();
  const { data } = await withLegacyUpdates(cloud);

  return mergeSyncData(safeLocalData, data);
}

// 端末とクラウドを統合し、変わった記録だけをクラウドに書き込む。
export async function syncCloudData(localData) {
  const safeLocalData = safeDeviceData(localData);
  const userRef = getUserRef();
  const cloud = await downloadCloudData();
  const { data, importedUploadId } = await withLegacyUpdates(cloud);
  const merged = mergeSyncData(safeLocalData, data);

  await writeLiveDiff(userRef, merged);

  if (importedUploadId) {
    await setDoc(
      livePointerRef(userRef),
      {
        legacyImportedUploadId: importedUploadId,
        legacyImportedAt: new Date().toISOString()
      },
      { merge: true }
    );
  }

  return merged;
}
