const COLLECTIONS = [
  "members",
  "switches",
  "notes",
  "messages",
  "meds",
  "doses"
];

const TASK_GROUPS = ["must", "please", "care"];

function stableStringify(value) {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`;
  }

  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map(
      key => `${JSON.stringify(key)}:${stableStringify(value[key])}`
    ).join(",")}}`;
  }

  return JSON.stringify(value);
}

function recordContent(record) {
  const { syncMeta, ...content } = record;
  return content;
}

function compareRecordContent(left, right) {
  return stableStringify(recordContent(left)) ===
    stableStringify(recordContent(right));
}

function newerSyncMeta(left, right) {
  const a = left?.syncMeta || {};
  const b = right?.syncMeta || {};

  const timeA = Date.parse(a.updatedAt || "") || 0;
  const timeB = Date.parse(b.updatedAt || "") || 0;

  return timeB > timeA ? right : left;
}

function validRecords(records, label) {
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

function validateDeviceData(device, label) {
  if (
    !device ||
    typeof device !== "object" ||
    Array.isArray(device)
  ) {
    throw new Error(`${label} の端末データが正しくありません。`);
  }

  for (const name of COLLECTIONS) {
    validRecords(device[name], `${label}.${name}`);
  }

  if (
    !device.settings ||
    typeof device.settings !== "object" ||
    Array.isArray(device.settings) ||
    typeof device.settings.systemName !== "string" ||
    !device.settings.sharedTasks ||
    typeof device.settings.sharedTasks !== "object" ||
    Array.isArray(device.settings.sharedTasks)
  ) {
    throw new Error(`${label} の設定情報が正しくありません。`);
  }

  for (const group of TASK_GROUPS) {
    validRecords(
      device.settings.sharedTasks[group],
      `${label}.sharedTasks.${group}`
    );
  }

  if (
    !device.sync ||
    typeof device.sync !== "object" ||
    Array.isArray(device.sync) ||
    !Array.isArray(device.sync.tombstones) ||
    !Array.isArray(device.sync.conflicts)
  ) {
    throw new Error(`${label} の同期情報が正しくありません。`);
  }

  return { ...device, sync: validSyncState(device.sync) };
}

function validSyncState(sync = {}) {
  if (!sync || typeof sync !== "object" || Array.isArray(sync)) {
    throw new Error("同期情報の形式が正しくありません。");
  }

  const tombstones = sync.tombstones ?? [];
  const conflicts = sync.conflicts ?? [];

  if (!Array.isArray(tombstones) || !Array.isArray(conflicts)) {
    throw new Error("削除記録または競合記録の形式が正しくありません。");
  }

  return { tombstones, conflicts };
}

function mergeTombstones(...groups) {
  const result = new Map();

  for (const item of groups.flat()) {
    if (
      !item ||
      ![
        ...COLLECTIONS,
        "sharedTasks.must",
        "sharedTasks.please",
        "sharedTasks.care",
    "abilityItems"
      ].includes(item.collection) ||
      typeof item.id !== "string" ||
      !item.id ||
      typeof item.deletedAt !== "string" ||
      !Number.isFinite(Date.parse(item.deletedAt))
    ) {
      throw new Error("形式が正しくない削除記録があります。");
    }

    const key = `${item.collection}\u0000${item.id}`;
    const old = result.get(key);

    if (!old || item.deletedAt > old.deletedAt) {
      result.set(key, { ...item });
    }
  }

  return [...result.values()];
}

function mergeConflicts(...groups) {
  const result = new Map();

  const allowedCollections = [
    ...COLLECTIONS,
    "sharedTasks.must",
    "sharedTasks.please",
    "sharedTasks.care",
    "abilityItems"
  ];

  for (const item of groups.flat()) {
    if (
      !item ||
      typeof item !== "object" ||
      Array.isArray(item) ||
      typeof item.id !== "string" ||
      !item.id.trim() ||
      !allowedCollections.includes(item.collection) ||
      typeof item.recordId !== "string" ||
      !item.recordId.trim() ||
      !Array.isArray(item.versions) ||
      item.versions.length !== 2 ||
      typeof item.status !== "string" ||
      !["unresolved", "resolved"].includes(item.status) ||
      typeof item.detectedAt !== "string" ||
      !Number.isFinite(Date.parse(item.detectedAt))
    ) {
      throw new Error("形式が正しくない競合記録があります。");
    }

    const [left, right] = item.versions;

    for (const version of item.versions) {
      if (
        !version ||
        typeof version !== "object" ||
        Array.isArray(version) ||
        typeof version.id !== "string" ||
        version.id !== item.recordId
      ) {
        throw new Error("競合記録のバージョンが正しくありません。");
      }
    }

    if (compareRecordContent(left, right)) {
      throw new Error("内容が同じ記録を競合として扱うことはできません。");
    }

    let resolution = null;

    if (item.resolution !== undefined && item.resolution !== null) {
      const record = item.resolution.record;

      if (
        !record ||
        typeof record !== "object" ||
        Array.isArray(record) ||
        record.id !== item.recordId ||
        !item.resolution.selectedAt ||
        !Number.isFinite(Date.parse(item.resolution.selectedAt)) ||
        !item.versions.some(version =>
          compareRecordContent(version, record)
        )
      ) {
        throw new Error("競合の解決情報が正しくありません。");
      }

      resolution = {
        ...item.resolution,
        record: { ...record }
      };
    }

    const versions = item.versions
      .map(version => ({ ...version }))
      .sort((a, b) =>
        stableStringify(a).localeCompare(stableStringify(b))
      );

    const previous = result.get(item.id);

    if (previous) {
      if (
        previous.collection !== item.collection ||
        previous.recordId !== item.recordId ||
        stableStringify(previous.versions) !== stableStringify(versions)
      ) {
        throw new Error("同じIDに異なる競合記録があります。");
      }

      if (
        previous.resolution &&
        resolution &&
        !compareRecordContent(
          previous.resolution.record,
          resolution.record
        )
      ) {
        throw new Error("同じ競合に異なる解決結果があります。");
      }

      result.set(item.id, {
        ...previous,
        status:
          previous.status === "resolved" || item.status === "resolved"
            ? "resolved"
            : "unresolved",
        resolution: previous.resolution || resolution,
        detectedAt:
          Date.parse(previous.detectedAt) <= Date.parse(item.detectedAt)
            ? previous.detectedAt
            : item.detectedAt
      });
      continue;
    }

    result.set(item.id, {
      ...item,
      versions,
      ...(resolution ? { resolution } : {})
    });
  }

  return [...result.values()];
}

export function validateSyncData(sync) {
  if (
    !sync ||
    typeof sync !== "object" ||
    Array.isArray(sync) ||
    !Array.isArray(sync.tombstones) ||
    !Array.isArray(sync.conflicts)
  ) {
    throw new Error("同期情報の形式が正しくありません。");
  }

  const state = validSyncState(sync);

  return {
    tombstones: mergeTombstones(state.tombstones),
    conflicts: mergeConflicts(state.conflicts)
  };
}

function hashConflict(value) {
  let hash1 = 2166136261;
  let hash2 = 5381;

  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    hash1 = Math.imul(hash1 ^ code, 16777619);
    hash2 = Math.imul(hash2, 33) ^ code;
  }

  return `${(hash1 >>> 0).toString(36)}${(hash2 >>> 0).toString(36)}`;
}

function mergeCollection(name, left, right, tombstones, conflicts) {
  const deleted = new Set(
    tombstones
      .filter(item => item.collection === name)
      .map(item => item.id)
  );

  const resolvedRecords = new Map();

  for (const item of conflicts) {
    if (
      item.collection !== name ||
      item.status !== "resolved" ||
      !item.resolution?.record ||
      item.resolution.record.id !== item.recordId
    ) {
      continue;
    }

    const candidate = item.resolution;
    const previous = resolvedRecords.get(item.recordId);

    if (!previous) {
      resolvedRecords.set(item.recordId, candidate);
      continue;
    }

    const candidateRevision =
      Number(candidate.record.syncMeta?.revision || 0);
    const previousRevision =
      Number(previous.record.syncMeta?.revision || 0);

    const candidateTime = Date.parse(candidate.selectedAt) || 0;
    const previousTime = Date.parse(previous.selectedAt) || 0;

    if (
      candidateRevision > previousRevision ||
      (
        candidateRevision === previousRevision &&
        candidateTime > previousTime
      )
    ) {
      resolvedRecords.set(item.recordId, candidate);
    }
  }

  const leftRecords = validRecords(left, `${name}（端末A）`);
  const rightRecords = validRecords(right, `${name}（端末B）`);

  const records = new Map();

  for (const record of [...leftRecords, ...rightRecords]) {
    if (deleted.has(record.id)) {
      continue;
    }

    const resolution = resolvedRecords.get(record.id);

    if (resolution) {
      const resolvedAt = Math.max(
        Date.parse(resolution.selectedAt || "") || 0,
        Date.parse(resolution.record.syncMeta?.updatedAt || "") || 0
      );

      const updatedAt =
        Date.parse(record.syncMeta?.updatedAt || "") || 0;

      const revision =
        Number(record.syncMeta?.revision || 0);

      const resolvedRevision =
        Number(resolution.record.syncMeta?.revision || 0);

      const knownVersion = conflicts.some(item =>
        item.collection === name &&
        item.recordId === record.id &&
        item.status === "resolved" &&
        (
          item.versions.some(version =>
            stableStringify(version) === stableStringify(record)
          ) ||
          stableStringify(item.resolution?.record) ===
            stableStringify(record)
        )
      );

      if (
        updatedAt <= resolvedAt &&
        revision <= resolvedRevision &&
        knownVersion
      ) {
        continue;
      }
    }

    const existing = records.get(record.id);

    if (!existing) {
      records.set(record.id, { ...record });
      continue;
    }

    if (compareRecordContent(existing, record)) {
      records.set(
        record.id,
        { ...newerSyncMeta(existing, record) }
      );
      continue;
    }

    if (
      name === "abilityItems" &&
      existing.archived !== record.archived &&
      (existing.archived === true || record.archived === true)
    ) {
      records.set(record.id, {
        ...(record.archived === true ? record : existing)
      });
    }

    const versionsKey = [
      stableStringify(existing),
      stableStringify(record)
    ].sort().join("\\u0000");
    const conflictId = `${name}:${record.id}:${hashConflict(versionsKey)}`;

    conflicts.push({
      id: conflictId,
      collection: name,
      recordId: record.id,
      versions: [
        { ...existing },
        { ...record }
      ],
      status: "unresolved",
      detectedAt: new Date().toISOString()
    });
  }

  for (const [id, resolution] of resolvedRecords) {
    if (!deleted.has(id) && !records.has(id)) {
      records.set(id, { ...resolution.record });
    }
  }

  return [...records.values()];
}

function mergeTaskGroups(leftSettings, rightSettings, tombstones, conflicts) {
  const result = {};
  const settingsA = leftSettings || {};
  const settingsB = rightSettings || {};

  for (const group of TASK_GROUPS) {
    result[group] = mergeCollection(
      `sharedTasks.${group}`,
      settingsA.sharedTasks?.[group] || [],
      settingsB.sharedTasks?.[group] || [],
      tombstones,
      conflicts
    );
  }

  return result;
}

export function mergeProfileOptions(...groups) {
  const defaults = {
    genders: ["女性", "男性", "無性", "中性", "未登録"],
    roles: []
  };

  const result = {};

  for (const key of ["genders", "roles"]) {
    const values = [];

    for (const group of groups) {
      if (group === undefined) continue;

      if (!group || typeof group !== "object" ||
          Array.isArray(group)) {
        throw new Error("プロフィール選択肢の形式が正しくありません。");
      }

      const list = group[key] ?? defaults[key];

      if (!Array.isArray(list) ||
          list.some(v => typeof v !== "string" || !v.trim())) {
        throw new Error("プロフィール選択肢に不正な値があります。");
      }

      values.push(...list);
    }

    result[key] = [...new Set([
      ...defaults[key],
      ...values
    ])];
  }

  return result;
}

export function mergeSyncData(deviceA, deviceB) {
  const syncA = validateDeviceData(deviceA, "端末A");
  const syncB = validateDeviceData(deviceB, "端末B");

  const tombstones = mergeTombstones(
    syncA.sync.tombstones,
    syncB.sync.tombstones
  );

  const conflicts = mergeConflicts(
    syncA.sync.conflicts,
    syncB.sync.conflicts
  );

  const result = {
    sync: {
      tombstones,
      conflicts
    },
    settings: {
      systemName:
        deviceB.settings?.systemName ||
        deviceA.settings?.systemName ||
        "雫月家",
      sharedTasks: {}
    }
  };

  for (const name of COLLECTIONS) {
    result[name] = mergeCollection(
      name,
      deviceA[name] ?? [],
      deviceB[name] ?? [],
      tombstones,
      conflicts
    );
  }

  result.settings.sharedTasks = mergeTaskGroups(
    deviceA.settings,
    deviceB.settings,
    tombstones,
    conflicts
  );

  result.settings.profileOptions = mergeProfileOptions(
    deviceA.settings.profileOptions,
    deviceB.settings.profileOptions
  );

  result.settings.abilityItems = mergeCollection(
    "abilityItems",
    deviceA.settings.abilityItems ?? [],
    deviceB.settings.abilityItems ?? [],
    tombstones,
    conflicts
  );

  result.sync.conflicts = mergeConflicts(conflicts);

  return result;
}

export function applyMergedSyncData(localData, mergedData) {
  if (
    !localData ||
    typeof localData !== "object" ||
    Array.isArray(localData) ||
    !mergedData ||
    typeof mergedData !== "object" ||
    Array.isArray(mergedData)
  ) {
    throw new Error("端末データと統合データの形式が正しくありません。");
  }

  if (
    !mergedData.sync ||
    typeof mergedData.sync !== "object" ||
    Array.isArray(mergedData.sync) ||
    !Array.isArray(mergedData.sync.tombstones) ||
    !Array.isArray(mergedData.sync.conflicts)
  ) {
    throw new Error("統合データの同期情報が正しくありません。");
  }

  if (
    !mergedData.settings ||
    typeof mergedData.settings !== "object" ||
    Array.isArray(mergedData.settings) ||
    typeof mergedData.settings.systemName !== "string" ||
    !mergedData.settings.sharedTasks ||
    typeof mergedData.settings.sharedTasks !== "object" ||
    Array.isArray(mergedData.settings.sharedTasks)
  ) {
    throw new Error("統合データの設定情報が正しくありません。");
  }

  for (const name of COLLECTIONS) {
    validRecords(mergedData[name], name);
  }

  for (const group of TASK_GROUPS) {
    validRecords(
      mergedData.settings.sharedTasks[group],
      `sharedTasks.${group}`
    );
  }

  const syncState = validSyncState(mergedData.sync);
  mergeTombstones(syncState.tombstones);
  mergeConflicts(syncState.conflicts);

  const localSettings = localData.settings || {};

  return {
    ...localData,
    ...Object.fromEntries(
      COLLECTIONS.map(name => [name, mergedData[name]])
    ),
    sync: {
      tombstones: mergedData.sync.tombstones,
      conflicts: mergedData.sync.conflicts
    },
    settings: {
      ...localSettings,
      systemName: mergedData.settings.systemName,
      sharedTasks: mergedData.settings.sharedTasks,
      profileOptions: mergeProfileOptions(
        localSettings.profileOptions,
        mergedData.settings.profileOptions
      ),
      abilityItems: mergedData.settings.abilityItems
        ?? localSettings.abilityItems ?? []
    }
  };
}
