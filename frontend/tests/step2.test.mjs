import { test } from "node:test";
import assert from "node:assert/strict";

import { LocationTracker, MAX_LOCATION_AGE_MS } from "../lib/location.mjs";
import {
  createIndexedDbTapStore,
  createMemoryTapStore,
  DB_NAME,
  PHONE_DEVICE_ID_PATTERN,
} from "../lib/storage.mjs";
import {
  handleNetworkFirstFetch,
  shouldHandleOfflineCache,
} from "../lib/sw-cache.mjs";
import { TapController } from "../lib/tap-controller.mjs";
import {
  EventUploader,
  extractConfirmedSeqs,
} from "../lib/uploader.mjs";
import { createFakeIndexedDb } from "./fake-idb.mjs";

class FakeNdefReader {
  constructor() {
    this.listeners = new Map();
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
  scan() {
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

test("v1 紀錄升版至 v2 後完整保留不重編且可上傳，且 onblocked 提示關閉舊分頁", async () => {
  const v1Seed = [
    {
      seq: 1,
      tag_uid: "04AABBCCDDEE01",
      utc_time: "2026-12-19T06:00:00Z",
      lat: 25.0,
      lon: 121.0,
      accuracy_m: 6.5,
      location_status: "ok",
      hdop: null,
      sats: null,
      battery_mv: null,
    },
    {
      seq: 2,
      tag_uid: "04AABBCCDDEE02",
      utc_time: "2026-12-19T06:05:00Z",
      lat: null,
      lon: null,
      accuracy_m: null,
      location_status: "stale",
      hdop: null,
      sats: null,
      battery_mv: null,
    },
  ];

  // 模擬舊分頁開著導致升版被阻擋：不得一直停在讀取中
  const blockedIdb = createFakeIndexedDb({
    blockNextOpen: true,
    seedV1TapRecords: v1Seed,
  });
  const blockedController = new TapController({
    store: createIndexedDbTapStore(blockedIdb),
    createNdefReader: () => new FakeNdefReader(),
    isSecureContext: true,
  });
  await blockedController.init();
  const blockedState = blockedController.getState();
  assert.equal(blockedState.isLoaded, true);
  assert.equal(blockedState.banner?.kind, "error");
  assert.match(blockedState.banner?.title ?? "", /關閉其他舊的高爾夫分頁/);

  // 關閉舊分頁後重新開啟，v1 紀錄全數保留且未改動，並自動補傳成功
  const store = createIndexedDbTapStore(blockedIdb);
  const sentBatches = [];
  const uploader = new EventUploader({
    store,
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      sentBatches.push(body);
      return makeJsonResponse(200, {
        device_id: body.device_id,
        ack: body.events.map((e) => ({ boot_id: e.boot_id, seq: e.seq })),
      });
    },
  });

  const controller = new TapController({
    store,
    uploader,
    createNdefReader: () => new FakeNdefReader(),
    isSecureContext: true,
  });
  await controller.init();
  await uploader.syncNow();

  const state = controller.getState();
  assert.equal(state.totalCount, 2);
  assert.equal(state.uploadedCount, 2);
  assert.equal(state.pendingCount, 0);
  assert.equal(sentBatches.length, 1);
  assert.match(sentBatches[0].device_id, PHONE_DEVICE_ID_PATTERN);
  assert.deepEqual(
    sentBatches[0].events.map((e) => e.seq),
    [1, 2],
  );
  // 確認不上傳 location_status，且 tap_records 原始紀錄未改動
  for (const ev of sentBatches[0].events) {
    assert.equal("location_status" in ev, false);
  }
  const rawTapRows = blockedIdb._dumpRows(DB_NAME, "tap_records");
  assert.equal(rawTapRows.length, 2);
  assert.equal(rawTapRows[0].seq, 1);
  assert.equal(rawTapRows[1].seq, 2);
});

test("一筆衝突不卡住其他筆；ACK 缺漏、錯裝置或未送出鍵皆不得誤標", async () => {
  const backing = [];
  const store = createMemoryTapStore(backing, {
    deviceId: "phone-11111111-2222-4333-8444-555555555555",
  });
  for (let i = 1; i <= 3; i += 1) {
    await store.append({
      tag_uid: `04AABBCCDD000${i}`,
      utc_time: `2026-12-20T01:00:0${i}Z`,
      lat: null,
      lon: null,
      accuracy_m: null,
      location_status: "unavailable",
      hdop: null,
      sats: null,
      battery_mv: null,
    });
  }

  // 直接測 extractConfirmedSeqs：錯裝置、未送出 seq、非 boot_id=0 全部忽略
  assert.deepEqual(
    extractConfirmedSeqs(
      { device_id: "phone-99999999-9999-4999-8999-999999999999", ack: [{ boot_id: 0, seq: 1 }] },
      "phone-11111111-2222-4333-8444-555555555555",
      new Set([1]),
    ),
    [],
  );
  assert.deepEqual(
    extractConfirmedSeqs(
      {
        device_id: "phone-11111111-2222-4333-8444-555555555555",
        ack: [
          { boot_id: 0, seq: 1 },
          { boot_id: 0, seq: 999 },
          { boot_id: 1, seq: 2 },
        ],
      },
      "phone-11111111-2222-4333-8444-555555555555",
      new Set([1, 2]),
    ),
    [1],
  );

  // 第 2 筆衝突回 409 → 拆小批次找出第 2 筆並保留標記失敗，第 1 與第 3 筆照常上傳成功
  const uploader = new EventUploader({
    store,
    setTimer: () => 1,
    clearTimer: () => {},
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      const seqs = body.events.map((e) => e.seq);
      if (seqs.includes(2)) {
        return makeJsonResponse(409, { detail: "key conflict" });
      }
      return makeJsonResponse(200, {
        device_id: body.device_id,
        ack: body.events.map((e) => ({ boot_id: 0, seq: e.seq })),
      });
    },
  });

  await uploader.syncNow();
  const states = await store.loadUploadStates();
  assert.equal(states[1].status, "uploaded");
  assert.equal(states[2].status, "failed");
  assert.equal(states[2].error_code, 409);
  assert.equal(states[3].status, "uploaded");
  assert.equal((await store.loadAll()).length, 3);

  // ACK 缺漏測試：送 2 筆但伺服器只回 1 筆 ACK → 缺漏筆維持待上傳，不得誤標
  const partialStore = createMemoryTapStore([], {
    deviceId: "phone-11111111-2222-4333-8444-555555555555",
  });
  for (let i = 1; i <= 2; i += 1) {
    await partialStore.append({
      tag_uid: `04AABBCCDD110${i}`,
      utc_time: `2026-12-20T02:00:0${i}Z`,
      lat: null,
      lon: null,
      accuracy_m: null,
      location_status: "unavailable",
      hdop: null,
      sats: null,
      battery_mv: null,
    });
  }
  const scheduledDelays = [];
  const partialUploader = new EventUploader({
    store: partialStore,
    setTimer: (_fn, ms) => {
      scheduledDelays.push(ms);
      return 1;
    },
    clearTimer: () => {},
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      return makeJsonResponse(200, {
        device_id: body.device_id,
        ack: [{ boot_id: 0, seq: 1 }],
      });
    },
  });
  await partialUploader.syncNow();
  const partialStates = await partialStore.loadUploadStates();
  assert.equal(partialStates[1].status, "uploaded");
  assert.equal(partialStates[2].status, "pending");
  assert.equal(scheduledDelays.length, 1);
});

test("超過 100 筆依 seq 由小到大自動分批傳完，且 401 到期重登後自動補傳", async () => {
  const store = createMemoryTapStore([], {
    deviceId: "phone-11111111-2222-4333-8444-555555555555",
  });
  for (let i = 1; i <= 125; i += 1) {
    await store.append({
      tag_uid: "04AABBCCDDEE01",
      utc_time: `2026-12-20T03:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}Z`,
      lat: null,
      lon: null,
      accuracy_m: null,
      location_status: "unavailable",
      hdop: null,
      sats: null,
      battery_mv: null,
    });
  }

  let loggedIn = false;
  const batchSizes = [];
  const batchSeqRanges = [];
  const uploader = new EventUploader({
    store,
    setTimer: () => 1,
    clearTimer: () => {},
    fetchImpl: async (_url, init) => {
      if (!loggedIn) {
        return makeJsonResponse(401, { detail: "invalid credentials" });
      }
      const body = JSON.parse(init.body);
      const seqs = body.events.map((e) => e.seq);
      batchSizes.push(seqs.length);
      batchSeqRanges.push([seqs[0], seqs[seqs.length - 1]]);
      // 驗證嚴格依 seq 由小到大送出
      for (let k = 1; k < seqs.length; k += 1) {
        assert.ok(seqs[k] > seqs[k - 1]);
      }
      return makeJsonResponse(200, {
        device_id: body.device_id,
        ack: body.events.map((e) => ({ boot_id: 0, seq: e.seq })),
      });
    },
  });

  // 模擬 90 天過期（401）：全部保留為待上傳，顯示「請重新登入」
  await uploader.syncNow();
  assert.equal(uploader.getState().syncStatus, "needs_login");
  assert.equal(uploader.getState().notice, "請重新登入");
  assert.equal(batchSizes.length, 0);

  // 重新登入後自動分兩批（100 + 25）全數上傳完成
  loggedIn = true;
  await uploader.onLoginSuccess();
  assert.deepEqual(batchSizes, [100, 25]);
  assert.deepEqual(batchSeqRanges, [
    [1, 100],
    [101, 125],
  ]);

  const finalStates = await store.loadUploadStates();
  for (let i = 1; i <= 125; i += 1) {
    assert.equal(finalStates[i].status, "uploaded");
  }
});

test("Service Worker 離線快取：有網取新版、離線可重開頁刷卡、絕不快取 /api/", async () => {
  const swOrigin = "https://golf.fatelie.com";
  assert.equal(shouldHandleOfflineCache("https://golf.fatelie.com/", "GET", swOrigin), true);
  assert.equal(
    shouldHandleOfflineCache("https://golf.fatelie.com/api/v1/events", "GET", swOrigin),
    false,
  );
  assert.equal(
    shouldHandleOfflineCache("https://golf.fatelie.com/api/v1/auth/login", "POST", swOrigin),
    false,
  );
  assert.equal(shouldHandleOfflineCache("https://golf.fatelie.com/sw.js", "GET", swOrigin), false);

  const cachedMap = new Map();
  const fakeCache = {
    async put(req, res) {
      const key = typeof req === "string" ? req : req.url;
      cachedMap.set(key, res);
    },
    async match(req) {
      const key = typeof req === "string" ? req : req.url;
      return cachedMap.get(key) ?? cachedMap.get(`${swOrigin}${key}`);
    },
  };

  // 有網先取新版並寫入快取
  const onlineRes = await handleNetworkFirstFetch({
    request: { url: "https://golf.fatelie.com/", method: "GET", mode: "navigate" },
    cache: fakeCache,
    swOrigin,
    fetchImpl: async () => ({
      ok: true,
      body: "HTML_V2",
      clone() {
        return { ok: true, body: "HTML_V2" };
      },
    }),
  });
  assert.equal(onlineRes.body, "HTML_V2");

  // 離線重開網頁：fetch 失敗時由快取回傳，可正常開啟並刷卡
  const offlineRes = await handleNetworkFirstFetch({
    request: { url: "https://golf.fatelie.com/", method: "GET", mode: "navigate" },
    cache: fakeCache,
    swOrigin,
    fetchImpl: async () => {
      throw new Error("offline");
    },
  });
  assert.equal(offlineRes.body, "HTML_V2");

  // /api/ 絕不進快取
  await handleNetworkFirstFetch({
    request: { url: "https://golf.fatelie.com/api/v1/events", method: "GET" },
    cache: fakeCache,
    swOrigin,
    fetchImpl: async () => ({
      ok: true,
      body: "SECRET_EVENTS",
      clone() {
        return { ok: true, body: "SECRET_EVENTS" };
      },
    }),
  });
  assert.equal(cachedMap.has("https://golf.fatelie.com/api/v1/events"), false);

  // 離線狀態下仍可立即刷卡落盤（上傳失敗不阻擋刷卡）
  const offlineStore = createMemoryTapStore();
  const offlineUploader = new EventUploader({
    store: offlineStore,
    isOnline: () => false,
  });
  const reader = new FakeNdefReader();
  const controller = new TapController({
    store: offlineStore,
    uploader: offlineUploader,
    createNdefReader: () => reader,
    isSecureContext: true,
  });
  await controller.init();
  await controller.startScanning();
  reader.emit("reading", { serialNumber: "04:aa:bb:cc:dd:ee:01" });
  await controller.waitForPendingSaves();
  assert.equal(controller.getState().totalCount, 1);
  assert.equal(controller.getState().pendingCount, 1);
});

test("定位滿 10 秒提示自動更新為過期，停止感應時清掉計時器", () => {
  let nowMs = Date.parse("2026-12-20T04:00:00.000Z");
  let watchSuccess = null;
  const notices = [];
  let timerIdSeq = 0;
  const activeTimers = new Map();
  let clearedCount = 0;

  const tracker = new LocationTracker({
    geolocation: {
      watchPosition(onSuccess) {
        watchSuccess = onSuccess;
        return 1;
      },
      clearWatch() {},
    },
    now: () => nowMs,
    setTimer: (fn, ms) => {
      timerIdSeq += 1;
      activeTimers.set(timerIdSeq, { fn, ms });
      return timerIdSeq;
    },
    clearTimer: (id) => {
      if (activeTimers.delete(id)) {
        clearedCount += 1;
      }
    },
    onStatusChange: (notice) => notices.push(notice),
  });

  tracker.start();
  watchSuccess({
    coords: { latitude: 25.0, longitude: 121.0, accuracy: 12 },
    timestamp: nowMs,
  });

  assert.equal(notices[notices.length - 1].kind, "ready");
  assert.match(notices[notices.length - 1].text, /定位已就緒/);
  assert.equal(activeTimers.size, 1);

  // 滿 10 秒觸發計時器 → 自動改為過期提示，且與 getCurrentSnapshot 同步判為 stale
  const [[firstId, firstTimer]] = [...activeTimers.entries()];
  nowMs += MAX_LOCATION_AGE_MS + 1;
  activeTimers.delete(firstId);
  firstTimer.fn();

  assert.equal(notices[notices.length - 1].kind, "warning");
  assert.match(notices[notices.length - 1].text, /10 秒/);
  assert.equal(tracker.getCurrentSnapshot().location_status, "stale");

  // 再收到一次新定位後立即呼叫 stop() → 必須清掉計時器
  watchSuccess({
    coords: { latitude: 25.0, longitude: 121.0, accuracy: 9 },
    timestamp: nowMs,
  });
  assert.equal(activeTimers.size, 1);
  tracker.stop();
  assert.equal(activeTimers.size, 0);
  assert.ok(clearedCount >= 1);
});
