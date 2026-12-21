import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { BindTagScanner } from "../lib/bind-scanner.mjs";
import {
  BUILTIN_CLUBS,
  CLUB_CATALOG,
  validateCustomClubName,
} from "../lib/club-catalog.mjs";
import {
  createInitialEditorState,
  findDuplicateClubsForEditor,
  handleScannedTagInEditor,
  validateEditorSubmission,
} from "../lib/club-editor.mjs";
import {
  createIndexedDbTagCache,
  createIndexedDbTapStore,
  createMemoryTagCache,
  createMemoryTapStore,
  DB_NAME,
  DB_VERSION,
  TAG_CACHE_DB_NAME,
  TAG_CACHE_DB_VERSION,
} from "../lib/storage.mjs";
import {
  buildBindingsMap,
  deactivateTag,
  fetchTagsList,
  findDuplicateActiveClubs,
  reactivateTag,
  resolveTagDisplay,
  saveTagBinding,
} from "../lib/tags-client.mjs";
import { TapController } from "../lib/tap-controller.mjs";
import { EventUploader } from "../lib/uploader.mjs";
import { createFakeIndexedDb } from "./fake-idb.mjs";

class FakeNdefReader {
  constructor() {
    this.listeners = new Map();
    this.aborted = false;
  }
  addEventListener(type, listener) {
    if (!this.listeners.has(type)) {
      this.listeners.set(type, new Set());
    }
    this.listeners.get(type).add(listener);
  }
  removeEventListener(type, listener) {
    this.listeners.get(type)?.delete(listener);
  }
  scan(options) {
    options?.signal?.addEventListener("abort", () => {
      this.aborted = true;
    });
    return Promise.resolve();
  }
  emit(type, event = {}) {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }
}

function makeJsonResponse(status, body) {
  return {
    status,
    ok: status >= 200 && status < 300,
    async json() {
      return body;
    },
  };
}

test("合約比對：frontend/lib/club_catalog.json 與 shared/club_catalog.json 完全一致", async (t) => {
  const sharedUrl = new URL("../../shared/club_catalog.json", import.meta.url);
  let sharedText;
  try {
    sharedText = await readFile(sharedUrl, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") {
      t.skip("僅含 frontend/ 之容器環境無 ../shared/club_catalog.json，合約比對改由儲存庫環境執行");
      return;
    }
    throw error;
  }

  const sharedCatalog = JSON.parse(sharedText);
  assert.deepEqual(CLUB_CATALOG, sharedCatalog);
  assert.ok(BUILTIN_CLUBS.length >= 21);
});

test("獨立 IndexedDB 存名稱快取：golf-tracker-local-v1 維持版本 2，退回舊版仍可讀取與刷卡存檔", async () => {
  assert.equal(DB_VERSION, 2);
  assert.equal(TAG_CACHE_DB_NAME, "golf-tracker-tags-v1");
  assert.equal(TAG_CACHE_DB_VERSION, 1);

  const v2DeviceId = "phone-11111111-2222-4333-8444-555555555555";
  const v2TapRecords = [
    {
      seq: 1,
      tag_uid: "04AABBCCDD01",
      utc_time: "2026-12-20T01:00:00Z",
      lat: 25.0,
      lon: 121.0,
      accuracy_m: 5.5,
      location_status: "ok",
      hdop: null,
      sats: null,
      battery_mv: null,
    },
    {
      seq: 2,
      tag_uid: "04AABBCCDD02",
      utc_time: "2026-12-20T01:05:00Z",
      lat: null,
      lon: null,
      accuracy_m: null,
      location_status: "unavailable",
      hdop: null,
      sats: null,
      battery_mv: null,
    },
  ];
  const v2UploadStates = [
    { seq: 1, device_id: v2DeviceId, status: "uploaded", uploaded_at: "2026-12-20T01:01:00Z" },
    { seq: 2, device_id: v2DeviceId, status: "pending" },
  ];

  const idb = createFakeIndexedDb({
    seedV2State: {
      tapRecords: v2TapRecords,
      deviceId: v2DeviceId,
      uploadStates: v2UploadStates,
    },
  });

  // 1. 新版開啟主資料庫並把名稱寫入獨立資料庫 golf-tracker-tags-v1
  const store = createIndexedDbTapStore(idb);
  const tagCache = createIndexedDbTagCache(idb);
  await store.loadAll();
  await tagCache.saveTagBindings([
    {
      tag_uid: "04aabbccdd01",
      status: "active",
      tag_kind: "club",
      club_code: "7I",
      display_name: "7 號鐵",
      club_category: "iron",
      event_count: 1,
      updated_at: "2026-12-20T02:00:00Z",
    },
  ]);

  // 主資料庫維持版本 2 與原有 3 個 store，不升版、不新增 store
  assert.equal(idb._getVersion(DB_NAME), 2);
  assert.deepEqual(idb._listStoreNames(DB_NAME), ["tap_records", "device_meta", "upload_state"]);
  assert.equal(idb._getVersion(TAG_CACHE_DB_NAME), 1);
  assert.equal((await tagCache.loadTagBindings())["04AABBCCDD01"].display_name, "7 號鐵");

  // 2. 模擬退回第 2 步舊版：直接以版本 2 開啟主資料庫仍可讀取並新增紀錄（不觸發 VersionError）
  const rolledBackOpen = await new Promise((resolve, reject) => {
    const req = idb.open(DB_NAME, 2);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  assert.ok(rolledBackOpen);

  const oldVersionStore = createIndexedDbTapStore(idb);
  const loadedRecords = await oldVersionStore.loadAll();
  assert.equal(loadedRecords.length, 2);
  assert.equal(await oldVersionStore.getOrCreateDeviceId(), v2DeviceId);
  const loadedStates = await oldVersionStore.loadUploadStates();
  assert.equal(loadedStates[1].status, "uploaded");
  assert.equal(loadedStates[2].status, "pending");

  const appended = await oldVersionStore.append({
    tag_uid: "04AABBCCDD03",
    utc_time: "2026-12-20T02:10:00Z",
    lat: null,
    lon: null,
    accuracy_m: null,
    location_status: "unavailable",
    hdop: null,
    sats: null,
    battery_mv: null,
  });
  assert.equal(appended.seq, 3);
  assert.equal((await oldVersionStore.loadAll()).length, 3);
});

test("名稱快取讀取拋錯、永不回應、寫入失敗或回應亂序，皆不影響紀錄清單、刷卡與補傳", async () => {
  const runIsolationCheck = async (brokenTagCache) => {
    const store = createMemoryTapStore([], {
      deviceId: "phone-11111111-2222-4333-8444-555555555555",
    });
    await store.append({
      tag_uid: "04AABBCCDD01",
      utc_time: "2026-12-20T01:00:00Z",
      lat: null,
      lon: null,
      accuracy_m: null,
      location_status: "unavailable",
      hdop: null,
      sats: null,
      battery_mv: null,
    });

    const uploadedSeqs = [];
    const uploader = new EventUploader({
      store,
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(init.body);
        for (const ev of body.events) {
          uploadedSeqs.push(ev.seq);
        }
        return makeJsonResponse(200, {
          device_id: body.device_id,
          ack: body.events.map((e) => ({ boot_id: 0, seq: e.seq })),
        });
      },
    });

    const reader = new FakeNdefReader();
    const controller = new TapController({
      store,
      uploader,
      tagCache: brokenTagCache,
      createNdefReader: () => reader,
      isSecureContext: true,
    });

    await controller.init();
    assert.equal(controller.getState().isLoaded, true);
    assert.equal(controller.getState().loadError, false);
    assert.equal(controller.getState().totalCount, 1);

    await controller.startScanning();
    reader.emit("reading", { serialNumber: "04:aa:bb:cc:dd:02" });
    await controller.waitForPendingSaves();
    await uploader.syncNow();

    assert.equal(controller.getState().totalCount, 2);
    assert.equal(controller.getState().uploadedCount, 2);
    assert.deepEqual(uploadedSeqs, [1, 2]);
  };

  // 1. 名稱快取讀取拋錯
  await runIsolationCheck({
    async loadTagBindings() {
      throw new Error("tag cache corrupt");
    },
    async saveTagBindings() {
      throw new Error("tag cache write failed");
    },
  });

  // 2. 名稱快取永不回應
  await runIsolationCheck({
    loadTagBindings() {
      return new Promise(() => {});
    },
    saveTagBindings() {
      return new Promise(() => {});
    },
  });

  // 3. 較早發出的名稱請求後回傳時不得覆蓋較新結果，且先更新畫面再寫快取（寫快取失敗不影響畫面）
  let resolveSlowFirst;
  let resolveFastSecond;
  let callIndex = 0;
  const controller = new TapController({
    store: createMemoryTapStore(),
    createNdefReader: () => new FakeNdefReader(),
    isSecureContext: true,
    tagCache: {
      loadTagBindings: () => new Promise(() => {}),
      saveTagBindings: () => Promise.reject(new Error("quota exceeded")),
    },
    fetchTags: () => {
      callIndex += 1;
      if (callIndex === 1) {
        return new Promise((resolve) => {
          resolveSlowFirst = resolve;
        });
      }
      return new Promise((resolve) => {
        resolveFastSecond = resolve;
      });
    },
  });

  await controller.init();
  const p1 = controller.refreshTagBindings(); // callIndex 2 (wait: init called #1!)
  // init() 觸發了第 1 次，上面 p1 觸發了第 2 次；讓第 2 次先完成，再讓第 1 次後完成
  resolveFastSecond({
    kind: "ok",
    tags: [
      {
        tag_uid: "04AABBCCDD01",
        status: "active",
        tag_kind: "club",
        club_code: "8I",
        display_name: "8 號鐵",
        club_category: "iron",
        event_count: 1,
        updated_at: "2026-12-20T03:00:00Z",
      },
    ],
  });
  await p1;
  assert.equal(controller.getState().tagBindings["04AABBCCDD01"].display_name, "8 號鐵");

  // 第 1 次較早發出的慢速請求後來才回傳舊名稱「7 號鐵」→ 不得覆蓋「8 號鐵」
  resolveSlowFirst({
    kind: "ok",
    tags: [
      {
        tag_uid: "04AABBCCDD01",
        status: "active",
        tag_kind: "club",
        club_code: "7I",
        display_name: "7 號鐵",
        club_category: "iron",
        event_count: 1,
        updated_at: "2026-12-20T02:00:00Z",
      },
    ],
  });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(controller.getState().tagBindings["04AABBCCDD01"].display_name, "8 號鐵");
});

test("綁定表單保護：未綁定不預選 7 號鐵、重刷同一張保留輸入與詢問、未存或儲存中刷另一張不得取代", () => {
  const existingTags = [
    {
      tag_uid: "04AA0001",
      status: "active",
      tag_kind: "club",
      club_code: "PT",
      display_name: "推桿",
      club_category: "putter",
      event_count: 2,
      updated_at: "2026-12-20T01:00:00Z",
    },
    {
      tag_uid: "04AA0002",
      status: "disabled",
      tag_kind: "club",
      club_code: "7I",
      display_name: "7 號鐵",
      club_category: "iron",
      event_count: 5,
      updated_at: "2026-12-20T01:00:00Z",
    },
  ];

  // 1. 感應未綁定貼紙 → 不預選任何球桿（selectedClubCode 為空），未選不能送出
  const opened = handleScannedTagInEditor({
    currentEditor: null,
    scannedUid: "04aa9999",
    saving: false,
    tags: existingTags,
  });
  assert.equal(opened.action, "open");
  assert.equal(opened.editor.selectedClubCode, "");
  assert.equal(validateEditorSubmission(opened.editor).ok, false);

  // 2. 使用者選「推桿」並打開同名停用詢問後，再次感應同一張貼紙 → 保留所有選擇與詢問
  const editedWithDialog = {
    ...opened.editor,
    selectedClubCode: "PT",
    customName: "我的自訂名",
    isDirty: true,
    pendingDuplicate: {
      targetUid: "04AA9999",
      displayName: "推桿",
      payloadBase: { binding_type: "club", club_code: "PT" },
      duplicateTags: [existingTags[0]],
    },
  };
  const rescannedSame = handleScannedTagInEditor({
    currentEditor: editedWithDialog,
    scannedUid: "04AA9999",
    saving: false,
    tags: existingTags,
  });
  assert.equal(rescannedSame.action, "keep");
  assert.equal(rescannedSame.editor.selectedClubCode, "PT");
  assert.equal(rescannedSame.editor.customName, "我的自訂名");
  assert.ok(rescannedSame.editor.pendingDuplicate);

  // 3. 有未儲存變更時感應到另一張貼紙 B → 不取代目前表單並顯示提示
  const scannedOtherWhileDirty = handleScannedTagInEditor({
    currentEditor: editedWithDialog,
    scannedUid: "04BB8888",
    saving: false,
    tags: existingTags,
  });
  assert.equal(scannedOtherWhileDirty.action, "blocked");
  assert.equal(scannedOtherWhileDirty.editor.uid, "04AA9999");
  assert.equal(scannedOtherWhileDirty.editor.selectedClubCode, "PT");
  assert.match(scannedOtherWhileDirty.editor.scanGuardNotice ?? "", /請先儲存或關閉/);

  // 4. 儲存 A 期間（即使尚未標記 isDirty）感應到另一張 B → 不取代目前表單
  const cleanEditorA = createInitialEditorState("04AA0001", existingTags[0]);
  const scannedOtherWhileSaving = handleScannedTagInEditor({
    currentEditor: cleanEditorA,
    scannedUid: "04BB8888",
    saving: true,
    tags: existingTags,
  });
  assert.equal(scannedOtherWhileSaving.action, "blocked");
  assert.equal(scannedOtherWhileSaving.editor.uid, "04AA0001");

  // 5. 更正已停用貼紙時不詢問同名活躍球桿
  const disabledTag = existingTags[1];
  const noPromptForDisabled = findDuplicateClubsForEditor({
    editingExisting: disabledTag,
    editorMode: "builtin",
    tags: existingTags,
    targetUid: disabledTag.tag_uid,
    displayName: "推桿",
  });
  assert.deepEqual(noPromptForDisabled, []);
});

test("綁定模式感應 14 張貼紙後，tap_records 與伺服器事件都是 0 筆新增，且離開頁面立即停止感應", async () => {
  const tapStore = createMemoryTapStore();
  let uploadCalls = 0;
  const uploader = new EventUploader({
    store: tapStore,
    fetchImpl: async () => {
      uploadCalls += 1;
      return makeJsonResponse(200, { device_id: "phone-x", ack: [] });
    },
  });

  const reader = new FakeNdefReader();
  const detected = [];
  const scanner = new BindTagScanner({
    createNdefReader: () => reader,
    isSecureContext: true,
    onTagDetected: (uid) => detected.push(uid),
  });

  await scanner.start();
  assert.equal(scanner.getState().status, "scanning");

  for (let i = 1; i <= 14; i += 1) {
    const hex = i.toString(16).padStart(2, "0");
    reader.emit("reading", { serialNumber: `04:aa:bb:cc:dd:ee:${hex}` });
  }

  assert.equal(detected.length, 14);
  assert.equal(detected[0], "04AABBCCDDEE01");
  assert.equal(detected[13], "04AABBCCDDEE0E");
  assert.equal((await tapStore.loadAll()).length, 0);
  await uploader.syncNow();
  assert.equal(uploadCalls, 0);

  scanner.destroy();
  assert.equal(scanner.getState().status, "idle");
  assert.equal(reader.aborted, true);
  reader.emit("reading", { serialNumber: "04:aa:bb:cc:dd:ee:ff" });
  assert.equal(detected.length, 14);
});

test("停用貼紙被刷到仍存檔上傳並顯示提醒（使用「仍會正常記錄」），恢復後提醒消失；離線刷卡顯示快取名稱", async () => {
  const store = createMemoryTapStore([], {
    deviceId: "phone-11111111-2222-4333-8444-555555555555",
  });
  const tagCache = createMemoryTagCache({
    "04AABBCCDD01": {
      tag_uid: "04AABBCCDD01",
      status: "disabled",
      tag_kind: "club",
      club_code: "7I",
      display_name: "7 號鐵",
      club_category: "iron",
      updated_at: "2026-12-20T02:00:00Z",
    },
    "04AABBCCDD02": {
      tag_uid: "04AABBCCDD02",
      status: "active",
      tag_kind: "penalty",
      club_code: null,
      display_name: "罰桿貼紙",
      club_category: null,
      updated_at: "2026-12-20T02:00:00Z",
    },
  });

  const offlineUploader = new EventUploader({
    store,
    isOnline: () => false,
  });
  let tagServiceMode = "hang";
  const reader = new FakeNdefReader();
  const controller = new TapController({
    store,
    tagCache,
    uploader: offlineUploader,
    createNdefReader: () => reader,
    isSecureContext: true,
    fetchTags: () => {
      if (tagServiceMode === "hang") {
        return new Promise(() => {});
      }
      return Promise.resolve({
        kind: "ok",
        tags: [
          {
            tag_uid: "04AABBCCDD01",
            status: "active",
            tag_kind: "club",
            club_code: "7I",
            display_name: "7 號鐵",
            club_category: "iron",
            event_count: 1,
            updated_at: "2026-12-20T03:00:00Z",
          },
          {
            tag_uid: "04AABBCCDD02",
            status: "active",
            tag_kind: "penalty",
            club_code: null,
            display_name: "罰桿貼紙",
            club_category: null,
            event_count: 1,
            updated_at: "2026-12-20T03:00:00Z",
          },
        ],
      });
    },
  });

  await controller.init();
  // 等待非阻塞本地快取讀取微任務完成
  await Promise.resolve();
  await Promise.resolve();
  await controller.startScanning();

  // 離線刷停用貼紙 → 立即落盤且 banner 顯示「已停用」與「仍會正常記錄」（不得含「記帳」）
  reader.emit("reading", { serialNumber: "04:aa:bb:cc:dd:01" });
  await controller.waitForPendingSaves();
  let snap = controller.getState();
  assert.equal(snap.totalCount, 1);
  assert.equal(snap.banner?.kind, "warning");
  assert.match(snap.banner?.title ?? "", /已停用/);
  assert.match(snap.banner?.detail ?? "", /仍會正常記錄/);
  assert.doesNotMatch(snap.banner?.detail ?? "", /記帳/);

  // 離線刷罰桿貼紙 → 立即落盤並顯示快取名稱「罰桿貼紙」
  reader.emit("reading", { serialNumber: "04:aa:bb:cc:dd:02" });
  await controller.waitForPendingSaves();
  snap = controller.getState();
  assert.equal(snap.totalCount, 2);
  assert.equal(snap.banner?.kind, "success");
  assert.match(snap.banner?.detail ?? "", /罰桿貼紙/);
  assert.equal(resolveTagDisplay("04aabbccdd02", snap.tagBindings).isPenalty, true);

  // 伺服器恢復該貼紙並重新抓取名稱後再刷一次 → 停用提醒消失
  tagServiceMode = "reactivated";
  await controller.refreshTagBindings();
  reader.emit("reading", { serialNumber: "04:aa:bb:cc:dd:01" });
  await controller.waitForPendingSaves();
  snap = controller.getState();
  assert.equal(snap.totalCount, 3);
  assert.equal(snap.banner?.kind, "success");
  assert.doesNotMatch(snap.banner?.title ?? "", /已停用/);
  assert.match(snap.banner?.detail ?? "", /7 號鐵/);
});

test("自訂名稱驗證、同名活躍球桿偵測，以及貼紙 API 離線／內容停住逾時處理", async () => {
  assert.deepEqual(validateCustomClubName("  小雞腿  "), { ok: true, name: "小雞腿" });
  assert.deepEqual(validateCustomClubName("<b>7I</b>"), { ok: true, name: "<b>7I</b>" });
  assert.equal(validateCustomClubName("   ").ok, false);
  assert.equal(validateCustomClubName("a".repeat(21)).ok, false);
  assert.equal(validateCustomClubName("bad\nname").ok, false);
  assert.equal(validateCustomClubName("bad\tname").ok, false);

  const tags = [
    { tag_uid: "04AA01", status: "active", tag_kind: "club", display_name: "7 號鐵" },
    { tag_uid: "04AA02", status: "disabled", tag_kind: "club", display_name: "7 號鐵" },
    { tag_uid: "04AA03", status: "active", tag_kind: "penalty", display_name: "罰桿貼紙" },
  ];
  const dups = findDuplicateActiveClubs(tags, { targetUid: "04aa99", displayName: "7 號鐵" });
  assert.deepEqual(
    dups.map((d) => d.tag_uid),
    ["04AA01"],
  );
  assert.deepEqual(
    findDuplicateActiveClubs(tags, { targetUid: "04aa01", displayName: "7 號鐵" }),
    [],
  );

  const map = buildBindingsMap([
    ...tags,
    { tag_uid: "04aa04", status: "unbound", tag_kind: null, display_name: null },
  ]);
  assert.equal("04AA04" in map, false);
  assert.equal(resolveTagDisplay("04aa01", map).displayName, "7 號鐵");

  const offlineSave = await saveTagBinding({
    tagUid: "04AA99",
    payload: { binding_type: "club", club_code: "7I" },
    fetchImpl: async () => {
      throw new TypeError("offline");
    },
    timeoutMs: 100,
  });
  assert.equal(offlineSave.kind, "network_error");
  assert.match(offlineSave.message, /網路/);

  const stalledFetch = async (_url, init) => ({
    status: 200,
    ok: true,
    json() {
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => reject(new Error("aborted")));
      });
    },
  });

  const rList = await fetchTagsList({ fetchImpl: stalledFetch, timeoutMs: 25 });
  assert.equal(rList.kind, "timeout");
  const rSave = await saveTagBinding({
    tagUid: "04AA99",
    payload: { binding_type: "club", club_code: "7I" },
    fetchImpl: stalledFetch,
    timeoutMs: 25,
  });
  assert.equal(rSave.kind, "timeout");
  const rDeact = await deactivateTag({
    tagUid: "04AA99",
    fetchImpl: stalledFetch,
    timeoutMs: 25,
  });
  assert.equal(rDeact.kind, "timeout");
  const rReact = await reactivateTag({
    tagUid: "04AA99",
    fetchImpl: stalledFetch,
    timeoutMs: 25,
  });
  assert.equal(rReact.kind, "timeout");
});
