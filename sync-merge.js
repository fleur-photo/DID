// 【旧形式専用】
// 旧方式の「2台のデータを突き合わせて競合を作る」処理。今の即時保存方式では使っていない
// （旧形式の読み込みの検証で一部の関数が呼ばれるだけ）。新しい機能をここに足さないこと。
import {
  validateProfileOptionItems,
  activeProfileOptionItems,
  applyProfileOptionIds,
  hasFixedProfileOptions,
  upgradeProfileOptionData
} from "./profile-option-ids.js";

const COLLECTIONS = [
  "members",
  "switches",
  "notes",
  "messages",
  "meds",
  "doses"
];

const TASK_GROUPS = ["must", "please", "care"];

function stableStringify(value) {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`;
  }

  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map(
      key => `${JSON.stringify(key)}:${stableStringify(value[key])}`
    ).join(",")}}`;
  }

  return JSON.stringify(value);
}

function recordContent(record) {
  const { syncMeta, ...content } = record;
  return content;
}

function compareRecordContent(left, right) {
  return stableStringify(recordContent(left)) ===
    stableStringify(recordContent(right));
}

function newerSyncMeta(left, right) {
  const a = left?.syncMeta || {};
  const b = right?.syncMeta || {};

  const timeA = Date.parse(a.updatedAt || "") || 0;
  const timeB = Date.parse(b.updatedAt || "") || 0;

  return timeB > timeA ? right : left;
}

function validRecords(records, label) {
  if (!Array.isArray(records)) {
    throw new Error(`${label} の形式が正しくありません。`);
  }

  const ids = new Set();

  for (const record of records) {
    if (
      !record ||
      typeof record !== "object" ||
      Array.isArray(record) ||
      typeof record.id !== "string" ||
      !record.id
    ) {
      throw new Error(`${label} にIDのない記録があります。`);
    }

    if (ids.has(record.id)) {
      throw new Error(`${label} に同じIDが重複しています。`);
    }

    ids.add(record.id);
  }

  return records;
}


export function validateSwitchMethodItems(items){
  if(items === undefined)return;

  validRecords(items,"switchMethodItems");

  for(const item of items){
    if(
      typeof item.name !== "string" ||
      !item.name.trim() ||
      !Number.isSafeInteger(item.order) ||
      item.order < 0 ||
      typeof item.archived !== "boolean" ||
      (item.syncMeta !== undefined &&
       (!item.syncMeta ||
        typeof item.syncMeta !== "object" ||
        Array.isArray(item.syncMeta)))
    ){
      throw new Error("交代方法の形式が正しくありません。");
    }
  }
}

export function validateRouletteHistory(items){
  if(items === undefined)return;

  validRecords(items,"rouletteHistory");

  const statuses=[
    "pending",
    "recorded",
    "cancelled",
    "expired",
    "replaced"
  ];

  const validTime=value=>
    Number.isSafeInteger(value)&&
    value>=0&&
    Number.isFinite(new Date(value).getTime());

  for(const item of items){
    if(
      typeof item.memberId!=="string"||
      !item.memberId.trim()||
      typeof item.callerId!=="string"||
      !statuses.includes(item.status)||
      !validTime(item.createdAt)||
      !validTime(item.expiresAt)||
      item.expiresAt<=item.createdAt||
      (item.rolledAt!==undefined&&
       !validTime(item.rolledAt))||
      (item.statusChangedAt!==undefined&&
       !validTime(item.statusChangedAt))||
      (item.candidateCount!==undefined&&
       (!Number.isSafeInteger(item.candidateCount)||
        item.candidateCount<1))||
      (item.memberName!==undefined&&
       typeof item.memberName!=="string")||
      (item.callerName!==undefined&&
       typeof item.callerName!=="string")||
      (item.switchId!==undefined&&
       typeof item.switchId!=="string")||
      (item.syncMeta!==undefined&&
       (!item.syncMeta||
        typeof item.syncMeta!=="object"||
        Array.isArray(item.syncMeta)))
    ){
      throw new Error(
        "ルーレット履歴の形式が正しくありません。"
      );
    }
  }
}

export function validatePendingCall(pending){
  if(pending===undefined||pending===null)return;

  if(
    typeof pending!=="object"||
    Array.isArray(pending)
  ){
    throw new Error(
      "呼び出し待ちの形式が正しくありません。"
    );
  }

  validateRouletteHistory([
    {...pending,status:"pending"}
  ]);
}

export function normalizeRouletteSettings(
 settings,
 members,
 tombstones=[],
 now=Date.now()
){
 validateRouletteHistory(settings.rouletteHistory);
 validatePendingCall(settings.pendingCall);

 const result={...settings};

 if(
  settings.rouletteHistory===undefined&&
  settings.pendingCall===undefined
 ){
  return result;
 }

 const deletedIds=new Set(
  tombstones
   .filter(t=>t.collection==="rouletteHistory")
   .map(t=>t.id)
 );

 const memberIds=new Set(
  members.map(member=>member.id)
 );

 const memberNames=new Map(
  members.map(member=>[member.id,member.name])
 );

 let records=(settings.rouletteHistory??[])
  .filter(record=>!deletedIds.has(record.id))
  .map(record=>({...record}));

 const pending=settings.pendingCall;

 if(
  pending&&
  !deletedIds.has(pending.id)&&
  !records.some(record=>record.id===pending.id)
 ){
  records.push({
   ...pending,
   status:"pending",
   memberName:memberNames.get(pending.memberId)||"不明",
   callerName:pending.callerName||
    memberNames.get(pending.callerId)||"不明"
  });
 }

 const latest=records.slice().sort((a,b)=>
  b.createdAt-a.createdAt||
  String(b.id).localeCompare(String(a.id))
 )[0];

 records=records.map(record=>{
  if(record.status!=="pending")return record;

  let status="pending";

  if(record.expiresAt<=now){
   status="expired";
  }else if(!memberIds.has(record.memberId)){
   status="cancelled";
  }else if(
   record.id!==latest?.id||
   record.id!==pending?.id
  ){
   status="replaced";
  }

  if(status==="pending")return record;

  return {
   ...record,
   status,
   statusChangedAt:now
  };
 });

 const active=records.find(record=>
  record.id===pending?.id&&
  record.status==="pending"
 );

 result.rouletteHistory=records;
 result.pendingCall=active?{...active}:null;

 return result;
}

export function chooseRouletteRecord(left, right, switches=[]){
  validateRouletteHistory([left]);
  validateRouletteHistory([right]);

  if(left.id!==right.id){
    throw new Error("異なるルーレット履歴は比較できません。");
  }

  const switchIds=new Set(switches.map(item=>item.id));

  function priority(record){
    if(
      record.status==="recorded"&&
      record.switchId&&
      switchIds.has(record.switchId)
    ){
      return 3;
    }

    if(record.status==="recorded")return 2;
    if(record.status!=="pending")return 1;

    return 0;
  }

  function compare(a,b){
    return (
      priority(a)-priority(b)||
      (a.statusChangedAt??a.createdAt)-
        (b.statusChangedAt??b.createdAt)||
      (Number(a.syncMeta?.revision)||0)-
        (Number(b.syncMeta?.revision)||0)||
      (Date.parse(a.syncMeta?.updatedAt)||0)-
        (Date.parse(b.syncMeta?.updatedAt)||0)||
      stableStringify(a).localeCompare(stableStringify(b))
    );
  }

  return {...(compare(left,right)>=0?left:right)};
}

export function enrichRouletteTombstones(
  tombstones=[],
  ...histories
){
  const deletedIds=new Set(
    tombstones
      .filter(item=>item.collection==="rouletteHistory")
      .map(item=>item.id)
  );

  const confirmedTimes=new Map();

  for(const history of histories){
    validateRouletteHistory(history);

    for(const record of history){
      if(!deletedIds.has(record.id))continue;

      if(
        confirmedTimes.has(record.id)&&
        confirmedTimes.get(record.id)!==record.createdAt
      ){
        throw new Error(
          "同じルーレット履歴の確定日時が一致しません。"
        );
      }

      confirmedTimes.set(record.id,record.createdAt);
    }
  }

  return tombstones.map(item=>{
    if(
      item.collection!=="rouletteHistory"||
      !confirmedTimes.has(item.id)
    ){
      return {...item};
    }

    const createdAt=confirmedTimes.get(item.id);

    if(
      item.rouletteCreatedAt!==undefined&&
      item.rouletteCreatedAt!==createdAt
    ){
      throw new Error(
        "ルーレット履歴と削除記録の確定日時が一致しません。"
      );
    }

    return {
      ...item,
      rouletteCreatedAt:createdAt
    };
  });
}

export function mergeRouletteHistory(
  left=[],
  right=[],
  tombstones=[],
  switches=[]
){
  validateRouletteHistory(left);
  validateRouletteHistory(right);

  const deletedIds=new Set(
    tombstones
      .filter(item=>item.collection==="rouletteHistory")
      .map(item=>item.id)
  );

  const records=new Map();

  for(const record of [...left,...right]){
    if(deletedIds.has(record.id))continue;

    const existing=records.get(record.id);

    records.set(
      record.id,
      existing
        ?chooseRouletteRecord(existing,record,switches)
        :{...record}
    );
  }

  return [...records.values()].sort((a,b)=>
    b.createdAt-a.createdAt||
    String(b.id).localeCompare(String(a.id))
  );
}

function stampMergedRouletteRecord(
  record,
  status,
  changedAt
){
  const previous=record.syncMeta||{};

  const previousUpdatedAt=Date.parse(
    previous.updatedAt||""
  );

  const updatedAt=Math.max(
    record.createdAt,
    changedAt,
    Number.isFinite(previousUpdatedAt)
      ?previousUpdatedAt
      :0
  );

  const revision=
    Number.isSafeInteger(previous.revision)&&
    previous.revision>=0
      ?previous.revision
      :0;

  if(revision>=Number.MAX_SAFE_INTEGER){
    throw new Error(
      "ルーレット履歴の更新回数が上限に達しました。"
    );
  }

  return {
    ...record,
    status,
    statusChangedAt:changedAt,
    syncMeta:{
      version:1,
      createdAt:previous.createdAt||
        new Date(record.createdAt).toISOString(),
      updatedAt:new Date(updatedAt).toISOString(),
      deviceId:"system-sync",
      revision:revision+1
    }
  };
}

export function normalizeMergedRouletteHistory(
  history,
  members,
  now=Date.now(),
  tombstones=[]
){
  validateRouletteHistory(history);

  const memberIds=new Set(
    members.map(member=>member.id)
  );

  const sorted=history.slice().sort((a,b)=>
    b.createdAt-a.createdAt||
    String(b.id).localeCompare(String(a.id))
  );

  const deletedHistory=tombstones
    .filter(item=>
      item.collection==="rouletteHistory"
    );

  const deletedIds=new Set(
    deletedHistory.map(item=>item.id)
  );

  const deletedResults=deletedHistory
    .filter(item=>
      Number.isSafeInteger(item.rouletteCreatedAt)&&
      item.rouletteCreatedAt>=0&&
      Number.isFinite(
        new Date(item.rouletteCreatedAt).getTime()
      )
    )
    .map(item=>({
      id:item.id,
      createdAt:item.rouletteCreatedAt
    }));

  const latest=[
    ...sorted,
    ...deletedResults
  ].sort((a,b)=>
    b.createdAt-a.createdAt||
    String(b.id).localeCompare(String(a.id))
  )[0];

  const records=sorted
    .filter(record=>!deletedIds.has(record.id))
    .map(record=>{
    if(record.status!=="pending"){
      return {...record};
    }

    let status="pending";
    let changedAt=now;

    if(record.id!==latest?.id){
      status="replaced";
      changedAt=latest.createdAt;
    }else if(record.expiresAt<=now){
      status="expired";
      changedAt=record.expiresAt;
    }else if(!memberIds.has(record.memberId)){
      status="cancelled";

      const deletionTimes=tombstones
        .filter(item=>
          item.collection==="members"&&
          item.id===record.memberId
        )
        .map(item=>Date.parse(item.deletedAt))
        .filter(value=>Number.isFinite(value));

      if(deletionTimes.length){
        changedAt=Math.max(
          record.createdAt,
          ...deletionTimes
        );
      }
    }

    if(status==="pending"){
      return {...record};
    }

    return stampMergedRouletteRecord(
      record,
      status,
      changedAt
    );
  });

  const active=records.find(
    record=>record.status==="pending"
  );

  return {
    rouletteHistory:records,
    pendingCall:active?{...active}:null
  };
}

function validateDeviceData(device, label) {
  if (
    !device ||
    typeof device !== "object" ||
    Array.isArray(device)
  ) {
    throw new Error(`${label} の端末データが正しくありません。`);
  }

  for (const name of COLLECTIONS) {
    validRecords(device[name], `${label}.${name}`);
  }

  if (
    !device.settings ||
    typeof device.settings !== "object" ||
    Array.isArray(device.settings) ||
    typeof device.settings.systemName !== "string" ||
    !device.settings.sharedTasks ||
    typeof device.settings.sharedTasks !== "object" ||
    Array.isArray(device.settings.sharedTasks)
  ) {
    throw new Error(`${label} の設定情報が正しくありません。`);
  }

  for (const group of TASK_GROUPS) {
    validRecords(
      device.settings.sharedTasks[group],
      `${label}.sharedTasks.${group}`
    );
  }

  if (
    !device.sync ||
    typeof device.sync !== "object" ||
    Array.isArray(device.sync) ||
    !Array.isArray(device.sync.tombstones) ||
    !Array.isArray(device.sync.conflicts)
  ) {
    throw new Error(`${label} の同期情報が正しくありません。`);
  }

  validateSwitchMethodItems(device.settings.switchMethodItems);

  if (device.settings.genderItems !== undefined) {
    validateProfileOptionItems(
      device.settings.genderItems, "gender"
    );
  }

  if (device.settings.roleItems !== undefined) {
    validateProfileOptionItems(
      device.settings.roleItems, "role"
    );
  }

  validateRouletteHistory(device.settings.rouletteHistory);
  validatePendingCall(device.settings.pendingCall);

  return { ...device, sync: validSyncState(device.sync) };
}

function validSyncState(sync = {}) {
  if (!sync || typeof sync !== "object" || Array.isArray(sync)) {
    throw new Error("同期情報の形式が正しくありません。");
  }

  const tombstones = sync.tombstones ?? [];
  const conflicts = sync.conflicts ?? [];

  if (!Array.isArray(tombstones) || !Array.isArray(conflicts)) {
    throw new Error("削除記録または競合記録の形式が正しくありません。");
  }

  return { tombstones, conflicts };
}

function mergeTombstones(...groups) {
  const result = new Map();

  for (const item of groups.flat()) {
    if (
      !item ||
      ![
        ...COLLECTIONS,
        "sharedTasks.must",
        "sharedTasks.please",
        "sharedTasks.care",
    "abilityItems",
    "switchMethodItems",
    "genderItems",
    "roleItems",
    "rouletteHistory",
    "connections"
      ].includes(item.collection) ||
      typeof item.id !== "string" ||
      !item.id ||
      typeof item.deletedAt !== "string" ||
      !Number.isFinite(Date.parse(item.deletedAt))
    ) {
      throw new Error("形式が正しくない削除記録があります。");
    }

    const key = `${item.collection}\u0000${item.id}`;
    const old = result.get(key);

    if (
      item.collection === "rouletteHistory" &&
      item.rouletteCreatedAt !== undefined &&
      (
        !Number.isSafeInteger(item.rouletteCreatedAt) ||
        item.rouletteCreatedAt < 0 ||
        !Number.isFinite(
          new Date(item.rouletteCreatedAt).getTime()
        )
      )
    ) {
      throw new Error(
        "ルーレットの削除記録の確定日時が正しくありません。"
      );
    }

    const selected =
      !old || item.deletedAt > old.deletedAt
        ? { ...item }
        : { ...old };

    if (item.collection === "rouletteHistory") {
      const times = [
        old?.rouletteCreatedAt,
        item.rouletteCreatedAt
      ].filter(value => value !== undefined);

      if (new Set(times).size > 1) {
        throw new Error(
          "同じルーレット削除記録の確定日時が一致しません。"
        );
      }

      if (times.length) {
        selected.rouletteCreatedAt = times[0];
      }
    }

    result.set(key, selected);
  }

  return [...result.values()];
}

function mergeConflicts(...groups) {
  const result = new Map();

  const allowedCollections = [
    ...COLLECTIONS,
    "sharedTasks.must",
    "sharedTasks.please",
    "sharedTasks.care",
    "abilityItems",
    "switchMethodItems",
    "genderItems",
    "roleItems",
    "rouletteHistory",
    "connections"
  ];

  for (const item of groups.flat()) {
    if (
      !item ||
      typeof item !== "object" ||
      Array.isArray(item) ||
      typeof item.id !== "string" ||
      !item.id.trim() ||
      !allowedCollections.includes(item.collection) ||
      typeof item.recordId !== "string" ||
      !item.recordId.trim() ||
      !Array.isArray(item.versions) ||
      item.versions.length !== 2 ||
      typeof item.status !== "string" ||
      !["unresolved", "resolved"].includes(item.status) ||
      typeof item.detectedAt !== "string" ||
      !Number.isFinite(Date.parse(item.detectedAt))
    ) {
      throw new Error("形式が正しくない競合記録があります。");
    }

    const [left, right] = item.versions;

    for (const version of item.versions) {
      if (
        !version ||
        typeof version !== "object" ||
        Array.isArray(version) ||
        typeof version.id !== "string" ||
        version.id !== item.recordId
      ) {
        throw new Error("競合記録のバージョンが正しくありません。");
      }
    }

    if (compareRecordContent(left, right)) {
      throw new Error("内容が同じ記録を競合として扱うことはできません。");
    }

    let resolution = null;

    if (item.resolution !== undefined && item.resolution !== null) {
      const record = item.resolution.record;

      if (
        !record ||
        typeof record !== "object" ||
        Array.isArray(record) ||
        record.id !== item.recordId ||
        !item.resolution.selectedAt ||
        !Number.isFinite(Date.parse(item.resolution.selectedAt)) ||
        !item.versions.some(version =>
          compareRecordContent(version, record)
        )
      ) {
        throw new Error("競合の解決情報が正しくありません。");
      }

      resolution = {
        ...item.resolution,
        record: { ...record }
      };
    }

    const versions = item.versions
      .map(version => ({ ...version }))
      .sort((a, b) =>
        stableStringify(a).localeCompare(stableStringify(b))
      );

    const previous = result.get(item.id);

    if (previous) {
      if (
        previous.collection !== item.collection ||
        previous.recordId !== item.recordId ||
        stableStringify(previous.versions) !== stableStringify(versions)
      ) {
        throw new Error("同じIDに異なる競合記録があります。");
      }

      if (
        previous.resolution &&
        resolution &&
        !compareRecordContent(
          previous.resolution.record,
          resolution.record
        )
      ) {
        throw new Error("同じ競合に異なる解決結果があります。");
      }

      result.set(item.id, {
        ...previous,
        status:
          previous.status === "resolved" || item.status === "resolved"
            ? "resolved"
            : "unresolved",
        resolution: previous.resolution || resolution,
        detectedAt:
          Date.parse(previous.detectedAt) <= Date.parse(item.detectedAt)
            ? previous.detectedAt
            : item.detectedAt
      });
      continue;
    }

    result.set(item.id, {
      ...item,
      versions,
      ...(resolution ? { resolution } : {})
    });
  }

  return [...result.values()];
}

export function validateSyncData(sync) {
  if (
    !sync ||
    typeof sync !== "object" ||
    Array.isArray(sync) ||
    !Array.isArray(sync.tombstones) ||
    !Array.isArray(sync.conflicts)
  ) {
    throw new Error("同期情報の形式が正しくありません。");
  }

  const state = validSyncState(sync);

  return {
    tombstones: mergeTombstones(state.tombstones),
    conflicts: mergeConflicts(state.conflicts)
  };
}

function hashConflict(value) {
  let hash1 = 2166136261;
  let hash2 = 5381;

  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    hash1 = Math.imul(hash1 ^ code, 16777619);
    hash2 = Math.imul(hash2, 33) ^ code;
  }

  return `${(hash1 >>> 0).toString(36)}${(hash2 >>> 0).toString(36)}`;
}


function medicationDoseDescendsFrom(newer, older) {
  if (
    !newer.groupId ||
    newer.groupId !== older.groupId ||
    newer.id !== older.id ||
    newer.status !== "服用した" ||
    older.status !== "服用した" ||
    !newer.doseEditId ||
    !Array.isArray(newer.doseEditHistory)
  ) {
    return false;
  }

  const content = record => {
    const {
      syncMeta,
      when,
      doseEditId,
      doseEditHistory,
      ...rest
    } = record;
    return rest;
  };

  if (
    stableStringify(content(newer)) !==
    stableStringify(content(older))
  ) {
    return false;
  }

  return newer.doseEditHistory.some(item =>
    item &&
    item.editId === (older.doseEditId || "") &&
    item.when === older.when &&
    item.revision === Number(older.syncMeta?.revision || 0) &&
    item.deviceId === (older.syncMeta?.deviceId || "") &&
    item.updatedAt === (older.syncMeta?.updatedAt || "")
  );
}


function mergeEquivalentMedicationDoses(a, b) {
  if (
    !a.groupId ||
    a.groupId !== b.groupId ||
    a.status !== "服用した" ||
    b.status !== "服用した" ||
    a.when !== b.when ||
    !a.doseEditId ||
    !b.doseEditId ||
    !Array.isArray(a.doseEditHistory) ||
    !Array.isArray(b.doseEditHistory)
  ) {
    return null;
  }

  const content = record => {
    const {
      syncMeta,
      doseEditId,
      doseEditHistory,
      ...rest
    } = record;
    return rest;
  };

  if (
    stableStringify(content(a)) !==
    stableStringify(content(b))
  ) {
    return null;
  }

  const version = r => ({
    editId: r.doseEditId || "",
    when: r.when,
    revision: Number(r.syncMeta?.revision || 0),
    deviceId: r.syncMeta?.deviceId || "",
    updatedAt: r.syncMeta?.updatedAt || ""
  });

  const chosen = a.doseEditId > b.doseEditId
    ? a
    : b.doseEditId > a.doseEditId
      ? b
      : stableStringify(a.syncMeta) >=
        stableStringify(b.syncMeta) ? a : b;

  const currentKey = stableStringify(version(chosen));

  const history = new Map();

  for (const item of [
    ...a.doseEditHistory,
    ...b.doseEditHistory,
    version(a),
    version(b)
  ]) {
    const key = stableStringify(item);

    if (key !== currentKey) {
      history.set(key, item);
    }
  }

  return {
    ...chosen,
    doseEditHistory: [...history.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([, value]) => value)
  };
}


function medicationOrderDescendsFrom(newer, older) {
  const isMedication = r =>
    !r.kind || r.kind === "medication";

  if (
    !isMedication(newer) ||
    !isMedication(older) ||
    newer.id !== older.id ||
    !newer.orderEditId ||
    !Array.isArray(newer.orderEditHistory)
  ) return false;

  const content = record => {
    const {
      syncMeta,
      order,
      orderEditId,
      orderEditHistory,
      ...rest
    } = record;
    return rest;
  };

  if (
    stableStringify(content(newer)) !==
    stableStringify(content(older))
  ) return false;

  return newer.orderEditHistory.some(item =>
    item &&
    item.editId === (older.orderEditId || "") &&
    item.order === (older.order ?? null) &&
    item.revision === Number(older.syncMeta?.revision || 0) &&
    item.deviceId === (older.syncMeta?.deviceId || "") &&
    item.updatedAt === (older.syncMeta?.updatedAt || "")
  );
}

function mergeCollection(name, left, right, tombstones, conflicts) {
  const deleted = new Set(
    tombstones
      .filter(item => item.collection === name)
      .map(item => item.id)
  );

  const resolvedRecords = new Map();

  for (const item of conflicts) {
    if (
      item.collection !== name ||
      item.status !== "resolved" ||
      !item.resolution?.record ||
      item.resolution.record.id !== item.recordId
    ) {
      continue;
    }

    const candidate = item.resolution;
    const previous = resolvedRecords.get(item.recordId);

    if (!previous) {
      resolvedRecords.set(item.recordId, candidate);
      continue;
    }

    const candidateRevision =
      Number(candidate.record.syncMeta?.revision || 0);
    const previousRevision =
      Number(previous.record.syncMeta?.revision || 0);

    const candidateTime = Date.parse(candidate.selectedAt) || 0;
    const previousTime = Date.parse(previous.selectedAt) || 0;

    if (
      candidateRevision > previousRevision ||
      (
        candidateRevision === previousRevision &&
        candidateTime > previousTime
      )
    ) {
      resolvedRecords.set(item.recordId, candidate);
    }
  }

  const leftRecords = validRecords(left, `${name}（端末A）`);
  const rightRecords = validRecords(right, `${name}（端末B）`);

  const records = new Map();

  for (const record of [...leftRecords, ...rightRecords]) {
    if (deleted.has(record.id)) {
      continue;
    }

    const resolution = resolvedRecords.get(record.id);

    if (resolution) {
      const resolvedAt = Math.max(
        Date.parse(resolution.selectedAt || "") || 0,
        Date.parse(resolution.record.syncMeta?.updatedAt || "") || 0
      );

      const updatedAt =
        Date.parse(record.syncMeta?.updatedAt || "") || 0;

      const revision =
        Number(record.syncMeta?.revision || 0);

      const resolvedRevision =
        Number(resolution.record.syncMeta?.revision || 0);

      const knownVersion = conflicts.some(item =>
        item.collection === name &&
        item.recordId === record.id &&
        item.status === "resolved" &&
        (
          item.versions.some(version =>
            stableStringify(version) === stableStringify(record)
          ) ||
          stableStringify(item.resolution?.record) ===
            stableStringify(record)
        )
      );

      if (
        updatedAt <= resolvedAt &&
        revision <= resolvedRevision &&
        knownVersion
      ) {
        continue;
      }
    }

    const existing = records.get(record.id);

    if (!existing) {
      records.set(record.id, { ...record });
      continue;
    }

    if (name === "meds") {
      const recordIsNewer =
        medicationOrderDescendsFrom(record, existing);

      const existingIsNewer =
        medicationOrderDescendsFrom(existing, record);

      if (recordIsNewer !== existingIsNewer) {
        records.set(record.id, {
          ...(recordIsNewer ? record : existing)
        });
        continue;
      }
    }

    if (name === "doses") {
      const equivalent =
        mergeEquivalentMedicationDoses(existing, record);

      if (equivalent) {
        records.set(record.id, equivalent);
        continue;
      }

      const recordIsNewer =
        medicationDoseDescendsFrom(record, existing);

      const existingIsNewer =
        medicationDoseDescendsFrom(existing, record);

      if (recordIsNewer !== existingIsNewer) {
        records.set(record.id, {
          ...(recordIsNewer ? record : existing)
        });
        continue;
      }
    }

    if (compareRecordContent(existing, record)) {
      records.set(
        record.id,
        { ...newerSyncMeta(existing, record) }
      );
      continue;
    }

    if (
      (["abilityItems", "switchMethodItems", "genderItems", "roleItems"].includes(name)) &&
      existing.archived !== record.archived &&
      (existing.archived === true || record.archived === true)
    ) {
      records.set(record.id, {
        ...(record.archived === true ? record : existing)
      });
    }

    const versionsKey = [
      stableStringify(existing),
      stableStringify(record)
    ].sort().join("\\u0000");
    const conflictId = `${name}:${record.id}:${hashConflict(versionsKey)}`;

    conflicts.push({
      id: conflictId,
      collection: name,
      recordId: record.id,
      versions: [
        { ...existing },
        { ...record }
      ],
      status: "unresolved",
      detectedAt: new Date().toISOString()
    });
  }

  for (const [id, resolution] of resolvedRecords) {
    if (!deleted.has(id) && !records.has(id)) {
      records.set(id, { ...resolution.record });
    }
  }

  return [...records.values()];
}

function mergeTaskGroups(leftSettings, rightSettings, tombstones, conflicts) {
  const result = {};
  const settingsA = leftSettings || {};
  const settingsB = rightSettings || {};

  for (const group of TASK_GROUPS) {
    result[group] = mergeCollection(
      `sharedTasks.${group}`,
      settingsA.sharedTasks?.[group] || [],
      settingsB.sharedTasks?.[group] || [],
      tombstones,
      conflicts
    );
  }

  return result;
}

export function mergeProfileOptions(...groups) {
  const defaults = {
    genders: ["女性", "男性", "無性", "中性", "未登録"],
    roles: []
  };

  const result = {};

  for (const key of ["genders", "roles"]) {
    const values = [...defaults[key]];
    const changes = new Map();
    let latestOrder;

    for (const group of groups) {
      if (group === undefined) continue;

      if (!group || typeof group !== "object" || Array.isArray(group)) {
        throw new Error("プロフィール選択肢の形式が正しくありません。");
      }

      const list = group[key] ?? defaults[key];

      if (!Array.isArray(list) ||
          list.some(v => typeof v !== "string" || !v.trim())) {
        throw new Error("プロフィール選択肢に不正な値があります。");
      }

      values.push(...list);

      const order = group.order?.[key];

      if (order !== undefined) {
        if (!order ||
            !Array.isArray(order.values) ||
            order.values.some(v =>
              typeof v !== "string" || !v.trim()
            ) ||
            typeof order.updatedAt !== "string" ||
            !Number.isFinite(Date.parse(order.updatedAt))) {
          throw new Error("選択肢の並び順が正しくありません。");
        }

        if (!latestOrder ||
            Date.parse(order.updatedAt) >
              Date.parse(latestOrder.updatedAt) ||
            (Date.parse(order.updatedAt) ===
              Date.parse(latestOrder.updatedAt) &&
             JSON.stringify(order.values) >
              JSON.stringify(latestOrder.values))) {
          latestOrder = {
            values: [...order.values],
            updatedAt: order.updatedAt
          };
        }
      }

      const history = group.changes?.[key] ?? [];

      if (!Array.isArray(history)) {
        throw new Error("選択肢の変更履歴が正しくありません。");
      }

      for (const item of history) {
        if (!item ||
            typeof item.from !== "string" ||
            !item.from.trim() ||
            !(item.to === null ||
              (typeof item.to === "string" && item.to.trim())) ||
            typeof item.updatedAt !== "string" ||
            !Number.isFinite(Date.parse(item.updatedAt))) {
          throw new Error("選択肢の変更記録が正しくありません。");
        }

        const old = changes.get(item.from);

        if (old && old.to !== item.to) {
          throw new Error(
            "プロフィール選択肢の変更が競合しています: " + item.from
          );
        }

        if (!old ||
            Date.parse(item.updatedAt) > Date.parse(old.updatedAt) ||
            (Date.parse(item.updatedAt) === Date.parse(old.updatedAt) &&
             JSON.stringify(item.to) > JSON.stringify(old.to))) {
          changes.set(item.from, {
            from: item.from,
            to: item.to,
            updatedAt: item.updatedAt
          });
        }
      }
    }

    const resolve = value => {
      const seen = new Set();

      while (changes.has(value)) {
        if (seen.has(value)) {
          throw new Error(
            "プロフィール選択肢の名前変更が循環しています。"
          );
        }
        seen.add(value);
        value = changes.get(value).to;
        if (value === null) return null;
      }

      return value;
    };

    result[key] = [...new Set(
      [...values, ...changes.keys()]
        .map(resolve)
        .filter(value => value !== null)
    )];

    if (latestOrder) {
      const available = new Set(result[key]);

      const ordered = [...new Set(
        latestOrder.values
          .map(resolve)
          .filter(value => available.has(value))
      )];

      result[key] = [
        ...ordered,
        ...result[key].filter(v => !ordered.includes(v)).sort()
      ];

      result.order ??= {};
      result.order[key] = latestOrder;
    }

    if (changes.size) {
      result.changes ??= {};
      result.changes[key] = [...changes.values()]
        .sort((a, b) => a.from.localeCompare(b.from));
    }
  }

  return result;
}

export function collectRouletteHistory(settings,members=[]){
  validateRouletteHistory(settings.rouletteHistory);
  validatePendingCall(settings.pendingCall);

  const records=(settings.rouletteHistory??[])
    .map(record=>({...record}));

  const pending=settings.pendingCall;

  if(!pending){
    return records;
  }

  if(records.some(record=>record.id===pending.id)){
    return records;
  }

  const names=new Map(
    members.map(member=>[member.id,member.name])
  );

  records.push({
    ...pending,
    status:"pending",
    memberName:pending.memberName||
      names.get(pending.memberId)||"不明",
    callerName:pending.callerName||
      names.get(pending.callerId)||"不明"
  });

  return records;
}


export function validateCurrentMemberState(state) {
  if (state === undefined) return undefined;

  if (
    !state ||
    typeof state !== "object" ||
    Array.isArray(state) ||
    typeof state.memberId !== "string" ||
    typeof state.updatedAt !== "string" ||
    !Number.isFinite(Date.parse(state.updatedAt)) ||
    typeof state.deviceId !== "string" ||
    !state.deviceId ||
    !Number.isSafeInteger(state.revision) ||
    state.revision < 1 ||
    (state.switchId !== undefined &&
     (typeof state.switchId !== "string" || !state.switchId))
  ) {
    throw new Error("現在の人格の同期情報が正しくありません。");
  }

  return {
    memberId: state.memberId,
    updatedAt: state.updatedAt,
    deviceId: state.deviceId,
    revision: state.revision,
    ...(state.switchId !== undefined
      ? { switchId: state.switchId }
      : {})
  };
}

export function mergeCurrentMemberState(left, right) {
  const a = validateCurrentMemberState(left);
  const b = validateCurrentMemberState(right);

  if (!a) return b;
  if (!b) return a;

  const order =
    a.revision - b.revision ||
    Date.parse(a.updatedAt) - Date.parse(b.updatedAt) ||
    a.deviceId.localeCompare(b.deviceId) ||
    a.memberId.localeCompare(b.memberId) ||
    (a.switchId || "").localeCompare(b.switchId || "");

  return order >= 0 ? a : b;
}


export function medicationConflictChoices(data, groupId) {
  if (!groupId) return [];

  const records = data.doses.filter(
    r => r.groupId === groupId
  );

  if (!records.length) return [];

  const conflicts = data.sync.conflicts.filter(c =>
    c.collection === "doses" &&
    c.status === "unresolved" &&
    c.versions.some(v => v.groupId === groupId)
  );

  if (conflicts.length !== records.length) return [];

  const deleted = new Set(
    data.sync.tombstones
      .filter(t => t.collection === "doses")
      .map(t => t.id)
  );

  const ids = new Set(records.map(r => r.id));

  if (
    records.some(r =>
      deleted.has(r.id) ||
      r.status !== "服用した"
    ) ||
    new Set(conflicts.map(c => c.recordId)).size !==
      records.length ||
    conflicts.some(c => !ids.has(c.recordId))
  ) {
    return [];
  }

  const times = [...new Set(
    conflicts.flatMap(c =>
      c.versions.map(v => v.when)
    )
  )].sort();

  if (times.length !== 2) return [];

  const choices = [];

  for (const when of times) {
    if (!Number.isFinite(Date.parse(when))) return [];

    const entries = [];

    for (const conflict of conflicts) {
      const versions = conflict.versions.filter(v =>
        v.when === when &&
        v.groupId === groupId &&
        v.status === "服用した"
      );

      if (versions.length !== 1) return [];

      const version = versions[0];
      const current = records.find(
        r => r.id === conflict.recordId
      );

      if (
        !current ||
        version.med !== current.med ||
        version.packId !== current.packId ||
        version.timing !== current.timing
      ) {
        return [];
      }

      entries.push({
        conflictId: conflict.id,
        record: version
      });
    }

    choices.push({ when, entries });
  }

  return choices;
}

export function resolveMedicationGroup(
  data, groupId, when, deviceId, selectedAt
) {
  const choice = medicationConflictChoices(
    data, groupId
  ).find(c => c.when === when);

  if (!choice) {
    throw new Error(
      "一括解決できない競合です。記録を変更していません。"
    );
  }

  if (
    !deviceId ||
    !Number.isFinite(Date.parse(selectedAt))
  ) {
    throw new Error("解決情報が正しくありません。");
  }

  const next = structuredClone(data);

  for (const entry of choice.entries) {
    const conflict = next.sync.conflicts.find(
      c => c.id === entry.conflictId
    );

    const revision = Math.max(
      ...conflict.versions.map(v =>
        Number(v.syncMeta?.revision || 0)
      ),
      Number(next.doses.find(
        r => r.id === entry.record.id
      )?.syncMeta?.revision || 0)
    ) + 1;

    const adopted = {
      ...structuredClone(entry.record),
      syncMeta: {
        ...entry.record.syncMeta,
        version: 1,
        revision,
        deviceId,
        updatedAt: selectedAt
      }
    };

    next.doses = next.doses.map(r =>
      r.id === adopted.id ? adopted : r
    );

    conflict.status = "resolved";

    conflict.resolution = {
      record: structuredClone(adopted),
      selectedAt,
      selectedByDeviceId: deviceId
    };
  }

  validateSyncData(next.sync);

  return next;
}


function expandMessageTombstones(
  tombstones, deviceA, deviceB
) {
  const result = [...tombstones];

  for (const collection of ["notes", "messages"]) {
    const deleted = new Map(
      result
        .filter(t => t.collection === collection)
        .map(t => [t.id, t])
    );

    const records = [
      ...(deviceA[collection] || []),
      ...(deviceB[collection] || [])
    ];

    let changed = true;

    while (changed) {
      changed = false;

      for (const record of records) {
        if (!record.id || deleted.has(record.id)) {
          continue;
        }

        const parent = deleted.get(record.parentId);
        if (!parent) continue;

        const tombstone = {
          collection,
          id: record.id,
          deletedAt: parent.deletedAt,
          deviceId: parent.deviceId
        };

        deleted.set(record.id, tombstone);
        result.push(tombstone);
        changed = true;
      }
    }
  }

  return result;
}

export function applyProfileOptionChanges(member, options) {
  function resolve(value, key) {
    const changes = new Map(
      (options?.changes?.[key] ?? [])
        .map(item => [item.from, item.to])
    );

    const seen = new Set();

    while (changes.has(value)) {
      if (seen.has(value)) return "";
      seen.add(value);
      value = changes.get(value);
      if (value === null) return "";
    }

    return value;
  }

  const result = { ...member };

  if (typeof member.gender === "string") {
    result.gender = resolve(member.gender, "genders");
  }

  if (Array.isArray(member.roles) ||
      typeof member.role === "string") {
    const roles = Array.isArray(member.roles)
      ? member.roles
      : [member.role];

    const resolvedRoles = roles.map(
      value => resolve(value, "roles")
    );

    if (resolvedRoles.some(
      (value, index) => value !== roles[index]
    )) {
      result.roles = [...new Set(
        resolvedRoles.filter(Boolean)
      )];
      result.role = result.roles.join("、");
    }
  }

  return result;
}

export function mergeSyncData(deviceA, deviceB) {
  const syncA = validateDeviceData(deviceA, "端末A");
  const syncB = validateDeviceData(deviceB, "端末B");

  const fixedA=hasFixedProfileOptions(deviceA.settings);
  const fixedB=hasFixedProfileOptions(deviceB.settings);

  if(fixedA!==fixedB){
    throw new Error(
      "性別・役割マスタの移行状態が異なるため、同期を停止しました。"
    );
  }

  const rouletteA=collectRouletteHistory(
    deviceA.settings,
    deviceA.members
  );

  const rouletteB=collectRouletteHistory(
    deviceB.settings,
    deviceB.members
  );

  const tombstones=expandMessageTombstones(
    enrichRouletteTombstones(
      mergeTombstones(
        syncA.sync.tombstones,
        syncB.sync.tombstones
      ),
      rouletteA,
      rouletteB
    ),
    deviceA,
    deviceB
  );

  const conflicts = mergeConflicts(
    syncA.sync.conflicts,
    syncB.sync.conflicts
  );

  const result = {
    sync: {
      tombstones,
      conflicts
    },
    settings: {
      systemName:
        deviceB.settings?.systemName ||
        deviceA.settings?.systemName ||
        "雫月家",
      sharedTasks: {}
    }
  };

  for (const name of COLLECTIONS) {
    result[name] = mergeCollection(
      name,
      deviceA[name] ?? [],
      deviceB[name] ?? [],
      tombstones,
      conflicts
    );
  }

  const currentMemberState = mergeCurrentMemberState(
    deviceA.settings.currentMemberState,
    deviceB.settings.currentMemberState
  );

  if (currentMemberState !== undefined) {
    result.settings.currentMemberState = currentMemberState;
  }

  result.settings.sharedTasks = mergeTaskGroups(
    deviceA.settings,
    deviceB.settings,
    tombstones,
    conflicts
  );

  result.settings.profileOptions = fixedA&&fixedB
    ?{}
    :mergeProfileOptions(
      deviceA.settings.profileOptions,
      deviceB.settings.profileOptions
    );

  result.settings.abilityItems = mergeCollection(
    "abilityItems",
    deviceA.settings.abilityItems ?? [],
    deviceB.settings.abilityItems ?? [],
    tombstones,
    conflicts
  );

  if (
    deviceA.settings.switchMethodItems !== undefined ||
    deviceB.settings.switchMethodItems !== undefined
  ) {
    result.settings.switchMethodItems = mergeCollection(
      "switchMethodItems",
      deviceA.settings.switchMethodItems ?? [],
      deviceB.settings.switchMethodItems ?? [],
      tombstones,
      conflicts
    );
  }

  for (const key of ["genderItems", "roleItems"]) {
    if (
      deviceA.settings[key] !== undefined ||
      deviceB.settings[key] !== undefined
    ) {
      result.settings[key] = mergeCollection(
        key,
        deviceA.settings[key] ?? [],
        deviceB.settings[key] ?? [],
        tombstones,
        conflicts
      );
    }
  }

  if (
    result.settings.genderItems !== undefined &&
    result.settings.roleItems !== undefined
  ) {
    result.settings.profileOptions = {
      ...result.settings.profileOptions,
      genders: activeProfileOptionItems(
        result.settings.genderItems
      ).map(item => item.name),
      roles: activeProfileOptionItems(
        result.settings.roleItems
      ).map(item => item.name)
    };

    result.members = result.members.map(member =>
      typeof member.genderId === "string" &&
      Array.isArray(member.roleIds)
        ? applyProfileOptionIds(
            member,
            result.settings.genderItems,
            result.settings.roleItems
          )
        : member
    );
  } else {
    result.members = result.members.map(member =>
      applyProfileOptionChanges(
        member,
        result.settings.profileOptions
      )
    );
  }

  result.settings.connections = mergeCollection(
    "connections",
    deviceA.settings.connections ?? [],
    deviceB.settings.connections ?? [],
    tombstones,
    conflicts
  );

  if(
    deviceA.settings.rouletteHistory!==undefined||
    deviceB.settings.rouletteHistory!==undefined||
    deviceA.settings.pendingCall!==undefined||
    deviceB.settings.pendingCall!==undefined||
    tombstones.some(
      item=>item.collection==="rouletteHistory"
    )
  ){
    const mergedRoulette=mergeRouletteHistory(
      rouletteA,
      rouletteB,
      tombstones,
      result.switches
    );

    const normalized=normalizeMergedRouletteHistory(
      mergedRoulette,
      result.members,
      Date.now(),
      tombstones
    );

    result.settings.rouletteHistory=
      normalized.rouletteHistory;

    result.settings.pendingCall=
      normalized.pendingCall;
  }

  result.sync.conflicts = mergeConflicts(conflicts);

  return result;
}

export function applyMergedSyncData(localData, mergedData) {
  if (
    !localData ||
    typeof localData !== "object" ||
    Array.isArray(localData) ||
    !mergedData ||
    typeof mergedData !== "object" ||
    Array.isArray(mergedData)
  ) {
    throw new Error("端末データと統合データの形式が正しくありません。");
  }

  if (
    !mergedData.sync ||
    typeof mergedData.sync !== "object" ||
    Array.isArray(mergedData.sync) ||
    !Array.isArray(mergedData.sync.tombstones) ||
    !Array.isArray(mergedData.sync.conflicts)
  ) {
    throw new Error("統合データの同期情報が正しくありません。");
  }

  if (
    !mergedData.settings ||
    typeof mergedData.settings !== "object" ||
    Array.isArray(mergedData.settings) ||
    typeof mergedData.settings.systemName !== "string" ||
    !mergedData.settings.sharedTasks ||
    typeof mergedData.settings.sharedTasks !== "object" ||
    Array.isArray(mergedData.settings.sharedTasks)
  ) {
    throw new Error("統合データの設定情報が正しくありません。");
  }

  for (const name of COLLECTIONS) {
    validRecords(mergedData[name], name);
  }

  for (const group of TASK_GROUPS) {
    validRecords(
      mergedData.settings.sharedTasks[group],
      `sharedTasks.${group}`
    );
  }

  const syncState = validSyncState(mergedData.sync);
  mergeTombstones(syncState.tombstones);
  mergeConflicts(syncState.conflicts);

  const localSettings = localData.settings || {};

  const currentMemberState = mergeCurrentMemberState(
    localSettings.currentMemberState,
    mergedData.settings.currentMemberState
  );

  const currentMemberId =
    currentMemberState?.memberId ?? localData.currentMember ?? "";

  const currentMember = mergedData.members.some(
    member => member.id === currentMemberId
  ) ? currentMemberId : "";

  validateRouletteHistory(
    mergedData.settings.rouletteHistory
  );

  validatePendingCall(
    mergedData.settings.pendingCall
  );

  const hasRoulette=
    mergedData.settings.rouletteHistory!==undefined||
    mergedData.settings.pendingCall!==undefined;

  const rouletteSettings=hasRoulette
    ?normalizeMergedRouletteHistory(
      collectRouletteHistory(
        mergedData.settings,
        mergedData.members
      ),
      mergedData.members,
      Date.now(),
      syncState.tombstones
    )
    :{};

  const genderItems=mergedData.settings.genderItems;
  const roleItems=mergedData.settings.roleItems;

  const hasFixedOptions=
    Array.isArray(genderItems)&&
    Array.isArray(roleItems);

  const profileOptions=hasFixedOptions
    ?{
      ...mergedData.settings.profileOptions,
      genders:activeProfileOptionItems(
        genderItems
      ).map(item=>item.name),
      roles:activeProfileOptionItems(
        roleItems
      ).map(item=>item.name)
    }
    :mergeProfileOptions(
      localSettings.profileOptions,
      mergedData.settings.profileOptions
    );

  return {
    ...localData,
    currentMember,
    ...Object.fromEntries(
      COLLECTIONS.map(name => [name, mergedData[name]])
    ),
    members: mergedData.members.map(member =>
      hasFixedOptions
        ?(
          typeof member.genderId==="string"&&
          Array.isArray(member.roleIds)
            ?applyProfileOptionIds(
              member,genderItems,roleItems
             )
            :member
         )
        :applyProfileOptionChanges(
          member,profileOptions
         )
    ),
    sync: {
      tombstones: mergedData.sync.tombstones,
      conflicts: mergedData.sync.conflicts
    },
    settings: {
      ...localSettings,
      ...(currentMemberState !== undefined
        ? { currentMemberState }
        : {}),
      systemName: mergedData.settings.systemName,
      sharedTasks: mergedData.settings.sharedTasks,
      profileOptions,
      abilityItems: mergedData.settings.abilityItems
        ?? localSettings.abilityItems ?? [],
      ...(mergedData.settings.switchMethodItems !== undefined
        ? { switchMethodItems: mergedData.settings.switchMethodItems }
        : {}),
      ...(mergedData.settings.genderItems !== undefined
        ? { genderItems: mergedData.settings.genderItems }
        : {}),
      ...(mergedData.settings.roleItems !== undefined
        ? { roleItems: mergedData.settings.roleItems }
        : {}),
      connections: mergedData.settings.connections
        ?? localSettings.connections ?? [],
      ...rouletteSettings
    }
  };
}


// 旧形式同士を統合してから固定IDへ移行する
export function mergeAndUpgradeProfileOptions(deviceA, deviceB) {
  const merged = mergeSyncData(deviceA, deviceB);
  return upgradeProfileOptionData(merged);
}
