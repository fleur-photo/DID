// 既存の選択肢を固定IDへ移行するための関数
export function legacyProfileOptionId(kind, name) {
  if (!["gender", "role"].includes(kind)) {
    throw new Error("選択肢の種類が正しくありません。");
  }

  if (typeof name !== "string" || !name.trim()) {
    throw new Error("選択肢の名前が正しくありません。");
  }

  return `legacy-${kind}-${encodeURIComponent(name)}`;
}

// 新しく登録する選択肢には固有IDを発行する
export function newProfileOptionId(kind) {
  if (!["gender", "role"].includes(kind)) {
    throw new Error("選択肢の種類が正しくありません。");
  }

  return `${kind}-${globalThis.crypto.randomUUID()}`;
}
