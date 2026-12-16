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

// 既存の選択肢を固定ID付きのマスタへ変換する
export function migrateProfileOptionList(kind, names) {
  if (!["gender", "role"].includes(kind)) {
    throw new Error("選択肢の種類が正しくありません。");
  }

  if (!Array.isArray(names) ||
      names.some(name =>
        typeof name !== "string" || !name.trim()
      )) {
    throw new Error("選択肢の形式が正しくありません。");
  }

  return [...new Set(names)].map((name, order) => ({
    id: legacyProfileOptionId(kind, name),
    name,
    order,
    archived: false
  }));
}

// 既存の人格プロフィールに選択肢のIDを付与する
export function migrateMemberProfile(member, genders, roles) {
  const genderMap = new Map(
    genders.filter(x => !x.archived)
      .map(x => [x.name, x.id])
  );

  const roleMap = new Map(
    roles.filter(x => !x.archived)
      .map(x => [x.name, x.id])
  );

  const names = Array.isArray(member.roles)
    ? member.roles
    : member.role ? [member.role] : [];

  return {
    ...member,
    genderId: member.genderId ??
      genderMap.get(member.gender) ?? "",
    roleIds: member.roleIds ??
      [...new Set(names.map(name => roleMap.get(name))
        .filter(Boolean))]
  };
}

// 過去の名前変更・削除履歴を解決する
export function resolveLegacyProfileOption(name, history = []) {
  const changes = new Map();

  for (const item of history) {
    if (changes.has(item.from) &&
        changes.get(item.from) !== item.to) {
      throw new Error("選択肢の変更履歴が競合しています。");
    }
    changes.set(item.from, item.to);
  }

  const visited = new Set();

  while (changes.has(name)) {
    if (visited.has(name)) {
      throw new Error("選択肢の変更履歴が循環しています。");
    }

    visited.add(name);
    name = changes.get(name);

    if (name === null) return null;
  }

  return name;
}
