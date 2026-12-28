import { test } from "node:test";
import assert from "node:assert/strict";

import { readFile } from "node:fs/promises";
import { LocationTracker, MAX_LOCATION_AGE_MS } from "../lib/location.mjs";
import {
  createIndexedDbTapStore,
  createMemoryTapStore,
  DB_NAME,
  PHONE_DEVICE_ID_PATTERN,
} from "../lib/storage.mjs";
import {
  extractStaticAssetsFromHtml,
  handleSwFetch,
  NAVIGATE_TIMEOUT_MS,
  shouldHandleOfflineCache,
  syncShellFromRoot,
} from "../lib/sw-cache.mjs";
import { TapController } from "../lib/tap-controller.mjs";
import {
  EventUploader,
  extractConfirmedSeqs,
  fetchEventsPage,
  fetchWithTimeout,
  reduceEventsLoadState,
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
  assert.equal(blockedState.loadError, true);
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
  assert.equal(state.loadError, false);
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
  const retryDelays = scheduledDelays.filter((ms) => ms < 20_000);
  assert.deepEqual(retryDelays, [2000]);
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

function makeTextResponse(body, status = 200) {
  return {
    status,
    ok: status >= 200 && status < 300,
    body,
    async text() {
      return body;
    },
    clone() {
      return makeTextResponse(body, status);
    },
  };
}

function createFakeCache(swOrigin) {
  const map = new Map();
  const normalize = (req) => {
    const raw = typeof req === "string" ? req : req.url;
    return new URL(raw, swOrigin).href;
  };
  return {
    map,
    async put(req, res) {
      map.set(normalize(req), res);
    },
    async match(req) {
      return map.get(normalize(req));
    },
    async keys() {
      return [...map.keys()].map((url) => ({ url }));
    },
    async delete(req) {
      return map.delete(normalize(req));
    },
  };
}

test("Service Worker：首次造訪預存首頁與全部靜態檔、弱訊號 3 秒回退快取、靜態檔快取優先、絕不快取 /api/", async () => {
  const swOrigin = "https://golf.fatelie.com";
  assert.equal(NAVIGATE_TIMEOUT_MS, 3000);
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

  // 若已完成 next build，同步驗證真實輸出之首頁 HTML 可正確萃取出 JS 與 CSS 靜態資源
  try {
    const builtHtml = await readFile(new URL("../.next/server/app/index.html", import.meta.url), "utf8");
    const builtAssets = extractStaticAssetsFromHtml(builtHtml);
    assert.ok(builtAssets.some((u) => u.endsWith(".js")), "真實首頁應萃取到 JS 檔");
    assert.ok(builtAssets.some((u) => u.endsWith(".css")), "真實首頁應萃取到 CSS 檔");
  } catch (error) {
    if (error?.code !== "ENOENT") {
      throw error;
    }
  }

  const htmlV1 =
    '<html><head><link rel="stylesheet" href="/_next/static/css/app-v1.css"></head>' +
    '<body><script src="/_next/static/chunks/main-v1.js"></script>V1</body></html>';
  const htmlV2 =
    '<html><head><link rel="stylesheet" href="/_next/static/css/app-v2.css"></head>' +
    '<body><script src="/_next/static/chunks/main-v2.js"></script>V2</body></html>';

  const fakeCache = createFakeCache(swOrigin);
  const fetchedUrls = [];
  const serverV1 = {
    "/": makeTextResponse(htmlV1),
    "/_next/static/css/app-v1.css": makeTextResponse("/* css v1 */"),
    "/_next/static/chunks/main-v1.js": makeTextResponse("// js v1"),
  };

  // 1. 首次造訪安裝：一次預存首頁與其引用的全部 /_next/static/ 檔案
  const installResult = await syncShellFromRoot({
    cache: fakeCache,
    rootUrl: "/",
    fetchImpl: async (req) => {
      const url = typeof req === "string" ? req : req.url;
      fetchedUrls.push(url);
      return serverV1[url] ?? makeTextResponse("not found", 404);
    },
  });
  assert.deepEqual(installResult.assetUrls, [
    "/_next/static/chunks/main-v1.js",
    "/_next/static/css/app-v1.css",
  ]);
  assert.ok(fakeCache.map.has(`${swOrigin}/`));
  assert.ok(fakeCache.map.has(`${swOrigin}/_next/static/css/app-v1.css`));
  assert.ok(fakeCache.map.has(`${swOrigin}/_next/static/chunks/main-v1.js`));

  // 2. 靜態檔案採 Cache-First：已快取時不走網路
  let staticNetworkCalls = 0;
  const cachedJs = await handleSwFetch({
    request: { url: `${swOrigin}/_next/static/chunks/main-v1.js`, method: "GET", mode: "no-cors" },
    cache: fakeCache,
    swOrigin,
    fetchImpl: async () => {
      staticNetworkCalls += 1;
      return makeTextResponse("should not fetch");
    },
  });
  assert.equal(staticNetworkCalls, 0);
  assert.equal(await cachedJs.text(), "// js v1");

  // 3. 新版下載中途失敗時，保留舊版首頁與舊靜態檔，不得半殘覆蓋
  await assert.rejects(
    () =>
      syncShellFromRoot({
        cache: fakeCache,
        rootUrl: "/",
        fetchImpl: async (req) => {
          const url = typeof req === "string" ? req : req.url;
          if (url === "/") return makeTextResponse(htmlV2);
          if (url === "/_next/static/css/app-v2.css") return makeTextResponse("/* css v2 */");
          return makeTextResponse("503 error", 503);
        },
      }),
    /Failed to precache/,
  );
  assert.equal(await (await fakeCache.match("/")).text(), htmlV1);
  assert.ok(fakeCache.map.has(`${swOrigin}/_next/static/chunks/main-v1.js`));

  // 4. 弱訊號導覽超過 3 秒立即回退快取，同時背景完成新版靜態檔下載並清除舊靜態檔
  let resolveSlowNav;
  const slowNavPromise = new Promise((resolve) => {
    resolveSlowNav = resolve;
  });
  const bgPromises = [];
  let recordedTimeoutMs = null;
  let triggerTimeout = null;

  const weakSignalPromise = handleSwFetch({
    request: { url: `${swOrigin}/`, method: "GET", mode: "navigate" },
    cache: fakeCache,
    swOrigin,
    navigateTimeoutMs: NAVIGATE_TIMEOUT_MS,
    waitUntil: (p) => bgPromises.push(p),
    setTimer: (fn, ms) => {
      recordedTimeoutMs = ms;
      triggerTimeout = fn;
      return 1;
    },
    clearTimer: () => {},
    fetchImpl: async (req) => {
      const url = typeof req === "string" ? req : req.url;
      if (url === `${swOrigin}/`) {
        return slowNavPromise;
      }
      if (url === "/_next/static/css/app-v2.css") return makeTextResponse("/* css v2 */");
      if (url === "/_next/static/chunks/main-v2.js") return makeTextResponse("// js v2");
      return makeTextResponse("404", 404);
    },
  });

  // 等待微任務讓 setTimer 註冊完成，再觸發 3 秒逾時
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(recordedTimeoutMs, 3000);
  triggerTimeout();

  const fallbackRes = await weakSignalPromise;
  assert.equal(await fallbackRes.text(), htmlV1);

  // 稍後慢速網路終於回傳新版首頁 → 背景自動更新並清掉舊版 v1 靜態檔
  resolveSlowNav(makeTextResponse(htmlV2));
  await Promise.all(bgPromises);
  assert.equal(await (await fakeCache.match("/")).text(), htmlV2);
  assert.ok(fakeCache.map.has(`${swOrigin}/_next/static/css/app-v2.css`));
  assert.ok(fakeCache.map.has(`${swOrigin}/_next/static/chunks/main-v2.js`));
  assert.equal(fakeCache.map.has(`${swOrigin}/_next/static/css/app-v1.css`), false);
  assert.equal(fakeCache.map.has(`${swOrigin}/_next/static/chunks/main-v1.js`), false);

  // 5. 離線重開網頁：fetch 失敗時回傳最新已存好之快取版本
  const offlineRes = await handleSwFetch({
    request: { url: `${swOrigin}/`, method: "GET", mode: "navigate" },
    cache: fakeCache,
    swOrigin,
    fetchImpl: async () => {
      throw new Error("offline");
    },
  });
  assert.equal(await offlineRes.text(), htmlV2);

  // 6. /api/ 絕不進快取
  await handleSwFetch({
    request: { url: `${swOrigin}/api/v1/events`, method: "GET" },
    cache: fakeCache,
    swOrigin,
    fetchImpl: async () => makeTextResponse("SECRET_EVENTS"),
  });
  assert.equal(fakeCache.map.has(`${swOrigin}/api/v1/events`), false);

  // 7. 離線狀態下仍可立即刷卡落盤（上傳失敗不阻擋刷卡）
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

test("上傳卡住會逾時並自動重試；恢復連線或按立即補傳可中止卡住請求重送；登入亦有逾時", async () => {
  // 1. 登入請求卡住時 fetchWithTimeout 會於逾時後中止並拋出 TimeoutError
  await assert.rejects(
    () =>
      fetchWithTimeout(
        (_url, init) =>
          new Promise((_resolve, reject) => {
            init.signal.addEventListener("abort", () => {
              reject(init.signal.reason ?? new Error("aborted"));
            });
          }),
        "/api/v1/auth/login",
        { method: "POST" },
        { timeoutMs: 25 },
      ),
    (err) => err?.name === "TimeoutError",
  );

  // 2. 上傳卡住超過 uploadTimeoutMs → 自動中止、安排重試，重試時成功
  const store1 = createMemoryTapStore([], {
    deviceId: "phone-11111111-2222-4333-8444-555555555555",
  });
  await store1.append({
    tag_uid: "04AABBCCDDEE11",
    utc_time: "2026-12-20T05:00:01Z",
    lat: null,
    lon: null,
    accuracy_m: null,
    location_status: "unavailable",
    hdop: null,
    sats: null,
    battery_mv: null,
  });

  let attempt1 = 0;
  let scheduledRetry = null;
  const uploader1 = new EventUploader({
    store: store1,
    uploadTimeoutMs: 30,
    setTimer: (fn, ms) => {
      if (ms <= 100) {
        return setTimeout(fn, ms);
      }
      scheduledRetry = fn;
      return "retry-timer";
    },
    clearTimer: (handle) => {
      if (handle !== "retry-timer") {
        clearTimeout(handle);
      }
    },
    fetchImpl: async (_url, init) => {
      attempt1 += 1;
      if (attempt1 === 1) {
        return new Promise((_resolve, reject) => {
          init.signal.addEventListener("abort", () => {
            reject(init.signal.reason ?? new Error("aborted"));
          });
        });
      }
      const body = JSON.parse(init.body);
      return makeJsonResponse(200, {
        device_id: body.device_id,
        ack: body.events.map((e) => ({ boot_id: 0, seq: e.seq })),
      });
    },
  });

  await uploader1.syncNow();
  assert.equal(attempt1, 1);
  assert.equal(uploader1.getState().syncStatus, "retrying");
  assert.equal(typeof scheduledRetry, "function");

  // 執行排程重試 → 上傳成功
  scheduledRetry();
  await uploader1.syncNow();
  assert.equal(attempt1, 2);
  assert.equal((await store1.loadUploadStates())[1].status, "uploaded");

  // 3. 請求卡住時，觸發 online 或按「立即補傳」（abortInFlight: true）立刻中止卡住請求並重送成功
  const store2 = createMemoryTapStore([], {
    deviceId: "phone-11111111-2222-4333-8444-555555555555",
  });
  await store2.append({
    tag_uid: "04AABBCCDDEE22",
    utc_time: "2026-12-20T05:00:02Z",
    lat: null,
    lon: null,
    accuracy_m: null,
    location_status: "unavailable",
    hdop: null,
    sats: null,
    battery_mv: null,
  });

  let attempt2 = 0;
  let firstRequestAborted = false;
  let firstRequestStarted;
  const firstStartedPromise = new Promise((resolve) => {
    firstRequestStarted = resolve;
  });

  const uploader2 = new EventUploader({
    store: store2,
    uploadTimeoutMs: 20_000,
    setTimer: () => 1,
    clearTimer: () => {},
    fetchImpl: async (_url, init) => {
      attempt2 += 1;
      if (attempt2 === 1) {
        firstRequestStarted();
        return new Promise((_resolve, reject) => {
          init.signal.addEventListener("abort", () => {
            firstRequestAborted = true;
            reject(init.signal.reason ?? new Error("aborted"));
          });
        });
      }
      const body = JSON.parse(init.body);
      return makeJsonResponse(200, {
        device_id: body.device_id,
        ack: body.events.map((e) => ({ boot_id: 0, seq: e.seq })),
      });
    },
  });

  const stuckSyncPromise = uploader2.syncNow();
  await firstStartedPromise;
  // 模擬恢復連線或使用者按「立即補傳」
  const forcedPromise = uploader2.triggerSync({ abortInFlight: true });
  await Promise.all([stuckSyncPromise, forcedPromise]);

  assert.equal(firstRequestAborted, true);
  assert.equal(attempt2, 2);
  assert.equal((await store2.loadUploadStates())[1].status, "uploaded");
});

test("標頭已到、內容停住：自動逾時補傳、online 事件、手動補傳三種情境皆能中止並補傳成功", async () => {
  const makeStalledBodyScenario = async (mode) => {
    const store = createMemoryTapStore([], {
      deviceId: "phone-11111111-2222-4333-8444-555555555555",
    });
    await store.append({
      tag_uid: "04AABBCCDDEE77",
      utc_time: "2026-12-20T05:30:00Z",
      lat: null,
      lon: null,
      accuracy_m: null,
      location_status: "unavailable",
      hdop: null,
      sats: null,
      battery_mv: null,
    });

    let attempts = 0;
    let bodySignalAborted = false;
    let resolveBodyStarted;
    const bodyStartedPromise = new Promise((resolve) => {
      resolveBodyStarted = resolve;
    });
    let scheduledRetry = null;

    const uploader = new EventUploader({
      store,
      uploadTimeoutMs: mode === "timeout" ? 30 : 20_000,
      setTimer: (fn, ms) => {
        if (ms <= 100) {
          return setTimeout(fn, ms);
        }
        scheduledRetry = fn;
        return "retry-timer";
      },
      clearTimer: (handle) => {
        if (handle !== "retry-timer") {
          clearTimeout(handle);
        }
      },
      fetchImpl: async (_url, init) => {
        attempts += 1;
        if (attempts === 1) {
          // 立即送回 HTTP 200 標頭，但讀取回應內容（response.json）時永久停住
          init.signal.addEventListener("abort", () => {
            bodySignalAborted = true;
          });
          return {
            status: 200,
            ok: true,
            json() {
              resolveBodyStarted();
              return new Promise(() => {
                // 模擬伺服器送出部分內容後卡住不結束
              });
            },
          };
        }
        const body = JSON.parse(init.body);
        return makeJsonResponse(200, {
          device_id: body.device_id,
          ack: body.events.map((e) => ({ boot_id: 0, seq: e.seq })),
        });
      },
    });

    if (mode === "timeout") {
      await uploader.syncNow();
      assert.equal(bodySignalAborted, true);
      assert.equal(attempts, 1);
      assert.equal(uploader.getState().syncStatus, "retrying");
      assert.equal(typeof scheduledRetry, "function");

      scheduledRetry();
      await uploader.syncNow();
      assert.equal(attempts, 2);
      assert.equal((await store.loadUploadStates())[1].status, "uploaded");
      return;
    }

    const stuckPromise = uploader.syncNow();
    await bodyStartedPromise;

    // 模擬 online 事件或手動按「立即補傳」皆透過 triggerSync({ abortInFlight: true }) 中止內容停住的請求
    const recoveryPromise = uploader.triggerSync({ abortInFlight: true });
    await Promise.all([stuckPromise, recoveryPromise]);

    assert.equal(bodySignalAborted, true);
    assert.equal(attempts, 2);
    assert.equal((await store.loadUploadStates())[1].status, "uploaded");
  };

  await makeStalledBodyScenario("timeout");
  await makeStalledBodyScenario("online");
  await makeStalledBodyScenario("manual");
});

test("事件清單頁：沒網路或逾時（含標頭已到但內容停住）時切換為錯誤可重試狀態，不得停在 loading", async () => {
  const initialState = {
    authState: "loading",
    items: [],
    total: 0,
    nextBeforeId: null,
    errorMessage: null,
  };

  // 1. 沒網路（fetch 失敗）→ 離開 loading 進入 error 並附帶錯誤訊息，絕不停在「正在確認登入狀態…」
  const offlineResult = await fetchEventsPage({
    fetchImpl: async () => {
      throw new TypeError("Failed to fetch");
    },
    timeoutMs: 100,
  });
  assert.equal(offlineResult.kind, "network_error");
  const afterOffline = reduceEventsLoadState(initialState, offlineResult);
  assert.equal(afterOffline.authState, "error");
  assert.match(afterOffline.errorMessage ?? "", /無法連線/);

  // 2. 標頭逾時 → 離開 loading 進入 error
  let headerSignalAborted = false;
  const headerTimeoutResult = await fetchEventsPage({
    fetchImpl: (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => {
          headerSignalAborted = true;
          reject(init.signal.reason ?? new Error("aborted"));
        });
      }),
    timeoutMs: 25,
  });
  assert.equal(headerSignalAborted, true);
  assert.equal(headerTimeoutResult.kind, "timeout");
  const afterHeaderTimeout = reduceEventsLoadState(initialState, headerTimeoutResult);
  assert.equal(afterHeaderTimeout.authState, "error");
  assert.match(afterHeaderTimeout.errorMessage ?? "", /逾時/);

  // 3. 標頭已到、內容停住 → 仍會於 timeoutMs 逾時中止並離開 loading
  let bodySignalAborted = false;
  const bodyTimeoutResult = await fetchEventsPage({
    fetchImpl: async (_url, init) => {
      init.signal.addEventListener("abort", () => {
        bodySignalAborted = true;
      });
      return {
        status: 200,
        ok: true,
        json() {
          return new Promise(() => {});
        },
      };
    },
    timeoutMs: 25,
  });
  assert.equal(bodySignalAborted, true);
  assert.equal(bodyTimeoutResult.kind, "timeout");
  const afterBodyTimeout = reduceEventsLoadState(initialState, bodyTimeoutResult);
  assert.equal(afterBodyTimeout.authState, "error");

  // 4. 網路恢復後按重試 → 順利載入清單並切回 authenticated
  const okResult = await fetchEventsPage({
    fetchImpl: async () =>
      makeJsonResponse(200, {
        items: [
          {
            id: 1,
            device_id: "phone-11111111-2222-4333-8444-555555555555",
            source: "phone",
            boot_id: 0,
            seq: 1,
            received_at: "2026-12-20T06:00:00Z",
            utc_time: "2026-12-20T06:00:00Z",
            uptime_ms: null,
            tag_uid: "04AABBCCDD",
            lat: null,
            lon: null,
            accuracy_m: null,
            hdop: null,
            sats: null,
            battery_mv: null,
          },
        ],
        total: 1,
        next_before_id: null,
      }),
    timeoutMs: 100,
  });
  const afterRetry = reduceEventsLoadState(afterBodyTimeout, okResult);
  assert.equal(afterRetry.authState, "authenticated");
  assert.equal(afterRetry.total, 1);
  assert.equal(afterRetry.items.length, 1);
  assert.equal(afterRetry.errorMessage, null);

  // 5. 已登入後重新整理失敗 → 保留既有清單且顯示錯誤訊息
  const afterRefreshFail = reduceEventsLoadState(afterRetry, offlineResult);
  assert.equal(afterRefreshFail.authState, "authenticated");
  assert.equal(afterRefreshFail.items.length, 1);
  assert.match(afterRefreshFail.errorMessage ?? "", /無法連線/);
});

test("上傳異常（400/409）的紀錄可由介面重試且不改動原始紀錄", async () => {
  const backing = [];
  const store = createMemoryTapStore(backing, {
    deviceId: "phone-11111111-2222-4333-8444-555555555555",
  });
  await store.append({
    tag_uid: "04AABBCCDDEE99",
    utc_time: "2026-12-20T06:00:00Z",
    lat: 25.01234,
    lon: 121.54321,
    accuracy_m: 4.5,
    location_status: "ok",
    hdop: null,
    sats: null,
    battery_mv: null,
  });
  const originalSnapshot = structuredClone((await store.loadAll())[0]);

  let rejectWith409 = true;
  const uploader = new EventUploader({
    store,
    setTimer: () => 1,
    clearTimer: () => {},
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      if (rejectWith409) {
        return makeJsonResponse(409, { detail: "temporary conflict" });
      }
      return makeJsonResponse(200, {
        device_id: body.device_id,
        ack: body.events.map((e) => ({ boot_id: 0, seq: e.seq })),
      });
    },
  });

  await uploader.syncNow();
  assert.equal((await store.loadUploadStates())[1].status, "failed");

  // 使用者按「重試此筆」或「重試異常紀錄」→ 僅重設 upload_state 並重送，不動原始紀錄
  rejectWith409 = false;
  await uploader.retryFailed([1]);
  assert.equal((await store.loadUploadStates())[1].status, "uploaded");
  assert.deepEqual((await store.loadAll())[0], originalSnapshot);
});

test("定位滿 10 秒提示自動更新為過期、短暫錯誤仍與存檔判定一致，停止感應時清掉計時器", () => {
  let nowMs = Date.parse("2026-12-20T04:00:00.000Z");
  let watchSuccess = null;
  let watchError = null;
  const notices = [];
  let timerIdSeq = 0;
  const activeTimers = new Map();
  let clearedCount = 0;

  const tracker = new LocationTracker({
    geolocation: {
      watchPosition(onSuccess, onError) {
        watchSuccess = onSuccess;
        watchError = onError;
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
  assert.equal(notices[notices.length - 1].light, "red");
  assert.match(notices[notices.length - 1].text, /±12 公尺，建議等一下再記/);
  assert.equal(activeTimers.size, 1);

  // 尚在 10 秒內遇到暫時定位錯誤（code: 2/3）→ 提示維持可用定位，與刷卡實際存檔判定一致
  nowMs += 3_000;
  watchError({ code: 2 });
  assert.equal(tracker.getCurrentSnapshot().location_status, "ok");
  assert.equal(notices[notices.length - 1].kind, "ready");

  // 滿 10 秒觸發計時器 → 自動改為過期提示，且與 getCurrentSnapshot 同步判為 stale
  const [[firstId, firstTimer]] = [...activeTimers.entries()];
  nowMs += MAX_LOCATION_AGE_MS - 3_000 + 1;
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
