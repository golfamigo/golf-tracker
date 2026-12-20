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
  createIndexedDbTapStore,
  createMemoryTapStore,
  DB_NAME,
  DB_VERSION,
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

test("IndexedDB v2 升版至 v3 後，原有紀錄、裝置識別與上傳狀態完全不變，且可讀寫貼紙快取與處理舊分頁阻擋", async () => {
  assert.equal(DB_VERSION, 3);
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

  // 先驗證舊分頁開著時 onblocked 正確提示且不卡死
  const idb = createFakeIndexedDb({
    blockNextOpen: true,
    seedV2State: {
      tapRecords: v2TapRecords,
      deviceId: v2DeviceId,
      uploadStates: v2UploadStates,
    },
  });
  const blockedController = new TapController({
    store: createIndexedDbTapStore(idb),
    createNdefReader: () => new FakeNdefReader(),
    isSecureContext: true,
  });
  await blockedController.init();
  assert.equal(blockedController.getState().loadError, true);

  // 關閉舊分頁後升版至 v3：所有 v2 紀錄、device_id 與 upload_state 完整保留
  const store = createIndexedDbTapStore(idb);
  const loadedRecords = await store.loadAll();
  assert.equal(loadedRecords.length, 2);
  assert.deepEqual(
    loadedRecords.map((r) => r.seq),
    [2, 1],
  );
  assert.equal(await store.getOrCreateDeviceId(), v2DeviceId);
  const loadedStates = await store.loadUploadStates();
  assert.equal(loadedStates[1].status, "uploaded");
  assert.equal(loadedStates[2].status, "pending");

  // 寫入與回讀 tag_bindings 快取，確認完全不動 tap_records 與 upload_state
  await store.saveTagBindings([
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
  const cachedMap = await store.loadTagBindings();
  assert.equal(cachedMap["04AABBCCDD01"].display_name, "7 號鐵");
  assert.equal(idb._dumpRows(DB_NAME, "tap_records").length, 2);
  assert.equal((await store.loadUploadStates())[1].status, "uploaded");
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

  // 離開頁面呼叫 destroy() → 立刻中止並不再接收 reading 事件
  scanner.destroy();
  assert.equal(scanner.getState().status, "idle");
  assert.equal(reader.aborted, true);
  reader.emit("reading", { serialNumber: "04:aa:bb:cc:dd:ee:ff" });
  assert.equal(detected.length, 14);
});

test("停用貼紙被刷到仍存檔上傳並顯示提醒，恢復後提醒消失；離線刷卡顯示快取名稱；名稱服務無回應不阻擋刷卡", async () => {
  const store = createMemoryTapStore([], {
    deviceId: "phone-11111111-2222-4333-8444-555555555555",
    tagBindings: {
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
    },
  });

  // 1. 名稱服務永不回應（掛住）＋離線時，刷卡仍立刻存檔並顯示已快取的名稱與停用提醒
  const offlineUploader = new EventUploader({
    store,
    isOnline: () => false,
  });
  let tagServiceMode = "hang";
  const reader = new FakeNdefReader();
  const controller = new TapController({
    store,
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
  await controller.startScanning();

  // 離線刷停用貼紙（小寫輸入）→ 立即落盤且 banner 顯示「已停用」提醒
  reader.emit("reading", { serialNumber: "04:aa:bb:cc:dd:01" });
  await controller.waitForPendingSaves();
  let snap = controller.getState();
  assert.equal(snap.totalCount, 1);
  assert.equal(snap.banner?.kind, "warning");
  assert.match(snap.banner?.title ?? "", /已停用/);
  assert.match(snap.banner?.detail ?? "", /7 號鐵/);

  // 離線刷罰桿貼紙 → 立即落盤並顯示快取名稱「罰桿貼紙」
  reader.emit("reading", { serialNumber: "04:aa:bb:cc:dd:02" });
  await controller.waitForPendingSaves();
  snap = controller.getState();
  assert.equal(snap.totalCount, 2);
  assert.equal(snap.banner?.kind, "success");
  assert.match(snap.banner?.detail ?? "", /罰桿貼紙/);
  assert.equal(resolveTagDisplay("04aabbccdd02", snap.tagBindings).isPenalty, true);

  // 2. 伺服器恢復該貼紙並重新抓取名稱後再刷一次 → 停用提醒消失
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
  // 自訂名稱：去空白、拒全空白／超長／控制字元；HTML 字串安全視為純文字
  assert.deepEqual(validateCustomClubName("  小雞腿  "), { ok: true, name: "小雞腿" });
  assert.deepEqual(validateCustomClubName("<b>7I</b>"), { ok: true, name: "<b>7I</b>" });
  assert.equal(validateCustomClubName("   ").ok, false);
  assert.equal(validateCustomClubName("a".repeat(21)).ok, false);
  assert.equal(validateCustomClubName("bad\nname").ok, false);
  assert.equal(validateCustomClubName("bad\tname").ok, false);

  // 同名活躍球桿偵測：只比對其他使用中的球桿（排除自己、已停用、罰桿）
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

  // buildBindingsMap 忽略 unbound 並將 key 轉大寫
  const map = buildBindingsMap([
    ...tags,
    { tag_uid: "04aa04", status: "unbound", tag_kind: null, display_name: null },
  ]);
  assert.equal("04AA04" in map, false);
  assert.equal(resolveTagDisplay("04aa01", map).displayName, "7 號鐵");

  // 離線儲存綁定不得假裝成功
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

  // 標頭已到、回應內容停住 → 所有貼紙 API 均會在 timeoutMs 內中止回傳 timeout
  const stalledFetch = async (_url, init) => {
    let aborted = false;
    init.signal.addEventListener("abort", () => {
      aborted = true;
    });
    return {
      status: 200,
      ok: true,
      json() {
        return new Promise((_resolve, reject) => {
          init.signal.addEventListener("abort", () => reject(new Error("aborted")));
        });
      },
      _wasAborted: () => aborted,
    };
  };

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
