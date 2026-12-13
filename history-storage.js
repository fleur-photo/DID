import { validateSyncData } from "./sync-merge.js";

const HISTORY_TYPES = ["tombstones", "conflicts"];

export function serializeHistory(sync) {
  const validated = validateSyncData(sync);
  const records = {};

  for (const name of HISTORY_TYPES) {
    records[name] = validated[name].map((value, index) => ({
      id: String(index),
      value
    }));
  }

  return {
    records,
    historyCounts: {
      tombstones: records.tombstones.length,
      conflicts: records.conflicts.length
    }
  };
}

export function restoreHistory(historyCounts, records) {
  if (!historyCounts || !records) {
    throw new Error("履歴情報がありません。");
  }

  const sync = {};

  for (const name of HISTORY_TYPES) {
    const expected = historyCounts[name];
    const items = records[name];

    if (!Number.isSafeInteger(expected) || expected < 0) {
      throw new Error("履歴の件数情報が正しくありません。");
    }

    if (!Array.isArray(items) || items.length !== expected) {
      throw new Error(`${name} の保存件数が一致しません。`);
    }

    const map = new Map();

    for (const item of items) {
      if (
        !item ||
        typeof item.id !== "string" ||
        map.has(item.id)
      ) {
        throw new Error("履歴のIDが正しくありません。");
      }

      map.set(item.id, item.value);
    }

    sync[name] = [];

    for (let i = 0; i < expected; i++) {
      const id = String(i);

      if (!map.has(id)) {
        throw new Error("履歴の一部が欠落しています。");
      }

      sync[name].push(map.get(id));
    }
  }

  const validated = validateSyncData(sync);

  for (const name of HISTORY_TYPES) {
    if (validated[name].length !== historyCounts[name]) {
      throw new Error(
        `${name} に重複した履歴があります。復元を中止しました。`
      );
    }
  }

  return validated;
}

export function restoreLegacyHistory(sync) {
  return validateSyncData(sync);
}
