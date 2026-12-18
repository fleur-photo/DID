// Firestore セキュリティルール（firestore.rules）のテスト。
// 本人だけが自分のデータを読み書きでき、他人やログインしていない人は何もできないことを確かめる。
import { test, before, after } from "node:test";
import { readFileSync } from "node:fs";
import {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails
} from "@firebase/rules-unit-testing";
import { doc, getDoc, setDoc } from "firebase/firestore";

let env;

before(async () => {
  const [host, port] = process.env.FIRESTORE_EMULATOR_HOST.split(":");
  env = await initializeTestEnvironment({
    projectId: "did-4c977",
    firestore: { rules: readFileSync("firestore.rules", "utf8"), host, port: Number(port) }
  });
});

after(async () => {
  await env.cleanup();
});

const paths = [
  "users/alice/live/current/members/m1",
  "users/alice/sync/live",
  "users/alice/sync/main",
  "users/alice/snapshots/old/members/m1"
];

test("本人は自分のデータを読み書きできる", async () => {
  const db = env.authenticatedContext("alice").firestore();
  for (const path of paths) {
    await assertSucceeds(setDoc(doc(db, path), { ok: true }));
    await assertSucceeds(getDoc(doc(db, path)));
  }
});

test("他人は読めず、書けない", async () => {
  const db = env.authenticatedContext("bob").firestore();
  for (const path of paths) {
    await assertFails(getDoc(doc(db, path)));
    await assertFails(setDoc(doc(db, path), { ok: false }));
  }
});

test("ログインしていない人は何もできない", async () => {
  const db = env.unauthenticatedContext().firestore();
  for (const path of [...paths, "anything/else"]) {
    await assertFails(getDoc(doc(db, path)));
    await assertFails(setDoc(doc(db, path), { ok: false }));
  }
});

test("users の外には、本人でも書けない", async () => {
  const db = env.authenticatedContext("alice").firestore();
  await assertFails(setDoc(doc(db, "public/notice"), { ok: true }));
});

// ---------- フレンド・DM・グループ・パートナー（TODO 5〜8） ----------
import { deleteDoc, updateDoc } from "firebase/firestore";

const as = uid => env.authenticatedContext(uid).firestore();
const admin = async fn => env.withSecurityRulesDisabled(ctx => fn(ctx.firestore()));

test("公開プロフィール：だれでも（ログインしていれば）読める。種類は後から変えられない", async () => {
  await assertSucceeds(setDoc(doc(as("alice"), "profiles/alice"), { type: "did", name: "雫月家" }));
  await assertSucceeds(getDoc(doc(as("bob"), "profiles/alice")));
  await assertFails(setDoc(doc(as("bob"), "profiles/alice"), { type: "did", name: "のっとり" }));
  await assertFails(updateDoc(doc(as("alice"), "profiles/alice"), { type: "partner" }));
  await assertSucceeds(updateDoc(doc(as("alice"), "profiles/alice"), { name: "新しい名前" }));
  await assertFails(setDoc(doc(as("carol"), "profiles/carol"), { type: "admin" }));
});

test("フレンドID：重複して取れない・形が違うと取れない", async () => {
  await assertSucceeds(setDoc(doc(as("alice"), "friendIds/shizuku_01"), { uid: "alice" }));
  await assertFails(setDoc(doc(as("bob"), "friendIds/shizuku_01"), { uid: "bob" }));
  await assertFails(setDoc(doc(as("bob"), "friendIds/ab"), { uid: "bob" }));
  await assertFails(setDoc(doc(as("bob"), "friendIds/bobs_id"), { uid: "alice" }));
  await assertFails(deleteDoc(doc(as("bob"), "friendIds/shizuku_01")));
});

test("フレンド：申請がないと勝手にフレンドになれない。申請を承認するとなれる", async () => {
  await assertFails(setDoc(doc(as("bob"), "friendships/alice_bob"), { users: ["alice", "bob"] }));
  await assertSucceeds(setDoc(doc(as("bob"), "friendRequests/bob_alice"), { from: "bob", to: "alice" }));
  await assertFails(getDoc(doc(as("carol"), "friendRequests/bob_alice")));
  // 申請した本人が自分で承認することはできない
  await assertFails(setDoc(doc(as("bob"), "friendships/alice_bob"), { users: ["alice", "bob"] }));
  await assertSucceeds(setDoc(doc(as("alice"), "friendships/alice_bob"), { users: ["alice", "bob"] }));
  await assertFails(getDoc(doc(as("carol"), "friendships/alice_bob")));
});

test("ブロックした相手からは申請が届かない", async () => {
  await assertSucceeds(setDoc(doc(as("alice"), "blocks/alice_mallory"), { blocker: "alice", blocked: "mallory" }));
  await assertFails(setDoc(doc(as("mallory"), "friendRequests/mallory_alice"), { from: "mallory", to: "alice" }));
  await assertFails(getDoc(doc(as("mallory"), "blocks/alice_mallory")));
});

test("見せる範囲の写し：フレンドの相手だけが読める。他人の名前では書けない", async () => {
  await assertSucceeds(setDoc(doc(as("alice"), "shares/alice_bob"), { owner: "alice", viewer: "bob", current: { name: "しずく" } }));
  await assertSucceeds(getDoc(doc(as("bob"), "shares/alice_bob")));
  await assertFails(getDoc(doc(as("carol"), "shares/alice_bob")));
  await assertFails(setDoc(doc(as("bob"), "shares/alice_bob"), { owner: "alice", viewer: "bob" }));
  // フレンドでない相手には書けない
  await assertFails(setDoc(doc(as("alice"), "shares/alice_carol"), { owner: "alice", viewer: "carol" }));
  // 本物の記録は、フレンドでも読めない
  await admin(db => setDoc(doc(db, "users/alice/v5/members/items/m1"), { name: "しずく" }));
  await assertFails(getDoc(doc(as("bob"), "users/alice/v5/members/items/m1")));
});

test("パートナー：DID側だけが作れて、許可がないと記録を送れない", async () => {
  await admin(db => setDoc(doc(db, "profiles/bob"), { type: "partner", name: "支える人" }));
  await assertFails(setDoc(doc(as("bob"), "partnerLinks/alice_bob"), { did: "alice", partner: "bob", canMeds: true, canSwitches: true }));
  await assertSucceeds(setDoc(doc(as("alice"), "partnerLinks/alice_bob"), { did: "alice", partner: "bob", canMeds: true, canSwitches: false }));
  await assertSucceeds(setDoc(doc(as("bob"), "partnerInbox/r1"), { did: "alice", partner: "bob", kind: "dose", record: {} }));
  await assertFails(setDoc(doc(as("bob"), "partnerInbox/r2"), { did: "alice", partner: "bob", kind: "switch", record: {} }));
  await assertFails(setDoc(doc(as("carol"), "partnerInbox/r3"), { did: "alice", partner: "carol", kind: "dose", record: {} }));
  await assertSucceeds(getDoc(doc(as("alice"), "partnerInbox/r1")));
  await assertFails(getDoc(doc(as("carol"), "partnerInbox/r1")));
  // DIDの人をパートナーにはできない
  await admin(db => setDoc(doc(db, "profiles/dave"), { type: "did" }));
  await admin(db => setDoc(doc(db, "friendships/alice_dave"), { users: ["alice", "dave"] }));
  await assertFails(setDoc(doc(as("alice"), "partnerLinks/alice_dave"), { did: "alice", partner: "dave", canMeds: false, canSwitches: false }));
});

test("DM：フレンドの間でだけ作れて、参加者だけが読める。解除後は送れない", async () => {
  const chat = { type: "dm", pair: "alice_bob", members: ["alice", "bob"], lastReadAt: {} };
  await assertFails(setDoc(doc(as("alice"), "chats/dm_alice_carol"), { type: "dm", pair: "alice_carol", members: ["alice", "carol"] }));
  await assertSucceeds(setDoc(doc(as("alice"), "chats/dm_alice_bob"), chat));
  await assertFails(getDoc(doc(as("carol"), "chats/dm_alice_bob")));
  await assertSucceeds(setDoc(doc(as("bob"), "chats/dm_alice_bob/messages/m1"), { from: "bob", text: "こんにちは" }));
  await assertFails(setDoc(doc(as("bob"), "chats/dm_alice_bob/messages/m2"), { from: "alice", text: "なりすまし" }));
  await assertFails(getDoc(doc(as("carol"), "chats/dm_alice_bob/messages/m1")));
  await assertSucceeds(updateDoc(doc(as("alice"), "chats/dm_alice_bob/messages/m1"), { "reactions.alice": "heart" }));
  await assertFails(updateDoc(doc(as("alice"), "chats/dm_alice_bob/messages/m1"), { text: "書き換え" }));
  await admin(db => deleteDoc(doc(db, "friendships/alice_bob")));
  await assertFails(setDoc(doc(as("bob"), "chats/dm_alice_bob/messages/m3"), { from: "bob", text: "まだ送れる？" }));
  await admin(db => setDoc(doc(db, "friendships/alice_bob"), { users: ["alice", "bob"] }));
});

test("グループ：管理者のフレンドだけを入れられ、10家まで。抜けるのは自分だけ", async () => {
  await assertFails(setDoc(doc(as("alice"), "chats/g1"), { type: "group", admin: "alice", members: ["alice", "bob", "carol"] }));
  await assertSucceeds(setDoc(doc(as("alice"), "chats/g1"), { type: "group", admin: "alice", members: ["alice", "bob", "dave"], name: "みんな" }));
  const many = ["alice", ...Array.from({ length: 10 }, (_, i) => "u" + i)];
  await assertFails(setDoc(doc(as("alice"), "chats/g2"), { type: "group", admin: "alice", members: many }));
  await assertFails(updateDoc(doc(as("bob"), "chats/g1"), { members: ["bob"] }));
  await assertSucceeds(updateDoc(doc(as("bob"), "chats/g1"), { members: ["alice", "dave"] }));
  await assertFails(getDoc(doc(as("bob"), "chats/g1")));
  await assertSucceeds(updateDoc(doc(as("dave"), "chats/g1"), { "lastReadAt.dave": "2026-12-18T00:00:00Z" }));
});
