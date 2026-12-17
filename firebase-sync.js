// 【旧形式専用・読み込みのみ】
// 旧方式（schemaVersion 1〜3 / snapshots）のクラウドデータを読むためだけに残している。
// 今の保存は cloud-store.js / cloud-session.js が行う。新しい機能をここに足さないこと。
import {
  validateProfileOptionItems
} from "./profile-option-ids.js";

import {
  collection,
  doc,
  getDoc,
  getDocs,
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

function createUploadId() {
  if (crypto.randomUUID) {
    return crypto.randomUUID();
  }

  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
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
    ...(settings.genderItems !== undefined
      ? {
          genderItems: validateProfileOptionItems(
            settings.genderItems, "gender"
          )
        }
      : {}),
    ...(settings.roleItems !== undefined
      ? {
          roleItems: validateProfileOptionItems(
            settings.roleItems, "role"
          )
        }
      : {}),
    profileOptions:
      Array.isArray(settings.genderItems) &&
      Array.isArray(settings.roleItems)
        ? {
            genders: settings.genderItems
              .filter(item => !item.archived)
              .map(item => item.name),
            roles: settings.roleItems
              .filter(item => !item.archived)
              .map(item => item.name)
          }
        : mergeProfileOptions(settings.profileOptions),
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
    ...(validated.genderItems !== undefined
      ? { genderItems: validated.genderItems }
      : {}),
    ...(validated.roleItems !== undefined
      ? { roleItems: validated.roleItems }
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

async function readSnapshotHistory(snapshotRef, profile, version) {
  if (version === 1) {
    return restoreLegacyHistory(profile.sync);
  }

  if (![2, 3, 4].includes(version)) {
    throw new Error("未対応の保存形式です。");
  }

  const records = {};

  for (const name of ["tombstones", "conflicts"]) {
    const snapshot = await getDocs(
      collection(snapshotRef, name)
    );

    records[name] = snapshot.docs.map(item => ({
      id: item.id,
      value: item.data()
    }));
  }

  return restoreHistory(profile.historyCounts, records);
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

async function readSnapshotRoulette(snapshotRef, profile, version) {
  if (![3, 4].includes(version)) {
    return {};
  }

  const snapshot = await getDocs(
    collection(snapshotRef, "rouletteHistory")
  );

  return restoreRoulette(
    profile,
    snapshot.docs.map(item => ({
      id: item.id,
      value: item.data()
    }))
  );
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

export async function checkCloudData() {
  const userRef = getUserRef();

  const syncSnapshot = await getDoc(doc(userRef, "sync", "main"));

  const legacyProfile = await getDoc(
    doc(userRef, "profile", "main")
  );

  const legacyCollections = await Promise.all(
    COLLECTIONS.map(name =>
      getDocs(collection(userRef, name))
    )
  );

  const legacyCount = legacyCollections.reduce(
    (total, snapshot) => total + snapshot.size,
    0
  );

  return {
    hasData:
      syncSnapshot.exists() ||
      legacyProfile.exists() ||
      legacyCount > 0,

    activeUploadId: syncSnapshot.exists()
      ? syncSnapshot.data().uploadId || null
      : null,

    legacyData:
      legacyProfile.exists() || legacyCount > 0
  };
}

export async function uploadInitialData(data) {
  if (
    !data ||
    typeof data !== "object" ||
    Array.isArray(data)
  ) {
    throw new Error("アップロードする端末データの形式が正しくありません。");
  }

  const validatedCollections = {};

  for (const name of COLLECTIONS) {
    validatedCollections[name] = validateRecords(data[name], name);
  }

  const validatedSettings = safeSettingsForSync(data.settings);
  const validatedSync = safeSyncState(data.sync);

  const userRef = getUserRef();

  const status = await checkCloudData();

  if (status.hasData) {
    throw new Error(
      "クラウドに既存データがあります。上書きしません。"
    );
  }

  const uploadId = createUploadId();

  const snapshotRef = doc(
    userRef,
    "snapshots",
    uploadId
  );

  const history = buildHistoryEntries(snapshotRef, validatedSync);
  const roulette = buildRouletteEntries(
    snapshotRef, validatedSettings, validatedCollections.members
  );
  const entries = [...history.entries, ...roulette.entries];

  entries.push({
    ref: doc(snapshotRef, "profile", "main"),
    value: {
      settings: roulette.settings,
        rouletteHistoryCount: roulette.rouletteHistoryCount,
        pendingCall: roulette.pendingCall,
      historyCounts: history.historyCounts,
      updatedAt: new Date().toISOString()
    }
  });

  for (const name of COLLECTIONS) {
    const items = validatedCollections[name];

    for (const item of items) {
      if (!item.id) {
        throw new Error(
          `${name} にIDのないデータがあります。`
        );
      }

      entries.push({
        ref: doc(
          collection(snapshotRef, name),
          String(item.id)
        ),
        value: item
      });
    }
  }

  validateEntries(entries);

  const stagingRef = doc(
    userRef,
    "syncStaging",
    uploadId
  );

  await setDoc(stagingRef, {
    status: "uploading",
    total: entries.length,
    createdAt: new Date().toISOString()
  });

  try {
    let i = 0;
    for (const chunk of splitEntries(entries)) {
      const batch = writeBatch(db);

      for (const entry of chunk) {
        batch.set(entry.ref, entry.value);
      }

      await batch.commit();

      i += chunk.length;

      await setDoc(stagingRef, {
        status: "uploading",
        total: entries.length,
        completed: i,
        createdAt: new Date().toISOString()
      });
    }

    await setDoc(stagingRef, {
      status: "completed",
      total: entries.length,
      completed: entries.length,
      completedAt: new Date().toISOString()
    });

    const pointerRef = doc(userRef, "sync", "main");

    const published = await runTransaction(db, async transaction => {
      const current = await transaction.get(pointerRef);

      if (current.exists()) {
        return false;
      }

      transaction.set(pointerRef, {
        schemaVersion: 3,
        status: "ready",
        uploadId,
        updatedAt: new Date().toISOString()
      });

      return true;
    });

    if (!published) {
      throw new Error(
        "別の端末が先に初回アップロードを完了しました。クラウドのデータは上書きしていません。"
      );
    }

    return true;

  } catch (error) {
    await setDoc(stagingRef, {
      status: "failed",
      total: entries.length,
      error: String(error.message || error),
      failedAt: new Date().toISOString()
    }).catch(() => {});

    throw error;
  }
}

export async function downloadCloudData() {
  const userRef = getUserRef();

  const syncSnapshot = await getDoc(
    doc(userRef, "sync", "main")
  );

  if (
    !syncSnapshot.exists() ||
    syncSnapshot.data().status !== "ready" ||
    !syncSnapshot.data().uploadId
  ) {
    throw new Error(
      "同期可能なクラウドデータがありません。"
    );
  }

  const uploadId = syncSnapshot.data().uploadId;

  const snapshotRef = doc(
    userRef,
    "snapshots",
    uploadId
  );

  const profileSnapshot = await getDoc(
    doc(snapshotRef, "profile", "main")
  );

  if (!profileSnapshot.exists()) {
    throw new Error(
      "プロフィールデータがありません。"
    );
  }

  const profile = profileSnapshot.data();

  const version = syncSnapshot.data().schemaVersion ?? 1;

  const history = await readSnapshotHistory(
    snapshotRef,
    profile,
    version
  );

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

  await Promise.all(COLLECTIONS.map(async name => {
    const snapshot = await getDocs(
      collection(snapshotRef, name)
    );

    result[name] = snapshot.docs.map(item => {
      const data = item.data();

      if (
        data.id !== undefined &&
        data.id !== item.id
      ) {
        throw new Error(
          `${name} にドキュメントIDと記録IDが一致しないデータがあります。`
        );
      }

      return {
        ...data,
        id: item.id
      };
    });

    validateRecords(result[name], name);
  }));

  result.settings = {
    ...safeSettingsForSync(profile.settings),
    ...await readSnapshotRoulette(snapshotRef, profile, version)
  };
  result.sync = history;

  return result;
}


// クラウドの内容を取得して端末データと統合する。
// 受信専用のため、クラウドへの書き込みは行わない。
export async function pullCloudData(localData) {
  if (
    !localData ||
    typeof localData !== "object" ||
    Array.isArray(localData)
  ) {
    throw new Error("端末データの形式が正しくありません。");
  }

  const localCollections = {};

  for (const name of COLLECTIONS) {
    localCollections[name] = validateRecords(localData[name], name);
  }

  const safeLocalData = {
    ...localCollections,
    settings: safeSettingsForSync(localData.settings),
    sync: safeSyncState(localData.sync)
  };

  const userRef = getUserRef();
  const pointerRef = doc(userRef, "sync", "main");

  for (let attempt = 1; attempt <= 3; attempt++) {
    const pointerSnapshot = await getDoc(pointerRef);

    if (
      !pointerSnapshot.exists() ||
      pointerSnapshot.data().status !== "ready" ||
      !pointerSnapshot.data().uploadId
    ) {
      throw new Error("同期可能なクラウドデータがありません。");
    }

    const baseUploadId = pointerSnapshot.data().uploadId;
    const cloudData = await downloadCloudData();
    const verifiedPointer = await getDoc(pointerRef);

    if (
      !verifiedPointer.exists() ||
      verifiedPointer.data().status !== "ready" ||
      verifiedPointer.data().uploadId !== baseUploadId
    ) {
      continue;
    }

    return mergeSyncData(safeLocalData, cloudData);
  }

  throw new Error(
    "クラウドが更新され続けているため、受信を保留しました。"
  );
}


// 端末とクラウドを統合し、新しいスナップショットとして公開する。
// この関数は明示的に呼び出された場合のみクラウド通信を行う。
export async function syncCloudData(localData) {
  if (
    !localData ||
    typeof localData !== "object" ||
    Array.isArray(localData)
  ) {
    throw new Error("端末データの形式が正しくありません。");
  }

  const localCollections = {};

  for (const name of COLLECTIONS) {
    localCollections[name] = validateRecords(localData[name], name);
  }

  const localSettings = safeSettingsForSync(localData.settings);
  const localSync = safeSyncState(localData.sync);

  const safeLocalData = {
    ...localCollections,
    settings: localSettings,
    sync: localSync
  };

  const userRef = getUserRef();
  const pointerRef = doc(userRef, "sync", "main");

  for (let attempt = 1; attempt <= 3; attempt++) {
    const pointerSnapshot = await getDoc(pointerRef);

    if (
      !pointerSnapshot.exists() ||
      pointerSnapshot.data().status !== "ready" ||
      !pointerSnapshot.data().uploadId
    ) {
      throw new Error(
        "同期できるクラウドデータがありません。先に初回アップロードが必要です。"
      );
    }

    const baseUploadId = pointerSnapshot.data().uploadId;
    const cloudData = await downloadCloudData();

    // ダウンロード中にクラウドの参照先が変わっていないか確認する。
    const verifiedPointer = await getDoc(pointerRef);

    if (
      !verifiedPointer.exists() ||
      verifiedPointer.data().status !== "ready" ||
      verifiedPointer.data().uploadId !== baseUploadId
    ) {
      continue;
    }

    const mergedData = mergeSyncData(safeLocalData, cloudData);
    const validatedSettings = safeSettingsForSync(mergedData.settings);
    const validatedSync = safeSyncState(mergedData.sync);

    const uploadId = createUploadId();
    const snapshotRef = doc(userRef, "snapshots", uploadId);
    const stagingRef = doc(userRef, "syncStaging", uploadId);
    const history = buildHistoryEntries(snapshotRef, validatedSync);
    const roulette = buildRouletteEntries(
      snapshotRef, validatedSettings, mergedData.members
    );
    const entries = [...history.entries, ...roulette.entries, {
      ref: doc(snapshotRef, "profile", "main"),
      value: {
        settings: roulette.settings,
        rouletteHistoryCount: roulette.rouletteHistoryCount,
        pendingCall: roulette.pendingCall,
        historyCounts: history.historyCounts,
        updatedAt: new Date().toISOString()
      }
    }];

    for (const name of COLLECTIONS) {
      for (const item of validateRecords(mergedData[name], name)) {
        entries.push({
          ref: doc(collection(snapshotRef, name), String(item.id)),
          value: item
        });
      }
    }

    validateEntries(entries);

    await setDoc(stagingRef, {
      status: "uploading",
      total: entries.length,
      createdAt: new Date().toISOString()
    });

    try {
      let i = 0;
      for (const chunk of splitEntries(entries)) {
        const batch = writeBatch(db);

        for (const entry of chunk) {
          batch.set(entry.ref, entry.value);
        }

        await batch.commit();

        i += chunk.length;

        await setDoc(stagingRef, {
          status: "uploading",
          total: entries.length,
          completed: i,
          createdAt: new Date().toISOString()
        });
      }

      await setDoc(stagingRef, {
        status: "completed",
        total: entries.length,
        completed: entries.length,
        completedAt: new Date().toISOString()
      });

      const published = await runTransaction(db, async transaction => {
        const current = await transaction.get(pointerRef);

        if (
          !current.exists() ||
          current.data().status !== "ready" ||
          current.data().uploadId !== baseUploadId
        ) {
          return false;
        }

        transaction.set(pointerRef, {
          schemaVersion: 3,
          status: "ready",
          uploadId,
          updatedAt: new Date().toISOString()
        });

        return true;
      });

      if (published) {
        return mergedData;
      }

      await setDoc(stagingRef, {
        status: "conflict",
        total: entries.length,
        completedAt: new Date().toISOString(),
        reason: "クラウドが別の端末によって更新されました。"
      });
    } catch (error) {
      await setDoc(stagingRef, {
        status: "failed",
        total: entries.length,
        error: String(error.message || error),
        failedAt: new Date().toISOString()
      }).catch(() => {});

      throw error;
    }
  }

  throw new Error(
    "別の端末でクラウドが更新され続けています。少し待ってから再度同期してください。"
  );
}
