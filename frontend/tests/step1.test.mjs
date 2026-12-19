import { test } from "node:test";
import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { normalizeTagUid, TAG_UID_PATTERN } from "../lib/uid.mjs";
import {
  LocationTracker,
  MAX_LOCATION_AGE_MS,
  validatePositionSnapshot,
} from "../lib/location.mjs";
import {
  createIndexedDbTapStore,
  createMemoryTapStore,
  STORE_NAME,
} from "../lib/storage.mjs";
import { TapController } from "../lib/tap-controller.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");
const EVENT_SCHEMA_PATH = path.join(REPO_ROOT, "shared", "event_schema.json");

async function pathExists(targetPath) {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
  }
}

class FakeNdefReader {
  constructor(scanImpl = async () => {}) {
    this.scanImpl = scanImpl;
    this.listeners = new Map();
    this.scanCalls = 0;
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
    this.scanCalls += 1;
    return this.scanImpl(options);
  }

  emit(type, event = {}) {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }
}

/**
 * 規格相容的記憶體 IndexedDB 測試後端，用於驗證真實 createIndexedDbTapStore 的
 * 交易原子性、oncomplete 落盤保證與關閉重開持久性。
 */
function createFakeIndexedDb({ failOnAdd = null } = {}) {
  const databases = new Map();

  function getOrCreateDbState(name) {
    if (!databases.has(name)) {
      databases.set(name, {
        version: 0,
        stores: new Map(),
      });
    }
    return databases.get(name);
  }

  function makeDbHandle(dbState) {
    return {
      objectStoreNames: {
        contains(storeName) {
          return dbState.stores.has(storeName);
        },
      },
      createObjectStore(storeName, options) {
        if (!dbState.stores.has(storeName)) {
          dbState.stores.set(storeName, {
            keyPath: options?.keyPath ?? "seq",
            rows: new Map(),
          });
        }
        return {};
      },
      transaction(storeName, mode) {
        const storeData = dbState.stores.get(storeName);
        if (!storeData) {
          throw new Error(`Object store ${storeName} not found`);
        }

        const tx = {
          error: null,
          oncomplete: null,
          onerror: null,
          onabort: null,
          _pendingOps: 0,
          _aborted: false,
          _stagedRows: new Map(storeData.rows),
          _scheduleCheckComplete() {
            queueMicrotask(() => {
              if (tx._aborted || tx._pendingOps > 0) {
                return;
              }
              if (mode === "readwrite") {
                storeData.rows = tx._stagedRows;
              }
              tx.oncomplete?.();
            });
          },
          objectStore(requestedName) {
            if (requestedName !== storeName) {
              throw new Error(`Unexpected store ${requestedName}`);
            }
            return {
              getAll() {
                const req = { result: null, error: null, onsuccess: null, onerror: null };
                tx._pendingOps += 1;
                queueMicrotask(() => {
                  req.result = [...storeData.rows.values()].map((r) => ({ ...r }));
                  tx._pendingOps -= 1;
                  req.onsuccess?.();
                  tx._scheduleCheckComplete();
                });
                return req;
              },
              openCursor(_range, direction) {
                const req = { result: null, error: null, onsuccess: null, onerror: null };
                tx._pendingOps += 1;
                queueMicrotask(() => {
                  const keys = [...tx._stagedRows.keys()].sort((a, b) => Number(a) - Number(b));
                  if (keys.length === 0) {
                    req.result = null;
                  } else {
                    const chosenKey = direction === "prev" ? keys[keys.length - 1] : keys[0];
                    req.result = {
                      key: chosenKey,
                      value: { ...tx._stagedRows.get(chosenKey) },
                    };
                  }
                  tx._pendingOps -= 1;
                  req.onsuccess?.();
                  tx._scheduleCheckComplete();
                });
                return req;
              },
              add(record) {
                const req = { result: null, error: null, onsuccess: null, onerror: null };
                tx._pendingOps += 1;
                queueMicrotask(() => {
                  const key = record[storeData.keyPath];
                  if (failOnAdd) {
                    const err = typeof failOnAdd === "function" ? failOnAdd(record) : failOnAdd;
                    tx._aborted = true;
                    tx.error = err;
                    req.error = err;
                    tx._pendingOps -= 1;
                    req.onerror?.();
                    tx.onabort?.();
                    return;
                  }
                  if (tx._stagedRows.has(key)) {
                    const err = Object.assign(new Error("Duplicate key"), { name: "ConstraintError" });
                    tx._aborted = true;
                    tx.error = err;
                    req.error = err;
                    tx._pendingOps -= 1;
                    req.onerror?.();
                    tx.onabort?.();
                    return;
                  }
                  tx._stagedRows.set(key, { ...record });
                  req.result = key;
                  tx._pendingOps -= 1;
                  req.onsuccess?.();
                  tx._scheduleCheckComplete();
                });
                return req;
              },
            };
          },
        };

        return tx;
      },
    };
  }

  return {
    open(name, version = 1) {
      const req = {
        result: null,
        error: null,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
      };
      queueMicrotask(() => {
        const dbState = getOrCreateDbState(name);
        const handle = makeDbHandle(dbState);
        req.result = handle;
        if (dbState.version < version) {
          dbState.version = version;
          req.onupgradeneeded?.();
        }
        req.onsuccess?.();
      });
      return req;
    },
    _dumpRows(name) {
      return [...(databases.get(name)?.stores.get(STORE_NAME)?.rows.values() ?? [])];
    },
  };
}

test("UID 轉換：無冒號偶數長度十六進位格式與異常拒絕", () => {
  const sevenByte = normalizeTagUid("04:aa:bb:cc:dd:ee:01");
  assert.deepEqual(sevenByte, { ok: true, uid: "04AABBCCDDEE01" });
  assert.match(sevenByte.uid, TAG_UID_PATTERN);
  assert.ok(!sevenByte.uid.includes(":"));

  const fourByte = normalizeTagUid("  11:22:33:44  ");
  assert.deepEqual(fourByte, { ok: true, uid: "11223344" });
  assert.match(fourByte.uid, TAG_UID_PATTERN);

  const alreadyCompact = normalizeTagUid("a1b2c3d4");
  assert.deepEqual(alreadyCompact, { ok: true, uid: "A1B2C3D4" });

  for (const invalid of ["", "   ", null, undefined, "04:zz:11", "04:a", "04::11", "abc"]) {
    const res = normalizeTagUid(invalid);
    assert.equal(res.ok, false, `預期無效 UID 被拒絕: ${String(invalid)}`);
  }
});

test("合約比對：frontend UID 規則與 shared/event_schema.json 一致", async (t) => {
  const hasSchema = await pathExists(EVENT_SCHEMA_PATH);
  if (!hasSchema) {
    const inFullRepo =
      (await pathExists(path.join(REPO_ROOT, "AGENTS.md"))) ||
      (await pathExists(path.join(REPO_ROOT, "docker-compose.yml"))) ||
      (await pathExists(path.join(REPO_ROOT, "shared")));

    if (inFullRepo) {
      assert.fail(`儲存庫內缺少 SSOT 合約檔：${EVENT_SCHEMA_PATH}`);
    }

    t.skip("僅含 frontend/ 之容器環境無 ../shared/event_schema.json，合約比對改由儲存庫環境執行");
    return;
  }

  const schema = JSON.parse(await readFile(EVENT_SCHEMA_PATH, "utf8"));
  assert.equal(TAG_UID_PATTERN.source, schema.properties.tag_uid.pattern);
  const schemaUidRegex = new RegExp(schema.properties.tag_uid.pattern);

  const sample = normalizeTagUid("04:aa:bb:cc:dd:ee:01");
  assert.equal(sample.ok, true);
  assert.match(sample.uid, schemaUidRegex);
});

test("定位永不回應時連刷三次，三筆都立即存檔（絕不等待新定位請求）", async () => {
  let nowMs = Date.parse("2026-12-19T05:30:00.000Z");
  let getCurrentPositionCalls = 0;

  const hangingGeolocation = {
    watchPosition() {
      // 故意永不呼叫 success 或 error 回呼，模擬等待定位授權或無訊號卡住
      return 42;
    },
    clearWatch() {},
    getCurrentPosition() {
      getCurrentPositionCalls += 1;
      // 絕不應該被呼叫，也永不回應
    },
  };

  const store = createMemoryTapStore();
  const reader = new FakeNdefReader();
  const tracker = new LocationTracker({
    geolocation: hangingGeolocation,
    now: () => nowMs,
  });

  const controller = new TapController({
    store,
    createNdefReader: () => reader,
    isSecureContext: true,
    locationTracker: tracker,
    now: () => nowMs,
  });

  await controller.init();
  await controller.startScanning();

  const startedAt = performance.now();
  reader.emit("reading", { serialNumber: "04:01:02:03:04:05:01" });
  nowMs += 100;
  reader.emit("reading", { serialNumber: "04:01:02:03:04:05:02" });
  nowMs += 100;
  reader.emit("reading", { serialNumber: "04:01:02:03:04:05:03" });
  await controller.waitForPendingSaves();
  const elapsedMs = performance.now() - startedAt;

  assert.equal(getCurrentPositionCalls, 0, "刷卡當下不得發起新的 getCurrentPosition 等待請求");
  assert.ok(elapsedMs < 500, `預期三筆立即落盤，實際耗時 ${elapsedMs}ms`);

  const state = controller.getState();
  assert.equal(state.totalCount, 3);
  assert.deepEqual(
    state.records.map((r) => r.seq),
    [3, 2, 1],
  );
  assert.deepEqual(
    state.records.map((r) => r.tag_uid),
    ["04010203040503", "04010203040502", "04010203040501"],
  );
  for (const record of state.records) {
    assert.equal(record.lat, null);
    assert.equal(record.lon, null);
    assert.equal(record.accuracy_m, null);
    assert.equal(record.location_status, "unavailable");
    assert.equal(record.hdop, null);
    assert.equal(record.sats, null);
    assert.equal(record.battery_mv, null);
  }
  assert.match(state.banner.title, /已記錄成功/);
});

test("無定位仍存、不填假值、不拿過舊位置冒充（含關定位 15 秒）、存檔後不回頭補改", async () => {
  let nowMs = Date.parse("2026-12-19T06:00:00.000Z");
  let watchSuccess = null;
  let watchError = null;

  const fakeGeolocation = {
    watchPosition(onSuccess, onError) {
      watchSuccess = onSuccess;
      watchError = onError;
      return 1;
    },
    clearWatch() {},
    getCurrentPosition() {
      assert.fail("刷卡時不得呼叫 getCurrentPosition 阻塞存檔");
    },
  };

  const store = createMemoryTapStore();
  const reader = new FakeNdefReader();
  const tracker = new LocationTracker({
    geolocation: fakeGeolocation,
    now: () => nowMs,
  });

  const controller = new TapController({
    store,
    createNdefReader: () => reader,
    isSecureContext: true,
    locationTracker: tracker,
    now: () => nowMs,
  });

  await controller.init();
  await controller.startScanning();

  // 情境 1：尚未取得定位仍必須立即落盤，且無假值
  reader.emit("reading", { serialNumber: "04:11:22:33:44:55:66" });
  await controller.waitForPendingSaves();

  let state = controller.getState();
  assert.equal(state.totalCount, 1);
  assert.equal(state.records[0].tag_uid, "04112233445566");
  assert.equal(state.records[0].lat, null);
  assert.equal(state.records[0].lon, null);
  assert.equal(state.records[0].accuracy_m, null);
  assert.equal(state.records[0].hdop, null);
  assert.equal(state.records[0].sats, null);
  assert.equal(state.records[0].battery_mv, null);
  assert.match(state.banner.title, /已記錄成功/);
  assert.match(state.banner.detail, /無定位/);

  // 情境 2：取得新鮮合成座標後刷卡，記錄座標與誤差；同時第 1 筆絕對不被回頭補改
  nowMs += 2_000;
  watchSuccess({
    coords: { latitude: 25.0, longitude: 121.0, accuracy: 8.4 },
    timestamp: nowMs - 1_000,
  });

  reader.emit("reading", { serialNumber: "04:aa:bb:cc:dd:ee:02" });
  await controller.waitForPendingSaves();

  state = controller.getState();
  assert.equal(state.totalCount, 2);
  assert.equal(state.records[0].lat, 25.0);
  assert.equal(state.records[0].lon, 121.0);
  assert.equal(state.records[0].accuracy_m, 8.4);
  assert.equal(state.records[0].hdop, null);
  assert.equal(state.records[0].sats, null);
  assert.equal(state.records[0].battery_mv, null);
  // 確認第 1 筆仍保持無定位（不回頭補改）
  assert.equal(state.records[1].seq, 1);
  assert.equal(state.records[1].lat, null);
  assert.equal(state.records[1].lon, null);

  // 情境 3：關掉手機定位、經過 15 秒（超過 10 秒新鮮度視窗）再刷 → 立即存為無定位，絕不拿舊座標冒充
  nowMs += Math.max(15_000, MAX_LOCATION_AGE_MS + 5_000);
  reader.emit("reading", { serialNumber: "04:aa:bb:cc:dd:ee:03" });
  await controller.waitForPendingSaves();

  state = controller.getState();
  assert.equal(state.totalCount, 3);
  assert.equal(state.records[0].lat, null);
  assert.equal(state.records[0].lon, null);
  assert.equal(state.records[0].accuracy_m, null);
  assert.equal(state.records[0].location_status, "stale");
  // 第 2 筆原本座標仍保留不變
  assert.equal(state.records[1].lat, 25.0);
  assert.equal(state.records[1].lon, 121.0);

  // 情境 4：定位權限被拒仍可立即存檔為無定位
  watchError({ code: 1 });
  nowMs += 1_000;
  reader.emit("reading", { serialNumber: "04:aa:bb:cc:dd:ee:04" });
  await controller.waitForPendingSaves();

  state = controller.getState();
  assert.equal(state.totalCount, 4);
  assert.equal(state.records[0].lat, null);
  assert.equal(state.records[0].location_status, "permission_denied");

  // 直接驗證 validatePositionSnapshot 拒絕過舊時間戳記
  const staleCheck = validatePositionSnapshot(
    { coords: { latitude: 1.0, longitude: 2.0, accuracy: 5 }, timestamp: nowMs - 20_000 },
    nowMs,
  );
  assert.deepEqual(staleCheck, { ok: false, status: "stale" });
});

test("按開始時呼叫持久化儲存請求（navigator.storage.persist），被拒或失敗不影響刷卡", async () => {
  // 案例 A：回傳 false（被拒絕）仍正常啟動並可刷卡存檔
  {
    let persistCalls = 0;
    const reader = new FakeNdefReader();
    const controller = new TapController({
      store: createMemoryTapStore(),
      createNdefReader: () => reader,
      isSecureContext: true,
      requestPersistentStorage: async () => {
        persistCalls += 1;
        return false;
      },
    });

    await controller.init();
    await controller.startScanning();
    assert.equal(persistCalls, 1);
    assert.equal(controller.getState().status, "scanning");

    reader.emit("reading", { serialNumber: "aa:bb:cc:dd" });
    await controller.waitForPendingSaves();
    assert.equal(controller.getState().totalCount, 1);
  }

  // 案例 B：拋出例外仍不影響啟動與刷卡存檔
  {
    let persistCalls = 0;
    const reader = new FakeNdefReader();
    const controller = new TapController({
      store: createMemoryTapStore(),
      createNdefReader: () => reader,
      isSecureContext: true,
      requestPersistentStorage: async () => {
        persistCalls += 1;
        throw new Error("persist rejected");
      },
    });

    await controller.init();
    await controller.startScanning();
    assert.equal(persistCalls, 1);
    assert.equal(controller.getState().status, "scanning");

    reader.emit("reading", { serialNumber: "11:22:33:44" });
    await controller.waitForPendingSaves();
    assert.equal(controller.getState().totalCount, 1);
  }
});

test("連刷兩次得兩筆（不做防連發，最新一筆在最上面）", async () => {
  let nowMs = Date.parse("2026-12-19T07:00:00.000Z");
  const store = createMemoryTapStore();
  const reader = new FakeNdefReader();
  const controller = new TapController({
    store,
    createNdefReader: () => reader,
    isSecureContext: true,
    locationTracker: new LocationTracker({ geolocation: null, now: () => nowMs }),
    now: () => nowMs,
  });

  await controller.init();
  await controller.startScanning();

  // 間隔 0.1 秒連刷同一張標籤兩次
  reader.emit("reading", { serialNumber: "11:22:33:44" });
  nowMs += 100;
  reader.emit("reading", { serialNumber: "11:22:33:44" });
  await controller.waitForPendingSaves();

  const state = controller.getState();
  assert.equal(state.totalCount, 2);
  assert.equal(state.records.length, 2);
  assert.equal(state.records[0].seq, 2);
  assert.equal(state.records[1].seq, 1);
  assert.equal(state.records[0].tag_uid, "11223344");
  assert.equal(state.records[1].tag_uid, "11223344");
  assert.notEqual(state.records[0].utc_time, state.records[1].utc_time);
});

test("重新載入後資料還在（IndexedDB 只增不刪不改，且接續序號）", async () => {
  const fakeIdb = createFakeIndexedDb();
  let nowMs = Date.parse("2026-12-19T08:00:00.000Z");

  // 驗證儲存介面沒有刪除、清空或覆寫方法
  const store1 = createIndexedDbTapStore(fakeIdb);
  assert.equal("delete" in store1, false);
  assert.equal("clear" in store1, false);
  assert.equal("put" in store1, false);
  assert.equal("update" in store1, false);

  const reader1 = new FakeNdefReader();
  const controller1 = new TapController({
    store: store1,
    createNdefReader: () => reader1,
    isSecureContext: true,
    locationTracker: new LocationTracker({ geolocation: null, now: () => nowMs }),
    now: () => nowMs,
  });

  await controller1.init();
  await controller1.startScanning();
  reader1.emit("reading", { serialNumber: "aa:bb:cc:01" });
  nowMs += 1_000;
  reader1.emit("reading", { serialNumber: "aa:bb:cc:02" });
  await controller1.waitForPendingSaves();
  controller1.destroy();

  // 模擬關閉網頁後重新開啟（全新的 store 與 controller 實例）
  const store2 = createIndexedDbTapStore(fakeIdb);
  const reader2 = new FakeNdefReader();
  const controller2 = new TapController({
    store: store2,
    createNdefReader: () => reader2,
    isSecureContext: true,
    locationTracker: new LocationTracker({ geolocation: null, now: () => nowMs }),
    now: () => nowMs,
  });

  await controller2.init();
  let reloaded = controller2.getState();
  assert.equal(reloaded.totalCount, 2);
  assert.equal(reloaded.records[0].seq, 2);
  assert.equal(reloaded.records[0].tag_uid, "AABBCC02");
  assert.equal(reloaded.records[1].seq, 1);
  assert.equal(reloaded.records[1].tag_uid, "AABBCC01");

  // 重開後再刷第 3 筆，序號必須接續為 3
  await controller2.startScanning();
  nowMs += 1_000;
  reader2.emit("reading", { serialNumber: "aa:bb:cc:03" });
  await controller2.waitForPendingSaves();

  reloaded = controller2.getState();
  assert.equal(reloaded.totalCount, 3);
  assert.equal(reloaded.records[0].seq, 3);
  assert.equal(reloaded.records[0].tag_uid, "AABBCC03");
});

test("各種錯誤提示皆用白話說明且絕不無聲失敗、儲存失敗不顯示成功", async () => {
  // 1. 非 HTTPS 環境
  {
    const c = new TapController({
      store: createMemoryTapStore(),
      createNdefReader: () => new FakeNdefReader(),
      isSecureContext: false,
    });
    await c.init();
    await c.startScanning();
    const s = c.getState();
    assert.equal(s.status, "error");
    assert.equal(s.banner.kind, "error");
    assert.match(s.banner.title, /HTTPS/);
  }

  // 2. 不支援 NFC
  {
    const c = new TapController({
      store: createMemoryTapStore(),
      createNdefReader: () => null,
      isSecureContext: true,
    });
    await c.init();
    await c.startScanning();
    const s = c.getState();
    assert.equal(s.status, "error");
    assert.match(s.banner.detail, /Android Chrome/);
  }

  // 3. NFC 沒開
  {
    const reader = new FakeNdefReader(() =>
      Promise.reject(Object.assign(new Error("NFC adapter disabled"), { name: "NotSupportedError" })),
    );
    const c = new TapController({
      store: createMemoryTapStore(),
      createNdefReader: () => reader,
      isSecureContext: true,
    });
    await c.init();
    await c.startScanning();
    const s = c.getState();
    assert.equal(s.status, "error");
    assert.match(s.banner.title, /NFC 可能沒有開啟/);
    assert.match(s.banner.detail, /設定/);
  }

  // 4. 拒絕權限
  {
    const reader = new FakeNdefReader(() =>
      Promise.reject(Object.assign(new Error("Permission denied"), { name: "NotAllowedError" })),
    );
    const c = new TapController({
      store: createMemoryTapStore(),
      createNdefReader: () => reader,
      isSecureContext: true,
    });
    await c.init();
    await c.startScanning();
    const s = c.getState();
    assert.equal(s.status, "error");
    assert.match(s.banner.title, /尚未允許 NFC 權限/);
    assert.match(s.banner.detail, /網址列/);
  }

  // 5. 讀不到標籤（readingerror 與空 UID）
  {
    const reader = new FakeNdefReader();
    const c = new TapController({
      store: createMemoryTapStore(),
      createNdefReader: () => reader,
      isSecureContext: true,
    });
    await c.init();
    await c.startScanning();

    reader.emit("readingerror");
    let s = c.getState();
    assert.equal(s.banner.kind, "error");
    assert.match(s.banner.title, /讀不到標籤/);
    assert.equal(s.totalCount, 0);

    reader.emit("reading", { serialNumber: "" });
    await c.waitForPendingSaves();
    s = c.getState();
    assert.equal(s.banner.kind, "error");
    assert.match(s.banner.title, /UID/);
    assert.equal(s.totalCount, 0);
  }

  // 6. 儲存失敗（QuotaExceededError）：不得顯示成功，總筆數不得增加
  {
    const failingIdb = createFakeIndexedDb({
      failOnAdd: Object.assign(new Error("Quota exceeded"), { name: "QuotaExceededError" }),
    });
    const reader = new FakeNdefReader();
    const c = new TapController({
      store: createIndexedDbTapStore(failingIdb),
      createNdefReader: () => reader,
      isSecureContext: true,
    });
    await c.init();
    await c.startScanning();

    reader.emit("reading", { serialNumber: "04:aa:bb:cc:dd:ee:09" });
    await c.waitForPendingSaves();

    const s = c.getState();
    assert.equal(s.totalCount, 0);
    assert.equal(s.records.length, 0);
    assert.equal(s.banner.kind, "error");
    assert.match(s.banner.title, /空間不足|沒有存下來/);
  }

  // 7. IndexedDB 不可用（啟動載入即回報錯誤，不無聲失敗）
  {
    const c = new TapController({
      store: createIndexedDbTapStore(null),
      createNdefReader: () => new FakeNdefReader(),
      isSecureContext: true,
    });
    await c.init();
    const s = c.getState();
    assert.equal(s.banner.kind, "error");
    assert.match(s.banner.title, /儲存空間/);
  }
});
