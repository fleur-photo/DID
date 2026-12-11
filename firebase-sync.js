import {
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  writeBatch
} from "firebase/firestore";

import { db, auth } from "./firebase.js";

const COLLECTIONS = [
  "members",
  "switches",
  "notes",
  "messages",
  "meds",
  "doses"
];

const CHUNK_SIZE = 400;

function getUserRef() {
  const user = auth.currentUser;

  if (!user) {
    throw new Error("ログインが必要です。");
  }

  return doc(db, "users", user.uid);
}

function createUploadId() {
  if (crypto.randomUUID) {
    return crypto.randomUUID();
  }

  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function safeSettingsForSync(settings = {}) {
  const source = settings && typeof settings === "object" ? settings : {};
  const tasks = source.sharedTasks && typeof source.sharedTasks === "object"
    ? source.sharedTasks
    : {};

  const sharedTasks = {};

  for (const key of ["must", "please", "care"]) {
    sharedTasks[key] = (Array.isArray(tasks[key]) ? tasks[key] : [])
      .filter(item =>
        item &&
        typeof item.id === "string" &&
        typeof item.text === "string"
      )
      .map(item => ({
        id: item.id,
        text: item.text,
        ...(item.syncMeta && typeof item.syncMeta === "object"
          ? { syncMeta: item.syncMeta }
          : {})
      }));
  }

  return {
    systemName: typeof source.systemName === "string"
      ? source.systemName
      : "雫月家",
    sharedTasks
  };
}

function safeSyncState(sync = {}) {
  const source = sync && typeof sync === "object" ? sync : {};

  return {
    tombstones: Array.isArray(source.tombstones) ? source.tombstones : [],
    conflicts: Array.isArray(source.conflicts) ? source.conflicts : []
  };
}

function validateEntries(entries) {
  const MAX_DOCUMENT_BYTES = 900 * 1024;
  const encoder = new TextEncoder();

  for (const entry of entries) {
    const serialized = JSON.stringify(entry.value);

    if (typeof serialized !== "string") {
      throw new Error("保存できない形式のデータがあります。");
    }

    const bytes = encoder.encode(serialized).length;

    if (bytes > MAX_DOCUMENT_BYTES) {
      throw new Error(
        `1件のデータが大きすぎます（${Math.ceil(bytes / 1024)} KiB）。アップロードを中止しました。`
      );
    }
  }
}

export async function checkCloudData() {
  const userRef = getUserRef();

  const syncSnapshot = await getDoc(doc(userRef, "sync", "main"));

  const legacyProfile = await getDoc(
    doc(userRef, "profile", "main")
  );

  const legacyCollections = await Promise.all(
    COLLECTIONS.map(name =>
      getDocs(collection(userRef, name))
    )
  );

  const legacyCount = legacyCollections.reduce(
    (total, snapshot) => total + snapshot.size,
    0
  );

  return {
    hasData:
      syncSnapshot.exists() ||
      legacyProfile.exists() ||
      legacyCount > 0,

    activeUploadId: syncSnapshot.exists()
      ? syncSnapshot.data().uploadId || null
      : null,

    legacyData:
      legacyProfile.exists() || legacyCount > 0
  };
}

export async function uploadInitialData(data) {
  const userRef = getUserRef();

  const status = await checkCloudData();

  if (status.hasData) {
    throw new Error(
      "クラウドに既存データがあります。上書きしません。"
    );
  }

  const uploadId = createUploadId();

  const snapshotRef = doc(
    userRef,
    "snapshots",
    uploadId
  );

  const entries = [];

  entries.push({
    ref: doc(snapshotRef, "profile", "main"),
    value: {
      settings: safeSettingsForSync(data.settings),
      sync: safeSyncState(data.sync),
      updatedAt: new Date().toISOString()
    }
  });

  for (const name of COLLECTIONS) {
    const items = Array.isArray(data[name])
      ? data[name]
      : [];

    for (const item of items) {
      if (!item.id) {
        throw new Error(
          `${name} にIDのないデータがあります。`
        );
      }

      entries.push({
        ref: doc(
          collection(snapshotRef, name),
          String(item.id)
        ),
        value: item
      });
    }
  }

  validateEntries(entries);

  const stagingRef = doc(
    userRef,
    "syncStaging",
    uploadId
  );

  await setDoc(stagingRef, {
    status: "uploading",
    total: entries.length,
    createdAt: new Date().toISOString()
  });

  try {
    for (
      let i = 0;
      i < entries.length;
      i += CHUNK_SIZE
    ) {
      const batch = writeBatch(db);
      const chunk = entries.slice(i, i + CHUNK_SIZE);

      for (const entry of chunk) {
        batch.set(entry.ref, entry.value);
      }

      await batch.commit();

      await setDoc(stagingRef, {
        status: "uploading",
        total: entries.length,
        completed: Math.min(
          i + chunk.length,
          entries.length
        ),
        createdAt: new Date().toISOString()
      });
    }

    await setDoc(stagingRef, {
      status: "completed",
      total: entries.length,
      completedAt: new Date().toISOString()
    });

    await setDoc(
      doc(userRef, "sync", "main"),
      {
        status: "ready",
        uploadId,
        updatedAt: new Date().toISOString()
      }
    );

    return true;

  } catch (error) {
    await setDoc(stagingRef, {
      status: "failed",
      total: entries.length,
      error: String(error.message || error),
      failedAt: new Date().toISOString()
    }).catch(() => {});

    throw error;
  }
}

export async function downloadCloudData() {
  const userRef = getUserRef();

  const syncSnapshot = await getDoc(
    doc(userRef, "sync", "main")
  );

  if (
    !syncSnapshot.exists() ||
    syncSnapshot.data().status !== "ready" ||
    !syncSnapshot.data().uploadId
  ) {
    throw new Error(
      "同期可能なクラウドデータがありません。"
    );
  }

  const uploadId = syncSnapshot.data().uploadId;

  const snapshotRef = doc(
    userRef,
    "snapshots",
    uploadId
  );

  const profileSnapshot = await getDoc(
    doc(snapshotRef, "profile", "main")
  );

  if (!profileSnapshot.exists()) {
    throw new Error(
      "プロフィールデータがありません。"
    );
  }

  const profile = profileSnapshot.data();

  const result = {
    members: [],
    switches: [],
    notes: [],
    messages: [],
    meds: [],
    doses: [],
    settings: safeSettingsForSync(profile.settings),
    sync: safeSyncState(profile.sync)
  };

  for (const name of COLLECTIONS) {
    const snapshot = await getDocs(
      collection(snapshotRef, name)
    );

    result[name] = snapshot.docs.map(item => ({
      ...item.data(),
      id: item.id
    }));
  }

  return result;
}
