import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  DEFAULT_TILE_SOURCE_ID,
  MAP_TILE_SOURCES,
  ROUTE_CASING_LAYER_ID,
  ROUTE_LINE_LAYER_ID,
  ROUTE_SOURCE_ID,
  buildRasterMapStyle,
  getAlternateTileSource,
  getEnabledMapTileSources,
  getMapTileSource,
  isAerialTileUrl,
} from "../lib/map-tiles.mjs";
import {
  EARTH_RADIUS_M,
  METERS_PER_YARD,
  compareTimedEvents,
  computeAdjacentSegments,
  computeMapSegments,
  findNearbyVisibleEvents,
  getMapEventLabel,
  getTaipeiDateString,
  metersToDisplayYards,
  sphericalDistanceMeters,
  sphericalDistanceYards,
} from "../lib/map-geometry.mjs";
import {
  applyInMemoryAdjustment,
  createDemoMapStore,
} from "../lib/map-demo-data.mjs";
import { createMapAdjustmentManager } from "../lib/map-controller.mjs";
import {
  ACTIVE_CACHE_NAME,
  shouldHandleOfflineCache,
} from "../lib/sw-cache.mjs";

test("Step 4: tile source config defaults to NLSC PHOTO2, disables Esri by default, and embeds route layers in initial style", () => {
  const defaultSrc = getMapTileSource(DEFAULT_TILE_SOURCE_ID);
  assert.equal(defaultSrc.id, "nlsc_photo2");
  assert.equal(
    defaultSrc.tileUrl,
    "https://wmts.nlsc.gov.tw/wmts/PHOTO2/default/GoogleMapsCompatible/{z}/{y}/{x}",
  );
  assert.equal(defaultSrc.maxZoom, 19);
  assert.equal(defaultSrc.isBackup, false);
  assert.equal(defaultSrc.enabled, true);
  assert.match(defaultSrc.attribution, /國土測繪中心/);

  // Esri 保留為備用設定但預設停用，畫面不提供切換
  const esriCfg = MAP_TILE_SOURCES.find((s) => s.id === "esri_imagery");
  assert.ok(esriCfg);
  assert.equal(esriCfg.isBackup, true);
  assert.equal(esriCfg.enabled, false);
  assert.deepEqual(
    getEnabledMapTileSources().map((s) => s.id),
    ["nlsc_photo2"],
  );
  assert.equal(getMapTileSource("esri_imagery").id, "nlsc_photo2");
  assert.equal(getAlternateTileSource(defaultSrc.id), null);

  const style = buildRasterMapStyle(defaultSrc);
  assert.equal(style.version, 8);
  assert.equal(style.sources.aerial.maxzoom, 19);
  assert.equal(style.sources.aerial.tiles[0], defaultSrc.tileUrl);
  // 連線資料源與圖層直接內建於初始樣式，不等待空照圖磚載入
  assert.ok(style.sources[ROUTE_SOURCE_ID]);
  assert.ok(style.layers.some((l) => l.id === ROUTE_CASING_LAYER_ID));
  assert.ok(style.layers.some((l) => l.id === ROUTE_LINE_LAYER_ID));

  assert.equal(
    isAerialTileUrl(
      "https://wmts.nlsc.gov.tw/wmts/PHOTO2/default/GoogleMapsCompatible/18/112356/219295",
    ),
    true,
  );
  assert.equal(
    isAerialTileUrl(
      "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/18/112356/219295",
    ),
    true,
  );
  assert.equal(isAerialTileUrl("https://golf.fatelie.com/map"), false);
});

test("Step 4: Taipei midnight bucketing, sorting tie-break, and spherical distance known answers", () => {
  // Asia/Taipei 跨午夜切換：15:59:59Z 屬前一天，16:00:00Z 屬當天
  assert.equal(getTaipeiDateString("2026-12-20T15:59:59Z"), "2026-12-20");
  assert.equal(getTaipeiDateString("2026-12-20T16:00:00Z"), "2026-12-21");

  // 同時間依 id ASC 排序
  const sorted = [
    { id: 30, utc_time: "2026-12-21T01:00:00Z" },
    { id: 10, utc_time: "2026-12-21T01:00:00Z" },
    { id: 20, utc_time: "2026-12-21T00:59:59Z" },
  ].sort(compareTimedEvents);
  assert.deepEqual(
    sorted.map((e) => e.id),
    [20, 10, 30],
  );

  // 與後端 test_step4.py 相同的球面距離已知答案
  assert.equal(sphericalDistanceYards(24.88032, 121.15704, 24.88032, 121.15704), 0);
  const oneDegM = sphericalDistanceMeters(0, 0, 1, 0);
  assert.ok(Math.abs(oneDegM - (Math.PI / 180) * EARTH_RADIUS_M) < 1e-6);
  assert.equal(sphericalDistanceYards(0, 0, 1, 0), 121604);
  assert.equal(sphericalDistanceYards(0, 0, 0, 0.001), 122);

  // 2.5 碼採 half-up 進位為 3 碼（前後端一致）
  assert.equal(metersToDisplayYards(2.5 * METERS_PER_YARD), 3);
  assert.equal(metersToDisplayYards(200 * METERS_PER_YARD), 200);

  const dlat250m = (250 / EARTH_RADIUS_M) * (180 / Math.PI);
  assert.equal(
    sphericalDistanceYards(24.88032, 121.15704, 24.88032 + dlat250m, 121.15704),
    273,
  );
});

test("Step 4: demo dataset covers >=2 days, >=20 events, all required scenarios, and zero API calls", async () => {
  const store = createDemoMapStore();
  assert.ok(store.days.length >= 2, "demo data must have at least 2 days");
  const allTimed = Object.values(store.detailsByDate).flatMap((d) => d.events);
  const allUnknown = Object.values(store.detailsByDate).flatMap(
    (d) => d.unknown_time_events,
  );
  const totalCount = allTimed.length + allUnknown.length;
  assert.ok(totalCount >= 20, `expected >= 20 demo events, got ${totalCount}`);

  assert.ok(allTimed.some((e) => e.tag_kind === "penalty"), "must include penalty sticker");
  assert.ok(allTimed.some((e) => e.tag_name === null), "must include unbound tag");
  assert.ok(allTimed.some((e) => !e.has_location), "must include no-location event");
  assert.ok(allUnknown.some((e) => e.utc_time === null), "must include unknown-time event");

  // 檢查連續近距離推桿（<= 5 碼）與換桿重複點（<= 5 公尺）
  const day1 = store.detailsByDate["2026-12-21"];
  const day1Segs = computeMapSegments(day1.events);
  const byPair = new Map(day1Segs.map((s) => [`${s.from_event_id}->${s.to_event_id}`, s]));
  const clubSwitchSeg = byPair.get("102->103");
  assert.ok(clubSwitchSeg && clubSwitchSeg.distance_m <= 5, "must include duplicate club-switch points");
  const closePuttSeg = byPair.get("105->106");
  assert.ok(closePuttSeg && closePuttSeg.distance_yards <= 5, "must include very close consecutive putts");

  // 檢查近距離點位輔助選取
  const nearbyPutts = findNearbyVisibleEvents(day1.events, 105, 15);
  assert.ok(nearbyPutts.length >= 3, "should detect nearby overlapping putts for 360px switcher");

  // 確認標籤文字規則：未綁定顯示「未綁定」、罰桿顯示「罰桿貼紙」
  assert.equal(getMapEventLabel({ tag_name: null, tag_kind: null }), "未綁定");
  assert.equal(getMapEventLabel({ tag_name: "罰桿貼紙", tag_kind: "penalty" }), "罰桿貼紙");

  // 示範模式調整控制器絕不呼叫 postAdjustment / /api/
  let apiCalls = 0;
  const demoManager = createMapAdjustmentManager({
    isDemoMode: true,
    postAdjustment: async () => {
      apiCalls += 1;
      throw new Error("Demo mode must never call API");
    },
  });
  const target = day1.events.find((e) => e.id === 102);
  assert.ok(target);
  const resMove = await demoManager.submit({
    event: target,
    payload: { action: "move", lat: 24.8831, lon: 121.1569 },
  });
  assert.equal(resMove.kind, "ok");
  assert.equal(resMove.event.is_moved, true);
  assert.equal(apiCalls, 0);

  // 移動後隱藏再還原位置：兩者互不影響
  const resHide = await demoManager.submit({
    event: resMove.event,
    payload: { action: "hide" },
  });
  assert.equal(resHide.kind, "ok");
  assert.equal(resHide.event.is_hidden, true);
  assert.equal(resHide.event.is_moved, true);

  const resReset = await demoManager.submit({
    event: resHide.event,
    payload: { action: "reset" },
  });
  assert.equal(resReset.kind, "ok");
  assert.equal(resReset.event.is_moved, false);
  assert.equal(resReset.event.is_hidden, true);
  assert.equal(resReset.event.current_lat, target.original_lat);
  assert.equal(apiCalls, 0);

  // 重新建立 store 即完全恢復原始狀態（模擬重新整理）
  const freshStore = createDemoMapStore();
  const freshTarget = freshStore.detailsByDate["2026-12-21"].events.find((e) => e.id === 102);
  assert.equal(freshTarget.is_moved, false);
  assert.equal(freshTarget.is_hidden, false);
});

test("Step 4: live drag preview and saved segments use the same calculation; hide/show reconnects", () => {
  const store = createDemoMapStore();
  const events = store.detailsByDate["2026-12-21"].events;
  const target = events.find((e) => e.id === 102);
  const newLat = 24.8825;
  const newLon = 121.1571;

  // 拖曳中即時計算（previewCoordsById）
  const previewAdj = computeAdjacentSegments(events, 102, {
    102: { lat: newLat, lon: newLon },
  });
  assert.ok(previewAdj.prevSegment && previewAdj.nextSegment);

  // 儲存後使用同一組計算函式
  const savedEvents = events.map((ev) =>
    ev.id === 102 ? applyInMemoryAdjustment(ev, { action: "move", lat: newLat, lon: newLon }) : ev,
  );
  const savedAdj = computeAdjacentSegments(savedEvents, 102, null);
  assert.equal(savedAdj.prevSegment.distance_yards, previewAdj.prevSegment.distance_yards);
  assert.equal(savedAdj.nextSegment.distance_yards, previewAdj.nextSegment.distance_yards);

  // 隱藏 #102 後，#101 直接連向 #103 並重算碼數
  const hiddenEvents = savedEvents.map((ev) =>
    ev.id === 102 ? applyInMemoryAdjustment(ev, { action: "hide" }) : ev,
  );
  const segsAfterHide = computeMapSegments(hiddenEvents);
  const bridge = segsAfterHide.find((s) => s.from_event_id === 101 && s.to_event_id === 103);
  assert.ok(bridge, "hiding #102 must reconnect #101 directly to #103");
  assert.equal(
    bridge.distance_yards,
    sphericalDistanceYards(
      events[0].current_lat,
      events[0].current_lon,
      events[2].current_lat,
      events[2].current_lon,
    ),
  );
});

test("Step 4: rapid consecutive drags settle on last request; save failure rolls back with retry", async () => {
  const initialEvent = {
    id: 501,
    device_id: "phone-00000000-0000-4000-8000-000000000001",
    source: "phone",
    boot_id: 0,
    seq: 1,
    received_at: "2026-12-21T00:00:00Z",
    utc_time: "2026-12-21T00:00:00Z",
    tag_uid: "04AABB",
    tag_name: "7 號鐵",
    tag_kind: "club",
    club_category: "iron",
    tag_disabled: false,
    original_lat: 24.881,
    original_lon: 121.157,
    current_lat: 24.881,
    current_lon: 121.157,
    has_location: true,
    is_moved: false,
    is_hidden: false,
    accuracy_m: 4,
    hdop: null,
    position_updated_at: null,
    visibility_updated_at: null,
  };

  /** @type {Array<{ resolve: (v: any) => void, payload: any, controller: AbortController }>} */
  const pending = [];
  const manager = createMapAdjustmentManager({
    isDemoMode: false,
    postAdjustment: ({ payload, controller }) =>
      new Promise((resolve) => {
        pending.push({ resolve, payload, controller });
      }),
  });
  manager.seedConfirmedEvents([initialEvent]);

  // 快速連續拖曳兩次：第一次應被中止且標為 superseded，以第二次為準
  const p1 = manager.submit({
    event: initialEvent,
    payload: { action: "move", lat: 24.8815, lon: 121.1572 },
  });
  const p2 = manager.submit({
    event: initialEvent,
    payload: { action: "move", lat: 24.882, lon: 121.1575 },
  });

  assert.equal(pending.length, 2);
  assert.equal(pending[0].controller.signal.aborted, true);
  assert.equal(pending[1].controller.signal.aborted, false);

  pending[0].resolve({ kind: "aborted", status: 0, message: "" });
  pending[1].resolve({
    kind: "ok",
    event: { ...initialEvent, current_lat: 24.882, current_lon: 121.1575, is_moved: true },
    adjustment_id: 9,
    changed: true,
  });

  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1.kind, "superseded");
  assert.equal(r2.kind, "ok");
  assert.equal(r2.event.current_lat, 24.882);

  // 第三次拖曳模擬儲存失敗 -> 回滾到上次成功位置（24.882, 121.1575）並附重試資訊
  const p3 = manager.submit({
    event: r2.event,
    payload: { action: "move", lat: 24.889, lon: 121.159 },
  });
  pending[2].resolve({ kind: "error", status: 503, message: "資料庫暫時無法存取，請稍後再試。" });
  const r3 = await p3;
  assert.equal(r3.kind, "error");
  assert.equal(r3.rolledBackEvent.current_lat, 24.882);
  assert.equal(r3.rolledBackEvent.current_lon, 121.1575);
  assert.deepEqual(r3.retryRequest, {
    eventId: 501,
    payload: { action: "move", lat: 24.889, lon: 121.159 },
  });
});

test("Step 4: Service Worker bumps cache version to v5 and never caches aerial tiles or /api/", async () => {
  assert.equal(ACTIVE_CACHE_NAME, "golf-tracker-shell-v5");
  const swSource = await readFile(new URL("../public/sw.js", import.meta.url), "utf8");
  assert.match(swSource, /const CACHE_NAME = "golf-tracker-shell-v5";/);

  const origin = "https://golf.fatelie.com";
  // 絕不快取空照圖磚（跨源與路徑雙重防護）與 /api/
  assert.equal(
    shouldHandleOfflineCache(
      "https://wmts.nlsc.gov.tw/wmts/PHOTO2/default/GoogleMapsCompatible/18/112356/219295",
      "GET",
      origin,
    ),
    false,
  );
  assert.equal(
    shouldHandleOfflineCache(
      "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/18/112356/219295",
      "GET",
      origin,
    ),
    false,
  );
  assert.equal(
    shouldHandleOfflineCache("https://golf.fatelie.com/api/v1/map/days", "GET", origin),
    false,
  );
  assert.equal(
    shouldHandleOfflineCache(
      "https://golf.fatelie.com/api/v1/events/1/adjustments",
      "POST",
      origin,
    ),
    false,
  );
  // 首頁與靜態檔仍正常走離線殼層快取
  assert.equal(shouldHandleOfflineCache("https://golf.fatelie.com/", "GET", origin), true);
  assert.equal(
    shouldHandleOfflineCache(
      "https://golf.fatelie.com/_next/static/chunks/app.js",
      "GET",
      origin,
    ),
    true,
  );
});
