
import {
  validateRouletteHistory,
  validatePendingCall,
  collectRouletteHistory
} from "./sync-merge.js";

const FIELDS = [
  "id", "memberId", "callerId",
  "createdAt", "expiresAt", "rolledAt",
  "statusChangedAt", "candidateCount",
  "memberName", "callerName",
  "switchId", "status", "syncMeta"
];

function safeRecord(record) {
  return Object.fromEntries(
    FIELDS
      .filter(key => record[key] !== undefined)
      .map(key => [key, record[key]])
  );
}

export function safeRouletteSettings(settings) {
  validateRouletteHistory(settings.rouletteHistory);
  validatePendingCall(settings.pendingCall);

  return {
    ...(settings.rouletteHistory !== undefined
      ? {
          rouletteHistory:
            settings.rouletteHistory.map(safeRecord)
        }
      : {}),
    ...(settings.pendingCall !== undefined
      ? {
          pendingCall: settings.pendingCall
            ? safeRecord({
                ...settings.pendingCall,
                status: "pending"
              })
            : null
        }
      : {})
  };
}

export function serializeRoulette(settings, members = []) {
  const safe = safeRouletteSettings(settings);
  const history = collectRouletteHistory(safe, members)
    .map(safeRecord);

  validateRouletteHistory(history);

  const pending = safe.pendingCall
    ? history.find(item =>
        item.id === safe.pendingCall.id &&
        item.status === "pending"
      )
    : null;

  if (safe.pendingCall && !pending) {
    throw new Error("呼び出し待ちと履歴が一致しません。");
  }

  return {
    rouletteHistoryCount: history.length,
    pendingCall: pending || null,
    records: history
  };
}

export function restoreRoulette(profile, documents) {
  const count = profile.rouletteHistoryCount;

  if (
    !Number.isSafeInteger(count) ||
    count < 0 ||
    !Array.isArray(documents) ||
    documents.length !== count
  ) {
    throw new Error("ルーレット履歴の保存件数が一致しません。");
  }

  const history = documents.map(item => {
    if (!item.value || item.id !== item.value.id) {
      throw new Error("ルーレット履歴の記録IDが一致しません。");
    }

    return safeRecord(item.value);
  });

  validateRouletteHistory(history);

  if (profile.pendingCall === undefined) {
    throw new Error("呼び出し待ち情報がありません。");
  }

  validatePendingCall(profile.pendingCall);

  const pending = profile.pendingCall
    ? history.find(item =>
        item.id === profile.pendingCall.id &&
        item.status === "pending"
      )
    : null;

  if (
    profile.pendingCall &&
    (
      !pending ||
      pending.memberId !== profile.pendingCall.memberId ||
      pending.createdAt !== profile.pendingCall.createdAt ||
      pending.expiresAt !== profile.pendingCall.expiresAt
    )
  ) {
    throw new Error("呼び出し待ちと履歴が一致しません。");
  }

  return {
    rouletteHistory: history,
    pendingCall: pending || null
  };
}
