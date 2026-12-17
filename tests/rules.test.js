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
