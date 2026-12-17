// 新しい同期方式（1件ずつ保存する live 方式）のテスト。
// 実行: npm test （Firebase エミュレータ上で動く。本番データには触れない）
import { test, before } from "node:test";
import assert from "node:assert/strict";
import {
  signInNewUser, emptyData, member, note, edit, listIds, readDoc, auth, db, otherDeviceDb
} from "./helpers.js";
import { terminate, doc, setDoc } from "firebase/firestore";
import { deleteApp } from "firebase/app";
import * as legacy from "./fixtures/legacy-firebase-sync.js";

// 2台の端末を再現するため、同期処理を別々に読み込む（受信内容の控えが端末ごとに分かれる）。
const deviceA = await import("../firebase-sync.js?device=A");
const deviceB = await import("../firebase-sync.js?device=B");

let uid;

function start() {
  deviceA.startLiveSync(auth.currentUser);
  deviceB.startLiveSync(auth.currentUser);
}

async function fresh() {
  deviceA.stopLiveSync();
  deviceB.stopLiveSync();
  const user = await signInNewUser();
  uid = user.uid;
  start();
}

async function waitFor(check, label) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`時間内に条件を満たしませんでした: ${label}`);
}

before(async () => {
  await fresh();
});

test("旧形式のデータを新形式へ移し、旧形式は消さずに残す", async () => {
  await fresh();

  // 旧バージョンのアプリで初回アップロードされた状態を作る。
  const old = emptyData();
  old.members = [member("m1", "あおい"), member("m2", "かすみ")];
  old.notes = [note("n1", "旧形式のメモ")];
  await legacy.uploadInitialData(old);
  const legacyPointer = await readDoc(`users/${uid}/sync/main`);
  assert.equal(legacyPointer.schemaVersion, 3);

  // 新バージョンの端末Bが同期する（Bにだけある記録も持っている）。
  const local = emptyData();
  local.members = [member("m3", "つばき")];
  const merged = await deviceB.syncCloudData(local);

  assert.deepEqual(merged.members.map(m => m.id).sort(), ["m1", "m2", "m3"]);
  assert.deepEqual(await listIds(`users/${uid}/live/current/members`), ["m1", "m2", "m3"]);
  assert.deepEqual(await listIds(`users/${uid}/live/current/notes`), ["n1"]);

  const livePointer = await readDoc(`users/${uid}/sync/live`);
  assert.equal(livePointer.schemaVersion, 4);
  assert.equal(livePointer.migratedFromUploadId, legacyPointer.uploadId);

  // 旧形式の目印と全件コピーは、そのまま残っている。
  assert.deepEqual(await readDoc(`users/${uid}/sync/main`), legacyPointer);
  assert.deepEqual(
    await listIds(`users/${uid}/snapshots/${legacyPointer.uploadId}/members`),
    ["m1", "m2"]
  );
});

test("1件だけ変えたら、書き込みは変わった分だけになる", async () => {
  await fresh();

  const local = emptyData();
  local.members = Array.from({ length: 30 }, (_, i) => member(`m${i}`, `人${i}`));
  local.notes = Array.from({ length: 30 }, (_, i) => note(`n${i}`, `メモ${i}`));
  await deviceA.uploadInitialData(local);
  assert.ok(deviceA.getLastWriteCount() >= 61);

  const first = await deviceA.syncCloudData(local);
  assert.equal(deviceA.getLastWriteCount(), 0, "変更がなければ何も書かない");

  first.notes = first.notes.map(item =>
    item.id === "n5" ? edit(item, { body: "書き換えた" }, "2026-12-02T00:00:00.000Z") : item
  );
  await deviceA.syncCloudData(first);
  assert.equal(deviceA.getLastWriteCount(), 1, "変えた1件だけを書く");

  const saved = await readDoc(`users/${uid}/live/current/notes/n5`);
  assert.equal(saved.body, "書き換えた");
});

test("2台が別々の記録を変えても、競合にならず両方残る", async () => {
  await fresh();

  const base = emptyData();
  base.members = [member("m1", "あおい"), member("m2", "かすみ")];
  await deviceA.uploadInitialData(base);
  await deviceB.syncCloudData(base);

  let onA = structuredClone(base);
  onA.members[0] = edit(onA.members[0], { name: "あおい（A端末で変更）" }, "2026-12-03T00:00:00.000Z", "A");
  let onB = structuredClone(base);
  onB.members[1] = edit(onB.members[1], { name: "かすみ（B端末で変更）" }, "2026-12-03T00:00:01.000Z", "B");

  // アプリと同じく、同期結果を端末の記録として使い続ける。
  onA = await deviceA.syncCloudData(onA);
  onB = await deviceB.syncCloudData(onB);
  onA = await deviceA.syncCloudData(onA);

  for (const result of [onA, onB]) {
    assert.match(result.members.find(m => m.id === "m1").name, /A端末/);
    assert.match(result.members.find(m => m.id === "m2").name, /B端末/);
    assert.equal(result.sync.conflicts.length, 0, "ただの更新は競合にしない");
  }
});

test("同じ記録を2台で別々に直したときだけ、競合として両方残す", async () => {
  await fresh();

  const base = emptyData();
  base.members = [member("m1", "あおい")];
  await deviceA.uploadInitialData(base);
  await deviceB.syncCloudData(base);

  const onA = structuredClone(base);
  onA.members[0] = edit(onA.members[0], { name: "A案" }, "2026-12-03T00:00:00.000Z", "A");
  const onB = structuredClone(base);
  onB.members[0] = edit(onB.members[0], { name: "B案" }, "2026-12-03T00:00:01.000Z", "B");

  await deviceA.syncCloudData(onA);
  const result = await deviceB.syncCloudData(onB);
  const conflict = result.sync.conflicts.find(item => item.recordId === "m1");

  assert.ok(conflict, "競合として記録される");
  assert.deepEqual(conflict.versions.map(v => v.name).sort(), ["A案", "B案"]);
});

test("ほかの端末の変更は、リアルタイムで届いて通知される", async () => {
  await fresh();

  const base = emptyData();
  base.notes = [note("n1", "最初")];
  await deviceA.uploadInitialData(base);
  await deviceA.syncCloudData(base);

  let notified = 0;
  globalThis.window = new EventTarget();
  window.addEventListener("firebase-cloud-changed", () => { notified += 1; });

  const other = await otherDeviceDb();

  try {
    // 独立した別の接続（＝別の端末）から記録を1件追加する。
    await setDoc(
      doc(other.db, `users/${uid}/live/current/notes/n2`),
      note("n2", "別の端末で追加")
    );

    await waitFor(() => notified > 0, "変更の通知");
    const pulled = await deviceA.pullCloudData(base);
    assert.deepEqual(pulled.notes.map(n => n.id).sort(), ["n1", "n2"]);
  } finally {
    delete globalThis.window;
    await terminate(other.db);
    await deleteApp(other.app);
  }
});

test("移行後に旧バージョンの端末が同期しても、その記録を取り込む", async () => {
  await fresh();

  const old = emptyData();
  old.members = [member("m1", "あおい")];
  await legacy.uploadInitialData(old);
  await deviceB.syncCloudData(emptyData());

  // まだ更新していない古いアプリの端末が、旧形式に記録を追加する。
  const oldDevice = structuredClone(old);
  oldDevice.members.push(member("m9", "旧アプリで追加"));
  await legacy.syncCloudData(oldDevice);

  await waitFor(async () => {
    const merged = await deviceB.syncCloudData(emptyData());
    return merged.members.some(m => m.id === "m9");
  }, "旧形式からの取り込み");

  assert.ok(await readDoc(`users/${uid}/live/current/members/m9`));
  const livePointer = await readDoc(`users/${uid}/sync/live`);
  const legacyPointer = await readDoc(`users/${uid}/sync/main`);
  assert.equal(livePointer.legacyImportedUploadId, legacyPointer.uploadId);
});

test("削除した記録は、クラウドからも消え、復活しない", async () => {
  await fresh();

  const base = emptyData();
  base.notes = [note("n1", "残す"), note("n2", "消す")];
  await deviceA.uploadInitialData(base);
  await deviceB.syncCloudData(base);

  const afterDelete = structuredClone(base);
  afterDelete.notes = [base.notes[0]];
  afterDelete.sync.tombstones = [{
    collection: "notes",
    id: "n2",
    deletedAt: "2026-12-05T00:00:00.000Z",
    deviceId: "test-device"
  }];
  await deviceA.syncCloudData(afterDelete);
  assert.deepEqual(await listIds(`users/${uid}/live/current/notes`), ["n1"]);

  // 消す前の状態を持ったままの端末Bが同期しても、復活しない。
  await waitFor(async () => {
    const merged = await deviceB.syncCloudData(base);
    return merged.notes.length === 1;
  }, "削除の反映");
  assert.deepEqual(await listIds(`users/${uid}/live/current/notes`), ["n1"]);
});

test("クラウドに既存データがあれば、初回アップロードで上書きしない", async () => {
  await fresh();

  const base = emptyData();
  base.members = [member("m1", "あおい")];
  await deviceA.uploadInitialData(base);

  await assert.rejects(deviceB.uploadInitialData(emptyData()), /上書きしません/);
  assert.deepEqual(await listIds(`users/${uid}/live/current/members`), ["m1"]);
});

test("終わったら受信を止める", async () => {
  deviceA.stopLiveSync();
  deviceB.stopLiveSync();
  await terminate(db);
  await auth.signOut();
});
