import assert from "node:assert/strict";

import {
  migrateLegacyProfiles,
  activeProfileOptionItems,
  newProfileOptionId,
  applyProfileOptionIds,
  upgradeProfileOptionData
} from "./profile-option-ids.js";

const time = "2026-12-16T07:00:00.000Z";

const options = {
  genders: ["女性", "中性"],
  roles: ["記録担当", "保護", "社交"],
  order: {
    genders: {
      values: ["中性", "女性"],
      updatedAt: time
    },
    roles: {
      values: ["保護", "社交", "記録担当"],
      updatedAt: time
    }
  },
  changes: {
    genders: [
      { from: "男性", to: null, updatedAt: time }
    ],
    roles: [
      { from: "記録", to: "記録担当", updatedAt: time },
      { from: "管理", to: null, updatedAt: time }
    ]
  }
};

const members = [{
  id: "test-member",
  name: "テスト人格",
  gender: "中性",
  roles: ["記録", "管理", "保護"],
  remarks: "保持するメモ",
  photo: "test-photo"
}];

const original = structuredClone({options, members});
const result = migrateLegacyProfiles(options, members);

const names = items =>
  activeProfileOptionItems(items).map(x => x.name);

assert.deepEqual(
  names(result.genders).slice(0, 2),
  ["中性", "女性"]
);
console.log("PASS: 性別の並び順を維持");

assert.deepEqual(
  names(result.roles),
  ["保護", "社交", "記録担当"]
);
console.log("PASS: 役割の並び順を維持");

const member = result.members[0];

assert.equal(
  member.genderId,
  result.genders.find(x => x.name === "中性").id
);
console.log("PASS: 性別の紐付けを維持");

assert.deepEqual(member.roles, ["記録担当", "保護"]);
assert.deepEqual(
  member.roleIds,
  ["記録担当", "保護"].map(name =>
    result.roles.find(x => x.name === name).id
  )
);
console.log("PASS: 名称変更後も役割の紐付けを維持");

assert.ok(!names(result.genders).includes("男性"));
assert.ok(!names(result.roles).includes("管理"));
assert.ok(!names(result.roles).includes("記録"));
console.log("PASS: 削除・変更前の選択肢の復活防止");

const archived = result.roles.find(
  x => x.name === "管理"
);

assert.ok(archived.archived);
console.log("PASS: 削除済みの選択肢を保持");

const newId = newProfileOptionId("role");

assert.notEqual(newId, archived.id);

const reused = [
  ...result.roles,
  {
    id: newId,
    name: "管理",
    order: 10,
    archived: false
  }
];

const updated = applyProfileOptionIds(
  member, result.genders, reused
);

assert.ok(!updated.roleIds.includes(newId));
assert.ok(!updated.roles.includes("管理"));
console.log("PASS: 同名の再登録で古い紐付けが復活しない");

assert.equal(member.id, members[0].id);
assert.equal(member.name, members[0].name);
assert.equal(member.remarks, members[0].remarks);
assert.equal(member.photo, members[0].photo);
console.log("PASS: 他のプロフィール情報を保持");

assert.deepEqual({options, members}, original);
console.log("PASS: 元のデータを変更しない");

assert.deepEqual(
  migrateLegacyProfiles(options, members),
  result
);
console.log("PASS: 繰り返し移行してもIDを維持");

const upgraded = upgradeProfileOptionData({
  settings: {profileOptions: options},
  members
});

assert.deepEqual(
  upgradeProfileOptionData(upgraded),
  upgraded
);
console.log("PASS: 移行済みデータの再移行で変化しない");

console.log("固定ID移行テスト全11項目に合格しました。");
