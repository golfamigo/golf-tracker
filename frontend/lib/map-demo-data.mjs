/**
 * 第 4 步示範模式（/map?demo=1）固定假資料。
 *
 * - 參考公開球場位置：揚昇高爾夫鄉村俱樂部（桃園市楊梅區，24.880°N, 121.157°E 附近），
 *   所有座標皆為人工編造之合成測試資料，絕無任何真實刷卡紀錄。
 * - 共 2 天、24 筆事件，完整涵蓋：
 *   一般球桿、罰桿貼紙、未綁定標籤、無定位紀錄、時間不明紀錄、
 *   距離很近的連續推桿（2–4 碼）、換桿重複點（相距約 1 公尺）、果嶺到下一洞發球台連線。
 * - 僅於前端記憶體操作，重新整理後恢復，絕不呼叫任何 /api/，絕不寫入資料庫。
 */

import { computeMapSegments } from "./map-geometry.mjs";

export const DEMO_COURSE_LABEL = "揚昇高爾夫鄉村俱樂部（示範合成資料）";

const DEMO_DEVICE_PHONE = "phone-00000000-0000-4000-8000-000000000001";
const DEMO_DEVICE_HW = "hw-demo-synthetic-01";

function makeDemoEvent(overrides) {
  const hasLocation = overrides.original_lat !== null && overrides.original_lon !== null;
  return {
    id: overrides.id,
    device_id: overrides.device_id ?? DEMO_DEVICE_PHONE,
    source: overrides.source ?? "phone",
    boot_id: overrides.boot_id ?? 0,
    seq: overrides.seq ?? overrides.id,
    received_at: overrides.received_at ?? overrides.utc_time ?? "2026-12-21T01:30:00Z",
    utc_time: overrides.utc_time,
    tag_uid: overrides.tag_uid,
    tag_name: overrides.tag_name,
    tag_kind: overrides.tag_kind,
    club_category: overrides.club_category,
    tag_disabled: overrides.tag_disabled ?? (overrides.tag_kind ? false : null),
    original_lat: overrides.original_lat,
    original_lon: overrides.original_lon,
    current_lat: overrides.original_lat,
    current_lon: overrides.original_lon,
    has_location: hasLocation,
    is_moved: false,
    is_hidden: false,
    accuracy_m: hasLocation ? (overrides.accuracy_m ?? 4.5) : null,
    hdop: overrides.hdop ?? null,
    position_updated_at: null,
    visibility_updated_at: null,
  };
}

/**
 * 兩天共 24 筆人工編造示範資料（Day 1: 14 筆，Day 2: 10 筆）。
 */
const RAW_DEMO_DAYS = Object.freeze({
  "2026-12-21": Object.freeze({
    timed: Object.freeze([
      // 第 1 洞開球（俱樂部北側球道，朝北推進）
      makeDemoEvent({
        id: 101,
        seq: 1,
        utc_time: "2026-12-21T00:02:10Z", // 08:02:10 Taipei
        tag_uid: "04D001000001",
        tag_name: "1 號木",
        tag_kind: "club",
        club_category: "wood",
        original_lat: 24.88125,
        original_lon: 121.15735,
      }),
      // 第 1 洞第二桿：拿 7 號鐵看距離（換桿重複點 1/2）
      makeDemoEvent({
        id: 102,
        seq: 2,
        utc_time: "2026-12-21T00:06:30Z",
        tag_uid: "04D001000007",
        tag_name: "7 號鐵",
        tag_kind: "club",
        club_category: "iron",
        original_lat: 24.88295,
        original_lon: 121.15678,
      }),
      // 35 秒後原地換拿 6 號鐵（換桿重複點 2/2，距離約 1.2 公尺）
      makeDemoEvent({
        id: 103,
        seq: 3,
        utc_time: "2026-12-21T00:07:05Z",
        tag_uid: "04D001000006",
        tag_name: "6 號鐵",
        tag_kind: "club",
        club_category: "iron",
        original_lat: 24.88296,
        original_lon: 121.15679,
      }),
      // 果嶺邊短切
      makeDemoEvent({
        id: 104,
        seq: 4,
        utc_time: "2026-12-21T00:11:20Z",
        tag_uid: "04D001000013",
        tag_name: "SW 挖起桿",
        tag_kind: "club",
        club_category: "wedge",
        original_lat: 24.88405,
        original_lon: 121.15625,
      }),
      // 果嶺連續 3 推（彼此相距僅 2–4 碼，測試近距離點位選取）
      makeDemoEvent({
        id: 105,
        seq: 5,
        utc_time: "2026-12-21T00:14:00Z",
        tag_uid: "04D001000015",
        tag_name: "推桿",
        tag_kind: "club",
        club_category: "putter",
        original_lat: 24.88422,
        original_lon: 121.15616,
      }),
      makeDemoEvent({
        id: 106,
        seq: 6,
        utc_time: "2026-12-21T00:15:10Z",
        tag_uid: "04D001000015",
        tag_name: "推桿",
        tag_kind: "club",
        club_category: "putter",
        original_lat: 24.88425,
        original_lon: 121.15618,
      }),
      makeDemoEvent({
        id: 107,
        seq: 7,
        utc_time: "2026-12-21T00:15:45Z",
        tag_uid: "04D001000015",
        tag_name: "推桿",
        tag_kind: "club",
        club_category: "putter",
        original_lat: 24.884265,
        original_lon: 121.15619,
      }),
      // 下一洞發球台（果嶺到下一洞發球台照樣連線）
      makeDemoEvent({
        id: 108,
        seq: 8,
        utc_time: "2026-12-21T00:20:00Z",
        tag_uid: "04D001000001",
        tag_name: "1 號木",
        tag_kind: "club",
        club_category: "wood",
        original_lat: 24.88412,
        original_lon: 121.15548,
      }),
      // 罰桿貼紙（拋球位置，使用不同圖示且照順序連線，不計分）
      makeDemoEvent({
        id: 109,
        seq: 9,
        utc_time: "2026-12-21T00:24:15Z",
        tag_uid: "04D001000099",
        tag_name: "罰桿貼紙",
        tag_kind: "penalty",
        club_category: null,
        original_lat: 24.88255,
        original_lon: 121.15562,
      }),
      // 罰桿拋球後接續擊球
      makeDemoEvent({
        id: 110,
        seq: 10,
        utc_time: "2026-12-21T00:24:50Z",
        tag_uid: "04D001000005",
        tag_name: "5 號鐵",
        tag_kind: "club",
        club_category: "iron",
        original_lat: 24.88252,
        original_lon: 121.15564,
      }),
      // 未綁定球桿（顯示「未綁定」）
      makeDemoEvent({
        id: 111,
        seq: 11,
        utc_time: "2026-12-21T00:29:10Z",
        tag_uid: "04D0010000FF",
        tag_name: null,
        tag_kind: null,
        club_category: null,
        original_lat: 24.88142,
        original_lon: 121.15595,
      }),
      // 無定位紀錄（只列在清單，不畫點、不連線、不可拖曳）
      makeDemoEvent({
        id: 112,
        seq: 12,
        utc_time: "2026-12-21T00:32:00Z",
        tag_uid: "04D001000011",
        tag_name: "PW 挖起桿",
        tag_kind: "club",
        club_category: "wedge",
        original_lat: null,
        original_lon: null,
      }),
      // 進洞前推桿
      makeDemoEvent({
        id: 113,
        seq: 13,
        utc_time: "2026-12-21T00:35:00Z",
        tag_uid: "04D001000015",
        tag_name: "推桿",
        tag_kind: "club",
        club_category: "putter",
        original_lat: 24.88122,
        original_lon: 121.15608,
      }),
    ]),
    unknownTime: Object.freeze([
      // 時間不明紀錄（utc_time 為空，依 received_at 歸入 2026-12-21，不連線）
      makeDemoEvent({
        id: 114,
        device_id: DEMO_DEVICE_HW,
        source: "hardware",
        boot_id: 2,
        seq: 0,
        received_at: "2026-12-21T01:40:00Z",
        utc_time: null,
        tag_uid: "04D001000009",
        tag_name: "9 號鐵",
        tag_kind: "club",
        club_category: "iron",
        original_lat: 24.8818,
        original_lon: 121.1563,
      }),
    ]),
  }),
  "2026-12-20": Object.freeze({
    timed: Object.freeze([
      makeDemoEvent({
        id: 201,
        seq: 21,
        utc_time: "2026-12-20T01:10:00Z", // 09:10:00 Taipei
        tag_uid: "04D001000001",
        tag_name: "1 號木",
        tag_kind: "club",
        club_category: "wood",
        original_lat: 24.88135,
        original_lon: 121.15815,
      }),
      makeDemoEvent({
        id: 202,
        seq: 22,
        utc_time: "2026-12-20T01:14:20Z",
        tag_uid: "04D001000003",
        tag_name: "3 號木",
        tag_kind: "club",
        club_category: "wood",
        original_lat: 24.88285,
        original_lon: 121.15782,
      }),
      // 換桿重複點（8 號鐵 -> 7 號鐵）
      makeDemoEvent({
        id: 203,
        seq: 23,
        utc_time: "2026-12-20T01:18:10Z",
        tag_uid: "04D001000008",
        tag_name: "8 號鐵",
        tag_kind: "club",
        club_category: "iron",
        original_lat: 24.88378,
        original_lon: 121.15752,
      }),
      makeDemoEvent({
        id: 204,
        seq: 24,
        utc_time: "2026-12-20T01:18:45Z",
        tag_uid: "04D001000007",
        tag_name: "7 號鐵",
        tag_kind: "club",
        club_category: "iron",
        original_lat: 24.883795,
        original_lon: 121.15753,
      }),
      // 罰桿貼紙
      makeDemoEvent({
        id: 205,
        seq: 25,
        utc_time: "2026-12-20T01:22:00Z",
        tag_uid: "04D001000099",
        tag_name: "罰桿貼紙",
        tag_kind: "penalty",
        club_category: null,
        original_lat: 24.88435,
        original_lon: 121.15725,
      }),
      // 未綁定球桿
      makeDemoEvent({
        id: 206,
        seq: 26,
        utc_time: "2026-12-20T01:23:10Z",
        tag_uid: "04D0010000EE",
        tag_name: null,
        tag_kind: null,
        club_category: null,
        original_lat: 24.88438,
        original_lon: 121.15722,
      }),
      // 連續兩推（相距約 3 碼）
      makeDemoEvent({
        id: 207,
        seq: 27,
        utc_time: "2026-12-20T01:27:00Z",
        tag_uid: "04D001000015",
        tag_name: "推桿",
        tag_kind: "club",
        club_category: "putter",
        original_lat: 24.88462,
        original_lon: 121.15705,
      }),
      makeDemoEvent({
        id: 208,
        seq: 28,
        utc_time: "2026-12-20T01:28:05Z",
        tag_uid: "04D001000015",
        tag_name: "推桿",
        tag_kind: "club",
        club_category: "putter",
        original_lat: 24.884645,
        original_lon: 121.157065,
      }),
      // 無定位紀錄
      makeDemoEvent({
        id: 209,
        seq: 29,
        utc_time: "2026-12-20T01:30:00Z",
        tag_uid: "04D001000011",
        tag_name: "PW 挖起桿",
        tag_kind: "club",
        club_category: "wedge",
        original_lat: null,
        original_lon: null,
      }),
    ]),
    unknownTime: Object.freeze([
      makeDemoEvent({
        id: 210,
        device_id: DEMO_DEVICE_HW,
        source: "hardware",
        boot_id: 1,
        seq: 0,
        received_at: "2026-12-20T02:00:00Z",
        utc_time: null,
        tag_uid: "04D001000008",
        tag_name: "8 號鐵",
        tag_kind: "club",
        club_category: "iron",
        original_lat: 24.8832,
        original_lon: 121.1576,
      }),
    ]),
  }),
});

function cloneEvent(ev) {
  return { ...ev };
}

/**
 * 依當日事件計算日摘要統計。
 *
 * @param {string} date
 * @param {Array<any>} timedEvents
 * @param {Array<any>} unknownTimeEvents
 */
export function buildDaySummary(date, timedEvents, unknownTimeEvents) {
  const plottable = timedEvents.filter((e) => e.has_location && !e.is_hidden).length;
  const hidden =
    timedEvents.filter((e) => e.is_hidden).length +
    unknownTimeEvents.filter((e) => e.is_hidden).length;
  const noLocation = timedEvents.filter((e) => !e.has_location).length;
  return {
    date,
    total_events: timedEvents.length + unknownTimeEvents.length,
    plottable_events: plottable,
    hidden_events: hidden,
    no_location_events: noLocation,
    unknown_time_events: unknownTimeEvents.length,
  };
}

/**
 * 建立全新的示範模式記憶體狀態（每次重新整理皆從頭恢復）。
 */
export function createDemoMapStore() {
  const detailsByDate = {};
  const dates = Object.keys(RAW_DEMO_DAYS).sort((a, b) => b.localeCompare(a));
  for (const date of dates) {
    const raw = RAW_DEMO_DAYS[date];
    const events = raw.timed.map(cloneEvent);
    const unknownTime = raw.unknownTime.map(cloneEvent);
    detailsByDate[date] = {
      date,
      timezone: "Asia/Taipei",
      events,
      unknown_time_events: unknownTime,
      segments: computeMapSegments(events),
    };
  }
  const days = dates.map((date) =>
    buildDaySummary(
      date,
      detailsByDate[date].events,
      detailsByDate[date].unknown_time_events,
    ),
  );
  return { days, detailsByDate };
}

/**
 * 在純記憶體中套用示範模式的 move / reset / hide / show，回傳更新後的事件（絕不呼叫 /api/）。
 *
 * @param {any} event
 * @param {{ action: "move" | "reset" | "hide" | "show", lat?: number | null, lon?: number | null }} payload
 */
export function applyInMemoryAdjustment(event, payload) {
  const nowIso = new Date().toISOString();
  if (payload.action === "move") {
    if (!event.has_location) {
      throw new Error("沒有定位的紀錄無法移動");
    }
    return {
      ...event,
      current_lat: payload.lat,
      current_lon: payload.lon,
      is_moved: true,
      position_updated_at: nowIso,
    };
  }
  if (payload.action === "reset") {
    return {
      ...event,
      current_lat: event.original_lat,
      current_lon: event.original_lon,
      is_moved: false,
      position_updated_at: nowIso,
    };
  }
  if (payload.action === "hide") {
    return {
      ...event,
      is_hidden: true,
      visibility_updated_at: nowIso,
    };
  }
  if (payload.action === "show") {
    return {
      ...event,
      is_hidden: false,
      visibility_updated_at: nowIso,
    };
  }
  throw new Error("不支援的調整動作");
}
