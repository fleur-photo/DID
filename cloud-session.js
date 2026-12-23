// ログイン後のクラウド接続の流れ（移行・取り込み・保存）をまとめたもの。
// 画面（index.html）からは window.memoriaCloud 経由で使う。

import {
  startCloud,
  stopCloud,
  waitCloud,
  cloudEntries,
  cloudDeleted,
  cloudMarker,
  cloudReady,
  cloudCacheUsable,
  toEntries,
  fromEntries,
  diffEntries,
  mergeNewest,
  tombstoneMap,
  writeEntries,
  claimMigration,
  finishMigration,
  updateMarker,
  readLegacyPointer,
  syncStatus
} from "./cloud-store.js";

import {
  upgradeProfileOptionData,
  migrateMemberProfile,
  legacyProfileOptionId
} from "./profile-option-ids.js";

const session = {
  open: false,
  uid: null,
  baseline: new Map(),
  local: null
};

function combine(...maps) {
  const result = new Map();
  for (const map of maps) {
    for (const [key, value] of map) {
      result.set(key, Math.max(result.get(key) ?? 0, value));
    }
  }
  return result;
}

// 性別・役割マスタの固定ID化（友達の作業の続き）。
// まだ固定IDになっていなければ全体を移行する。すでに移行済みなら、
// 2台目の端末などから来た未移行のプロフィールだけを固定IDに直す（マスタにない名前は追加する）。
// 失敗しても記録は失わないよう、元のまま返す。
function upgrade(data) {
  try {
    const settings = data.settings || {};

    if (settings.genderItems === undefined && settings.roleItems === undefined) {
      return upgradeProfileOptionData(data);
    }

    const genders = [...(settings.genderItems || [])];
    const roles = [...(settings.roleItems || [])];
    const ensure = (list, kind, name) => {
      if (typeof name !== "string" || !name.trim()) return;
      if (list.some(item => item.name === name && !item.archived)) return;
      list.push({
        id: legacyProfileOptionId(kind, name),
        name,
        order: list.length,
        archived: false
      });
    };

    const members = (data.members || []).map(member => {
      if (typeof member.genderId === "string" && Array.isArray(member.roleIds)) {
        return member;
      }
      ensure(genders, "gender", member.gender);
      const names = Array.isArray(member.roles)
        ? member.roles
        : member.role ? [member.role] : [];
      for (const name of names) ensure(roles, "role", name);
      return migrateMemberProfile(member, genders, roles);
    });

    return {
      ...data,
      members,
      settings: { ...settings, genderItems: genders, roleItems: roles }
    };
  } catch (error) {
    console.warn("性別・役割マスタの固定ID化を保留しました:", error);
    return data;
  }
}

// 移行を始める権利を取る。ほかの端末が移行中なら終わるのを待つ。
// 移行中の印が古いまま（途中で止まった）なら、cloud-store 側で引き継げるので、待つ間も取り直す。
async function acquireMigration(uid, info, timeout = 120000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    if (cloudMarker()?.status === "ready") return false;
    if (await claimMigration(uid, info)) return true;
    if (cloudMarker()?.status === "ready") return false;
    if (Date.now() > deadline) {
      throw new Error("別の端末でデータの移行中です。少し待ってからもう一度開いてください。");
    }
    await new Promise(resolve => setTimeout(resolve, 2000));
  }
}

function commit(before, after) {
  session.baseline = after;
  return writeEntries(session.uid, diffEntries(before, after));
}

// ログイン直後に呼ぶ。クラウドの内容を返す（必要なら移行・取り込みをしてから）。
// options:
//   localData       端末に残っている記録（旧バージョンで保存していたもの）
//   deviceImported  この端末の記録を取り込み済みか
//   offlineOk       以前にこの端末で読み込めたことがあり、オフラインでも開いてよいか
//   loadLegacy()    旧形式（snapshots）の最新データを返す関数
//   onRemote(data)  ほかの端末の変更が届いたときに呼ばれる
//   onStatus(s)     同期状態が変わったときに呼ばれる
export async function openSession(uid, options) {
  const {
    localData,
    deviceImported,
    offlineOk,
    loadLegacy,
    onRemote,
    onStatus
  } = options;

  session.open = false;
  session.uid = uid;
  session.local = localData;
  session.baseline = new Map();

  startCloud(uid, {
    onStatus,
    onChange: entries => {
      if (!session.open) return;
      session.baseline = new Map(entries);
      onRemote?.(fromEntries(entries, session.local));
    }
  });

  const online = typeof navigator === "undefined" || navigator.onLine !== false;
  // 旧形式の目印は、クラウドの読み込みを待つ間に並行して読んでおく（直列だと1往復ぶん遅くなる）。
  const legacyPointerRead = online ? readLegacyPointer(uid).catch(() => null) : null;
  // 起動を速くする: この端末で前に読み込めていて、取り込みも済んでいれば、
  // サーバーの返事を待たずに端末内の控え（Firestore のキャッシュ）で開く。
  // 新しい内容は、届きしだい onRemote で画面に入る（開いたあとに届いた分も同じ）。
  // 控えが使えない時（初回・控えが消えた・移行前）は、今までどおりサーバーを待つ。
  const quick = offlineOk && deviceImported;
  await waitCloud({ server: !quick && (online || !offlineOk) });
  if (quick && !cloudCacheUsable()) await waitCloud({ server: online });

  let steps = [];
  let marker = cloudMarker();
  let freshData = null; // 作ったばかりのアカウントで、すぐ開くために使う中身

  // 1. 初めて新形式を使うとき（または前回の移行が途中で止まったとき）:
  //    旧形式のクラウドデータ＋この端末の記録から作る。何度やり直しても同じ結果になる。
  if (!marker || marker.status !== "ready") {
    const legacyPointer = legacyPointerRead ? await legacyPointerRead : await readLegacyPointer(uid);
    // 作ったばかりのアカウント（クラウドに何もない・旧形式もない）は、移す物がない。
    // 「移行中」の印を取り合う手順と、サーバーの返事を待つのを省いて、すぐに開く。
    // 書き込みは端末内に先に入り、通信できしだい送られる（途中で閉じても、次に開いた時にやり直せる）。
    const fresh = !marker && !legacyPointer && cloudEntries().size === 0;
    const claimed = fresh || await acquireMigration(uid, {
      migratedFromUploadId: legacyPointer?.uploadId || null
    });

    if (fresh) {
      const merged = upgrade(mergeNewest(fromEntries(cloudEntries()), localData, tombstoneMap(localData?.sync)));
      Promise.all([
        commit(new Map(cloudEntries()), toEntries(merged)),
        finishMigration(uid, { migratedFromUploadId: null, legacyImportedUploadId: null })
      ]).catch(error => console.warn("新しいアカウントの準備をクラウドへ送れませんでした:", error));
      freshData = merged;
      steps.push("migrated");
      marker = { status: "ready", legacyImportedUploadId: null };
    } else if (claimed) {
      const legacyData = legacyPointer ? await loadLegacy() : null;
      const base = legacyData || fromEntries(cloudEntries());
      let merged = mergeNewest(
        base,
        localData,
        combine(tombstoneMap(localData?.sync), tombstoneMap(legacyData?.sync))
      );
      merged = upgrade(merged);

      await commit(new Map(cloudEntries()), toEntries(merged));
      await finishMigration(uid, {
        legacyImportedUploadId: legacyPointer?.uploadId || null
      });
      steps.push("migrated");
      marker = { status: "ready", legacyImportedUploadId: legacyPointer?.uploadId || null };
    } else {
      marker = cloudMarker();
    }
  }

  // 作ったばかりのアカウントは、送ったばかりの中身がまだクラウドの控えに届いていないことがあるので、
  // 送った中身そのものを基準にする（届く前に読み直すと、同じ物を二重に書いたり、中身が空に見えたりする）。
  session.baseline = freshData ? session.baseline : new Map(cloudEntries());
  let current = freshData || fromEntries(cloudEntries(), localData);

  // 2. この端末に残っていた記録を、1回だけ取り込む（新しい方を残す）。
  if (!deviceImported && !steps.includes("migrated") && localData) {
    let merged = mergeNewest(
      current,
      localData,
      combine(cloudDeleted(), tombstoneMap(localData.sync))
    );
    merged = upgrade(merged);
    await commit(session.baseline, toEntries(merged));
    current = merged;
    steps.push("device-imported");
  }

  session.open = true;
  session.local = current;
  // 3. まだ古いアプリを使っている端末が旧形式に書いた分を取り込む。
  //    端末内の控えで開いた時は、起動を待たせないよう、開いたあとで行う。
  if (online && quick) {
    importLegacy(uid, marker, loadLegacy, { later: true, onRemote }).catch(error =>
      console.warn("旧形式の確認をあとで行えませんでした:", error));
  } else if (online && !steps.includes("migrated") && await importLegacy(uid, marker, loadLegacy)) {
    current = session.local;
    steps.push("legacy-imported");
  }
  return { data: current, steps };
}

async function importLegacy(uid, marker, loadLegacy, { later = false, onRemote } = {}) {
  // 端末内の控えで開いた場合は、サーバーの最新を受け取ってから比べる。
  if (later) await waitCloud({ server: true }).catch(() => {});
  if (!session.open || session.uid !== uid) return false;
  const legacyPointer = await readLegacyPointer(uid).catch(() => null);
  const latestMarker = cloudMarker() || marker;
  if (
    !legacyPointer?.uploadId ||
    legacyPointer.uploadId === latestMarker?.legacyImportedUploadId
  ) return false;
  const legacyData = await loadLegacy();
  if (!session.open || session.uid !== uid) return false;
  const current = session.local;
  const merged = upgrade(mergeNewest(
    current,
    legacyData,
    combine(cloudDeleted(), tombstoneMap(legacyData?.sync))
  ));
  await commit(session.baseline, toEntries(merged));
  await updateMarker(uid, { legacyImportedUploadId: legacyPointer.uploadId });
  session.local = merged;
  if (later) onRemote?.(merged);
  return true;
}

// 記録を変えたら毎回呼ぶ。変わった分だけを、すぐにクラウドへ書く。
// 同期的に差分を計算するので、呼んだ時点の内容が保存される。
export function saveData(data) {
  if (!session.open || !session.uid || !cloudReady()) return Promise.resolve(0);
  session.local = data;
  return commit(session.baseline, toEntries(data));
}

export function closeSession() {
  stopCloud();
  session.open = false;
  session.uid = null;
  session.baseline = new Map();
  session.local = null;
}

export { syncStatus };
