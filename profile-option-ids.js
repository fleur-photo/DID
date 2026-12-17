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

// 旧形式のプロフィール設定と人格一覧を変換する
export function migrateLegacyProfiles(options = {}, members = []) {
  const defaults = ["女性", "男性", "無性", "中性", "未登録"];

  const genderHistory = options.changes?.genders ?? [];
  const roleHistory = options.changes?.roles ?? [];

  const genderNames = [
    ...defaults,
    ...(options.genders ?? []),
    ...members.map(member => member.gender)
  ];

  const roleNames = [
    ...(options.roles ?? []),
    ...members.flatMap(member =>
      Array.isArray(member.roles)
        ? member.roles
        : [member.role]
    )
  ];

  const normalize = (names, history) =>
    [...new Set(names
      .filter(name => typeof name === "string" && name.trim())
      .map(name => resolveLegacyProfileOption(name, history))
      .filter(Boolean))];

  const preserveOrder = (names, history, key) => {
    const available = normalize(names, history);
    const order = options.order?.[key];

    if (order === undefined) return available;

    if (!order ||
        !Array.isArray(order.values) ||
        order.values.some(v =>
          typeof v !== "string" || !v.trim()
        ) ||
        typeof order.updatedAt !== "string" ||
        !Number.isFinite(Date.parse(order.updatedAt))) {
      throw new Error("選択肢の並び順が正しくありません。");
    }

    const ordered = normalize(order.values, history)
      .filter(name => available.includes(name));

    return [
      ...ordered,
      ...available.filter(name =>
        !ordered.includes(name)
      ).sort()
    ];
  };

  const genders = migrateProfileOptionList(
    "gender",
    preserveOrder(genderNames, genderHistory, "genders")
  );

  const roles = migrateProfileOptionList(
    "role",
    preserveOrder(roleNames, roleHistory, "roles")
  );

  const migratedMembers = members.map(member => {
    const gender = resolveLegacyProfileOption(
      member.gender || "", genderHistory
    ) || "";

    const roleNames = normalize(
      Array.isArray(member.roles)
        ? member.roles
        : [member.role],
      roleHistory
    );

    return migrateMemberProfile({
      ...member,
      gender,
      roles: roleNames,
      role: roleNames.join("、")
    }, genders, roles);
  });

  return {
    genders: [
      ...genders,
      ...migrateArchivedProfileOptions("gender", genderHistory)
    ],
    roles: [
      ...roles,
      ...migrateArchivedProfileOptions("role", roleHistory)
    ],
    members: migratedMembers
  };
}

// 削除済みの旧選択肢を無効化済みマスタとして保持する
export function migrateArchivedProfileOptions(kind, history = []) {
  const names = [...new Set(history.map(item => item.from))];

  return names
    .filter(name =>
      resolveLegacyProfileOption(name, history) === null
    )
    .map((name, order) => ({
      id: legacyProfileOptionId(kind, name),
      name,
      order,
      archived: true
    }));
}

// 固定ID付きプロフィールマスタの検証
export function validateProfileOptionItems(items, kind) {
  if (!["gender", "role"].includes(kind)) {
    throw new Error("選択肢の種類が正しくありません。");
  }

  if (!Array.isArray(items)) {
    throw new Error("選択肢一覧の形式が正しくありません。");
  }

  const ids = new Set();

  for (const item of items) {
    if (!item ||
        typeof item.id !== "string" ||
        !item.id.trim() ||
        typeof item.name !== "string" ||
        !item.name.trim() ||
        !Number.isSafeInteger(item.order) ||
        item.order < 0 ||
        typeof item.archived !== "boolean") {
      throw new Error("選択肢の形式が正しくありません。");
    }

    if (ids.has(item.id)) {
      throw new Error("選択肢のIDが重複しています。");
    }

    ids.add(item.id);
  }

  return items;
}

// 有効な選択肢のみを表示順に取得する
export function activeProfileOptionItems(items) {
  return items
    .filter(item => !item.archived)
    .slice()
    .sort((a,b) =>
      a.order - b.order || a.id.localeCompare(b.id)
    );
}

// 固定IDから現在の性別・役割を反映する
export function applyProfileOptionIds(member, genders, roles) {
  const genderMap = new Map(
    activeProfileOptionItems(genders)
      .map(item => [item.id, item.name])
  );

  const roleMap = new Map(
    activeProfileOptionItems(roles)
      .map(item => [item.id, item.name])
  );

  const genderId = genderMap.has(member.genderId)
    ? member.genderId : "";

  const roleIds = [...new Set(
    (member.roleIds ?? []).filter(id => roleMap.has(id))
  )];

  const roleNames = roleIds.map(id => roleMap.get(id));

  return {
    ...member,
    genderId,
    roleIds,
    gender: genderMap.get(genderId) ?? "",
    roles: roleNames,
    role: roleNames.join("、")
  };
}

export function hasFixedProfileOptions(settings = {}) {
  const hasGenders = settings.genderItems !== undefined;
  const hasRoles = settings.roleItems !== undefined;

  if (!hasGenders && !hasRoles) return false;

  if (!hasGenders || !hasRoles) {
    throw new Error("性別・役割マスタの移行状態が不完全です。");
  }

  validateProfileOptionItems(settings.genderItems, "gender");
  validateProfileOptionItems(settings.roleItems, "role");

  return true;
}

export function prepareProfileOptionData(settings = {}, members = []) {
  if (hasFixedProfileOptions(settings)) {
    return {
      genders: settings.genderItems,
      roles: settings.roleItems,
      members: members.map(member => {
        if (
          typeof member.genderId !== "string" ||
          !Array.isArray(member.roleIds)
        ) {
          throw new Error(
            "未移行の人格プロフィールが含まれています。"
          );
        }

        return applyProfileOptionIds(
          member,
          settings.genderItems,
          settings.roleItems
        );
      })
    };
  }

  return migrateLegacyProfiles(
    settings.profileOptions ?? {},
    members
  );
}

// 統合済みのデータを固定ID形式へ移行する
export function upgradeProfileOptionData(data) {
  const prepared = prepareProfileOptionData(
    data.settings,
    data.members
  );

  return {
    ...data,
    members: prepared.members,
    settings: {
      ...data.settings,
      genderItems: prepared.genders,
      roleItems: prepared.roles,
      profileOptions: {
        ...data.settings.profileOptions,
        genders: activeProfileOptionItems(
          prepared.genders
        ).map(item => item.name),
        roles: activeProfileOptionItems(
          prepared.roles
        ).map(item => item.name)
      }
    }
  };
}
