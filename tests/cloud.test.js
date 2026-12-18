// 即時保存方式（schemaVersion 5）のテスト。
// 実行: npm test （Firebase エミュレータ上で動く。本番データには触れない）
import { test } from "node:test";
import assert from "node:assert/strict";
import { doc, setDoc, terminate } from "firebase/firestore";
import { deleteApp } from "firebase/app";
import {
  signInNewUser, emptyData, member, note, edit, listIds, readDoc, auth, db, otherDeviceDb
} from "./helpers.js";
import * as legacy from "./fixtures/legacy-firebase-sync.js";
import { downloadCloudData as loadLegacy } from "../firebase-sync.js";
import { toEntries, fromEntries, diffEntries, mergeNewest } from "../cloud-store.js";
import { deleteAllCloudRecords, confirmPassword } from "../account-delete.js";

// 2台の端末を再現するため、別々に読み込む（受信内容が端末ごとに分かれる）。
const deviceA = await import("../cloud-session.js?device=A");
const deviceB = await import("../cloud-session.js?device=B");

let uid;

async function fresh() {
  deviceA.closeSession();
  deviceB.closeSession();
  uid = (await signInNewUser()).uid;
}

function open(device, localData, extra = {}) {
  return device.openSession(uid, {
    localData,
    deviceImported: false,
    offlineOk: false,
    loadLegacy,
    ...extra
  });
}

async function waitFor(check, label) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`時間内に条件を満たしませんでした: ${label}`);
}

const items = path => `users/${uid}/v5/${path}/items`;

test("保存用の形に変えて戻しても、内容は変わらない", () => {
  const data = emptyData();
  data.members = [member("m1", "あおい"), member("m/2", "スラッシュ入りID")];
  data.settings.sharedTasks.must = [{ id: "t1", text: "やること" }];
  data.settings.homeInfo = { life: { memo: "暮らし" }, nested: [[1, 2], [3]] };
  data.settings.genderItems = [{ id: "g1", name: "女性" }];
  data.settings.roleItems = [];
  data.currentMember = "m1";

  const back = fromEntries(toEntries(data));
  assert.deepEqual(back.members, data.members);
  assert.deepEqual(back.settings.sharedTasks, data.settings.sharedTasks);
  assert.deepEqual(back.settings.homeInfo, data.settings.homeInfo);
  assert.deepEqual(back.settings.genderItems, data.settings.genderItems);
  assert.deepEqual(back.settings.roleItems, []);
  assert.equal(back.settings.switchMethodItems, undefined, "なかった項目は作らない");
  assert.equal(back.currentMember, "m1");
});

test("ポップアップ交代（まとめと個々の交代）も保存用の形に変えて戻せる", () => {
  const data = emptyData();
  data.popups = [{ id: "p1", status: "ended", mode: "realtime", start: "2026-12-18T10:00:00.000Z", end: "2026-12-18T10:15:00.000Z", members: ["m1"], count: null }];
  data.popupTaps = [
    { id: "t1", popupId: "p1", when: "2026-12-18T10:01:00.000Z", member: "m1" },
    { id: "t2", popupId: "p1", when: "2026-12-18T10:02:00.000Z", member: "" }
  ];
  const back = fromEntries(toEntries(data));
  assert.deepEqual(back.popups, data.popups);
  assert.deepEqual(back.popupTaps, data.popupTaps);
});

test("差分: 1件変えたら1件だけ書く", () => {
  const before = emptyData();
  before.notes = [note("n1", "a"), note("n2", "b")];
  const after = structuredClone(before);
  after.notes[1].body = "変更";
  const diff = diffEntries(toEntries(before), toEntries(after));
  assert.deepEqual(diff.writes.map(e => e.id), ["n2"]);
  assert.equal(diff.deletes.length, 0);
});

test("統合: 競合は作らず、新しい方を残す。削除済みは復活しない", () => {
  const cloud = emptyData();
  cloud.members = [member("m1", "クラウド", "2026-12-02T00:00:00.000Z")];
  const local = emptyData();
  local.members = [
    member("m1", "古い手元", "2026-12-01T00:00:00.000Z"),
    member("m2", "手元だけ"),
    member("m3", "削除済み", "2026-12-01T00:00:00.000Z")
  ];
  const merged = mergeNewest(cloud, local, new Map([["members/m3", Date.parse("2026-12-05")]]));
  assert.deepEqual(merged.members.map(m => m.name), ["クラウド", "手元だけ"]);
  assert.equal(merged.sync.conflicts.length, 0);
});

test("旧形式のクラウドと端末の記録から、新形式を作る（旧データは残す）", async () => {
  await fresh();

  const old = emptyData();
  old.members = [member("m1", "あおい"), member("m2", "かすみ")];
  old.notes = [note("n1", "旧形式のメモ")];
  await legacy.uploadInitialData(old);
  const legacyPointer = await readDoc(`users/${uid}/sync/main`);

  const local = emptyData();
  local.members = [member("m3", "端末だけの人")];
  local.settings.homeInfo = { life: { memo: "端末にだけあったホーム情報" } };

  const { data, steps } = await open(deviceA, local);

  assert.deepEqual(steps, ["migrated"]);
  assert.deepEqual(data.members.map(m => m.id).sort(), ["m1", "m2", "m3"]);
  assert.deepEqual(await listIds(items("members")), ["m1", "m2", "m3"]);
  assert.deepEqual(await listIds(items("notes")), ["n1"]);
  assert.equal(
    JSON.parse((await readDoc(`users/${uid}/v5/settings/fields/homeInfo`)).v).life.memo,
    "端末にだけあったホーム情報"
  );
  assert.equal((await readDoc(`users/${uid}/sync/v5`)).status, "ready");
  // 旧形式はそのまま残っている。
  assert.deepEqual(await readDoc(`users/${uid}/sync/main`), legacyPointer);
  assert.deepEqual(
    await listIds(`users/${uid}/snapshots/${legacyPointer.uploadId}/members`),
    ["m1", "m2"]
  );
});

test("2台目の端末は、手元の記録を1回だけ取り込む", async () => {
  await fresh();

  const first = emptyData();
  first.members = [member("m1", "あおい")];
  await open(deviceA, first);

  const second = emptyData();
  second.members = [member("m9", "2台目にだけあった人")];
  const { data, steps } = await open(deviceB, second);

  assert.deepEqual(steps, ["device-imported"]);
  assert.deepEqual(data.members.map(m => m.id).sort(), ["m1", "m9"]);

  deviceB.closeSession();
  const again = await open(deviceB, second, { deviceImported: true });
  assert.deepEqual(again.steps, []);
});

test("入れた瞬間に保存され、変えた分だけ書く", async () => {
  await fresh();
  const { data } = await open(deviceA, emptyData());

  data.notes.push(note("n1", "新しいメモ"));
  assert.equal(await deviceA.saveData(data), 1);
  assert.equal(JSON.parse((await readDoc(`${items("notes")}/n1`)).v).body, "新しいメモ");

  data.notes[0] = edit(data.notes[0], { body: "直した" }, "2026-12-02T00:00:00.000Z");
  assert.equal(await deviceA.saveData(data), 1);
  assert.equal(await deviceA.saveData(data), 0, "変更がなければ書かない");
});

test("ほかの端末の変更がすぐ届く。同じ記録はあとから保存した方が残る", async () => {
  await fresh();

  const base = emptyData();
  base.members = [member("m1", "あおい")];
  const received = [];
  const { data: onA } = await open(deviceA, base, { onRemote: d => received.push(d) });

  const other = await otherDeviceDb();
  try {
    const later = member("m1", "別の端末で直した", "2026-12-03T00:00:00.000Z", 2);
    await setDoc(doc(other.db, `${items("members")}/m1`), {
      v: JSON.stringify(later),
      pos: 0
    });

    await waitFor(
      () => received.some(d => d.members[0]?.name === "別の端末で直した"),
      "変更の受信"
    );
    assert.equal(onA.sync.conflicts.length, 0);
  } finally {
    await terminate(other.db);
    await deleteApp(other.app);
  }
});

test("削除はクラウドから消え、削除記録が残るので古い端末から復活しない", async () => {
  await fresh();

  const base = emptyData();
  base.notes = [note("n1", "残す"), note("n2", "消す")];
  const { data } = await open(deviceA, base);

  data.notes = data.notes.filter(n => n.id !== "n2");
  await deviceA.saveData(data);
  assert.deepEqual(await listIds(items("notes")), ["n1"]);
  assert.deepEqual(await listIds(items("deleted")), [encodeURIComponent("notes/n2")]);

  // 消す前の記録を持ったままの端末が初めてつながっても、復活しない。
  const stale = await open(deviceB, base);
  assert.deepEqual(stale.data.notes.map(n => n.id), ["n1"]);
  assert.deepEqual(await listIds(items("notes")), ["n1"]);
});

test("移行後に古いアプリの端末が旧形式に書いた分も取り込む", async () => {
  await fresh();

  const old = emptyData();
  old.members = [member("m1", "あおい")];
  await legacy.uploadInitialData(old);
  await open(deviceA, emptyData());
  deviceA.closeSession();

  const oldDevice = structuredClone(old);
  oldDevice.members.push(member("m8", "古いアプリで追加"));
  await legacy.syncCloudData(oldDevice);

  const { data, steps } = await open(deviceA, emptyData(), { deviceImported: true });
  assert.ok(steps.includes("legacy-imported"));
  assert.ok(data.members.some(m => m.id === "m8"));
});

test("2台目の端末の古い形式のプロフィールも、固定IDに直して取り込む", async () => {
  await fresh();

  const first = emptyData();
  first.members = [{ ...member("m1", "あおい"), gender: "女性", roles: ["保護"] }];
  const { data: cloud } = await open(deviceA, first);
  assert.ok(cloud.members[0].genderId, "1台目で固定IDに移行済み");

  const second = emptyData();
  second.members = [{ ...member("m2", "かすみ"), gender: "男性", roles: ["保護", "記録"] }];
  const { data } = await open(deviceB, second);
  const m2 = data.members.find(m => m.id === "m2");
  const genders = new Map(data.settings.genderItems.map(g => [g.id, g.name]));
  const roles = new Map(data.settings.roleItems.map(r => [r.id, r.name]));

  assert.equal(genders.get(m2.genderId), "男性");
  assert.deepEqual(m2.roleIds.map(id => roles.get(id)).sort(), ["保護", "記録"]);
  assert.equal(data.settings.roleItems.filter(r => r.name === "保護").length, 1, "同じ名前は重ねない");
});

test("アカウント削除：今の形式と昔の形式の記録が、ひとつ残らず消える", async () => {
  await fresh();
  // 昔の形式（snapshots）で保存した記録
  const old = emptyData();
  old.members = [member("old1", "むかし")];
  old.notes = [note("n-old", "むかしのメモ")];
  await legacy.uploadInitialData(old);
  // 今の形式（v5）で保存した記録
  const now = emptyData();
  now.members = [member("m1", "いま")];
  now.settings.systemName = "テスト家";
  await open(deviceA, now);
  await waitFor(async () => (await listIds(items("members"))).includes("m1"), "v5 に保存された");
  deviceA.closeSession();
  // 昔の形式は snapshots/{番号} の親の文書が無く、中身だけがある（本物の古いアプリと同じ）
  const { uploadId } = await readDoc(`users/${uid}/sync/main`);
  const oldMembers = `users/${uid}/snapshots/${uploadId}/members`;
  const oldNotes = `users/${uid}/snapshots/${uploadId}/notes`;
  const oldProfile = `users/${uid}/snapshots/${uploadId}/profile`;
  assert.ok((await listIds(oldMembers)).length > 0, "昔の形式の記録が入っている");

  const removed = await deleteAllCloudRecords(uid);
  assert.ok(removed > 0, "消した件数がある");
  assert.deepEqual(await listIds(items("members")), []);
  assert.deepEqual(await listIds(`users/${uid}/v5/settings/fields`), []);
  assert.deepEqual(await listIds(`users/${uid}/snapshots`), []);
  assert.deepEqual(await listIds(oldMembers), [], "昔の形式の人格が消えた");
  assert.deepEqual(await listIds(oldNotes), [], "昔の形式のメモが消えた");
  assert.deepEqual(await listIds(oldProfile), [], "昔の形式の設定が消えた");
  assert.deepEqual(await listIds(`users/${uid}/syncStaging`), []);
  assert.deepEqual(await listIds(`users/${uid}/sync`), []);
  assert.equal(await readDoc(`users/${uid}`), null);
});

test("アカウント削除：パスワードが違うと、何も消さずに止まる", async () => {
  await fresh();
  await assert.rejects(confirmPassword("wrong-password"), error => /wrong-password|invalid-credential/.test(error.code));
  await confirmPassword("password123");
});

test("終わったら受信を止める", async () => {
  deviceA.closeSession();
  deviceB.closeSession();
  await terminate(db);
  await auth.signOut();
});
