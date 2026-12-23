/**
 * 第 5 步「成績」示範模式資料與純記憶體互動引擎（?demo=1）。
 *
 * 紅線護欄：
 * - 100% 虛構球場與假資料（位於 Null Island 0°, 0°，不含任何真實球場座標或真實軌跡）。
 * - 絕不呼叫任何 /api/ 端點，也不寫入資料庫或 IndexedDB；重新整理即還原初始狀態。
 * - 涵蓋所有必要情境：待確認建議（換桿＋暫定球）、已處理建議（可查看與還原）、
 *   不確定的點、洞外未計入點、連刷兩次罰桿、未綁定貼紙、漏刷的洞（—）、
 *   以及第 2 場「9 洞連打兩圈（這是兩圈加總）」。
 */

import { sphericalDistanceMeters } from "./map-geometry.mjs";

export const DEMO_SCORECARD_BADGE = "示範資料";

const DEMO_COURSE_18 = {
  course_id: "demo-fictional-18",
  name: "示範虛構高爾夫球場（18 洞）",
  hole_count: 18,
  source: "虛構幾何資料（Null Island 0°,0° 合成座標，非真實球場）",
  attribution: "© OpenStreetMap 貢獻者（實地路線採用時標示）",
  confidence: "high",
  holes: [
    { hole: 1, par: 4, route: [[0.0, -0.0004], [0.0016, -0.0005], [0.0032, -0.0004]], greens: [{ label: "left", lat: 0.00325, lon: -0.00058 }, { label: "right", lat: 0.00315, lon: -0.00022 }] },
    { hole: 2, par: 5, route: [[0.0036, -0.0006], [0.0037, -0.0026], [0.0036, -0.0048]], greens: [{ label: "single", lat: 0.0036, lon: -0.0048 }] },
    { hole: 3, par: 3, route: [[0.0032, -0.0052], [0.0018, -0.0052]], greens: [{ label: "left", lat: 0.0018, lon: -0.00505 }, { label: "right", lat: 0.0018, lon: -0.00535 }] },
    { hole: 4, par: 4, route: [[0.0014, -0.0056], [0.0014, -0.0074], [0.0028, -0.0082]], greens: [{ label: "single", lat: 0.0028, lon: -0.0082 }] },
    { hole: 5, par: 4, route: [[0.0033, -0.0082], [0.005, -0.0082], [0.0066, -0.008]], greens: [{ label: "left", lat: 0.00665, lon: -0.00816 }, { label: "right", lat: 0.00655, lon: -0.00784 }] },
    { hole: 6, par: 3, route: [[0.007, -0.0076], [0.007, -0.0062]], greens: [{ label: "single", lat: 0.007, lon: -0.0062 }] },
    { hole: 7, par: 5, route: [[0.0066, -0.0058], [0.0066, -0.0036], [0.0058, -0.0016]], greens: [{ label: "left", lat: 0.00595, lon: -0.00155 }, { label: "right", lat: 0.00565, lon: -0.00165 }] },
    { hole: 8, par: 4, route: [[0.0052, -0.0016], [0.0036, -0.002], [0.002, -0.0024]], greens: [{ label: "single", lat: 0.002, lon: -0.0024 }] },
    { hole: 9, par: 4, route: [[0.0016, -0.0022], [0.0004, -0.0018], [-0.001, -0.0012]], greens: [{ label: "left", lat: -0.00095, lon: -0.00104 }, { label: "right", lat: -0.00105, lon: -0.00136 }] },
    { hole: 10, par: 4, route: [[0.0, 0.0004], [0.0016, 0.0005], [0.0032, 0.0004]], greens: [{ label: "left", lat: 0.00325, lon: 0.00022 }, { label: "right", lat: 0.00315, lon: 0.00058 }] },
    { hole: 11, par: 5, route: [[0.0036, 0.0006], [0.0037, 0.0026], [0.0036, 0.0048]], greens: [{ label: "single", lat: 0.0036, lon: 0.0048 }] },
    { hole: 12, par: 3, route: [[0.0032, 0.0052], [0.0018, 0.0052]], greens: [{ label: "left", lat: 0.0018, lon: 0.00535 }, { label: "right", lat: 0.0018, lon: 0.00505 }] },
    { hole: 13, par: 4, route: [[0.0014, 0.0056], [0.0014, 0.0074], [0.0028, 0.0082]], greens: [{ label: "single", lat: 0.0028, lon: 0.0082 }] },
    { hole: 14, par: 4, route: [[0.0033, 0.0082], [0.005, 0.0082], [0.0066, 0.008]], greens: [{ label: "left", lat: 0.00655, lon: 0.00784 }, { label: "right", lat: 0.00665, lon: 0.00816 }] },
    { hole: 15, par: 3, route: [[0.007, 0.0076], [0.007, 0.0062]], greens: [{ label: "single", lat: 0.007, lon: 0.0062 }] },
    { hole: 16, par: 5, route: [[0.0066, 0.0058], [0.0066, 0.0036], [0.0058, 0.0016]], greens: [{ label: "left", lat: 0.00565, lon: 0.00165 }, { label: "right", lat: 0.00595, lon: 0.00155 }] },
    { hole: 17, par: 4, route: [[0.0052, 0.0016], [0.0036, 0.002], [0.002, 0.0024]], greens: [{ label: "single", lat: 0.002, lon: 0.0024 }] },
    { hole: 18, par: 4, route: [[0.0016, 0.0022], [0.0004, 0.0018], [-0.001, 0.0012]], greens: [{ label: "left", lat: -0.00105, lon: 0.00136 }, { label: "right", lat: -0.00095, lon: 0.00104 }] },
  ],
};

const DEMO_COURSE_18_NO_OUTLINE_HOLES = new Set([6, 12, 18]);

/**
 * 依虛構 18 洞球場的路線與果嶺，在 Null Island (0°, 0°) 合成虛構球道圖外框（outlines）。
 * - 涵蓋長洞（第 2、7、11、16 洞 Par 5）、短洞（第 3、15 洞 Par 3）、轉彎洞（第 4、7、13、16 洞）
 * - 保留第 6、12、18 洞沒有球道圖，用來驗證「無圖時回退示意圖且成績照常可用」
 * - 涵蓋 grass（樹林間草地）、fairway、green、green2（certain=false 推測第二果嶺）、
 *   bunker、water、tee、trees、path、unsure（虛線邊界）
 */
function buildDemoCourse18Outlines() {
  const M_PER_DEG = 111_320.0;
  const shapes = [];

  for (const h of DEMO_COURSE_18.holes) {
    if (DEMO_COURSE_18_NO_OUTLINE_HOLES.has(h.hole)) {
      continue;
    }

    const route = h.route;
    const [lat0, lon0] = route[0];
    const [latEnd, lonEnd] = route[route.length - 1];
    const cosLat = Math.cos((lat0 * Math.PI) / 180);

    const toM = (lat, lon) => [(lon - lon0) * cosLat * M_PER_DEG, (lat - lat0) * M_PER_DEG];
    const [tx, ty] = toM(latEnd, lonEnd);
    const L = Math.hypot(tx, ty) || 1;
    const vx = tx / L;
    const vy = ty / L;
    const ux = vy;
    const uy = -vx;

    const uvToLatLon = (u, v) => {
      const mx = u * ux + v * vx;
      const my = u * uy + v * vy;
      return [
        Math.round((lat0 + my / M_PER_DEG) * 1e6) / 1e6,
        Math.round((lon0 + mx / (cosLat * M_PER_DEG)) * 1e6) / 1e6,
      ];
    };
    const toUV = (lat, lon) => {
      const [mx, my] = toM(lat, lon);
      return [mx * ux + my * uy, mx * vx + my * vy];
    };

    const routeUV = route.map(([lat, lon]) => toUV(lat, lon));
    const midU = routeUV.length >= 3 ? routeUV[1][0] : 0;
    const midV = routeUV.length >= 3 ? routeUV[1][1] : L * 0.5;
    const isShort = h.par === 3;
    const isLong = h.par === 5;
    const halfW = isShort ? 20 : isLong ? 28 : 24;

    const rectPoly = (cx, cy, hw, hh) => [
      uvToLatLon(cx - hw, cy - hh),
      uvToLatLon(cx + hw, cy - hh),
      uvToLatLon(cx + hw, cy + hh),
      uvToLatLon(cx - hw, cy + hh),
    ];

    const ellipsePoly = (cx, cy, rx, ry, steps = 10) => {
      const pts = [];
      for (let i = 0; i < steps; i += 1) {
        const a = (2 * Math.PI * i) / steps;
        pts.push(uvToLatLon(cx + Math.cos(a) * rx, cy + Math.sin(a) * ry));
      }
      return pts;
    };

    // 樹林間草地（沿路線彎曲包覆發球台到果嶺）
    const leftSide = [
      uvToLatLon(-halfW * 0.72, -10),
      uvToLatLon(midU - halfW, midV * 0.52),
      uvToLatLon(midU - halfW * 1.05, midV),
      uvToLatLon(midU * 0.55 - halfW, (midV + L) * 0.52),
      uvToLatLon(-halfW * 0.92, L + 16),
    ];
    const rightSide = [
      uvToLatLon(halfW * 0.92, L + 16),
      uvToLatLon(midU * 0.55 + halfW, (midV + L) * 0.52),
      uvToLatLon(midU + halfW * 1.05, midV),
      uvToLatLon(midU + halfW, midV * 0.52),
      uvToLatLon(halfW * 0.72, -10),
    ];
    shapes.push({
      hole: h.hole,
      kind: "grass",
      certain: true,
      est_error_m: 3.0,
      points: [...leftSide, ...rightSide],
    });

    // 長洞加一段內部球道區（fairway）
    if (isLong) {
      const fwHalf = 14;
      shapes.push({
        hole: h.hole,
        kind: "fairway",
        certain: true,
        est_error_m: 2.0,
        points: [
          uvToLatLon(-fwHalf * 0.7, 36),
          uvToLatLon(midU - fwHalf, midV),
          uvToLatLon(-fwHalf * 0.8, L - 28),
          uvToLatLon(fwHalf * 0.8, L - 28),
          uvToLatLon(midU + fwHalf, midV),
          uvToLatLon(fwHalf * 0.7, 36),
        ],
      });
    }

    // 發球台（主發球台＋部分洞附不確定前發球台）
    shapes.push({
      hole: h.hole,
      kind: "tee",
      certain: true,
      est_error_m: 1.5,
      points: rectPoly(0, 0, 6, 4.5),
    });
    if (h.hole === 1 || h.hole === 4) {
      shapes.push({
        hole: h.hole,
        kind: "tee",
        certain: false,
        est_error_m: 4.0,
        points: rectPoly(0, 14, 5, 3.5),
      });
    }

    // 車道（線）
    shapes.push({
      hole: h.hole,
      kind: "path",
      certain: true,
      width: 2.5,
      est_error_m: 1.5,
      points: [
        uvToLatLon(-halfW - 4, -6),
        uvToLatLon(midU - halfW - 3, midV),
        uvToLatLon(-halfW - 4, L + 12),
      ],
    });

    // 水池（短洞、長洞與部分洞）
    if (isShort || isLong || h.hole === 8 || h.hole === 17) {
      const waterU = isShort ? halfW * 0.68 : midU + halfW * 0.65;
      const waterV = isShort ? L * 0.56 : midV + 14;
      shapes.push({
        hole: h.hole,
        kind: "water",
        certain: true,
        est_error_m: 2.0,
        points: ellipsePoly(waterU, waterV, 11, 15, 8),
      });
    }

    // 草地上的樹叢（轉彎洞與長洞內側）
    if (Math.abs(midU) > 10 || isLong) {
      const treeU = midU >= 0 ? midU - halfW * 0.55 : midU + halfW * 0.55;
      shapes.push({
        hole: h.hole,
        kind: "trees",
        certain: true,
        est_error_m: 3.0,
        points: ellipsePoly(treeU, midV, 6.5, 8.5, 8),
      });
    }

    // 沙坑（果嶺前側）
    shapes.push({
      hole: h.hole,
      kind: "bunker",
      certain: true,
      est_error_m: 1.5,
      points: ellipsePoly(-11, L - 16, 6.5, 4.5, 8),
    });
    if (!isShort) {
      shapes.push({
        hole: h.hole,
        kind: "bunker",
        certain: true,
        est_error_m: 1.5,
        points: ellipsePoly(midU + 12, midV - 10, 5.5, 8.0, 8),
      });
    }

    // 果嶺：第 1 個為主果嶺 green；若有第 2 個果嶺則標為推測第二果嶺 green2（certain=false）
    h.greens.forEach((g, idx) => {
      const [gu, gv] = toUV(g.lat, g.lon);
      const isSecond = idx === 1;
      shapes.push({
        hole: h.hole,
        kind: isSecond ? "green2" : "green",
        certain: !isSecond,
        est_error_m: isSecond ? 5.0 : 1.5,
        points: ellipsePoly(gu, gv, isSecond ? 9 : 11, isSecond ? 8 : 10, 10),
      });
    });

    // 不確定的樹林草地邊界線（unsure）
    if (h.hole === 1 || h.hole === 2 || h.hole === 4 || h.hole === 7 || h.hole === 10) {
      shapes.push({
        hole: h.hole,
        kind: "unsure",
        certain: false,
        est_error_m: 6.0,
        points: [
          uvToLatLon(midU + halfW, midV - 24),
          uvToLatLon(midU + halfW * 1.05, midV),
          uvToLatLon(midU * 0.55 + halfW, midV + 26),
        ],
      });
    }
  }

  return shapes;
}

const DEMO_COURSE_18_OUTLINES = buildDemoCourse18Outlines();
const DEMO_COURSE_18_OUTLINE_HOLES = new Set(DEMO_COURSE_18_OUTLINES.map((o) => o.hole));

const DEMO_COURSE_9 = {
  course_id: "demo-fictional-9",
  name: "示範虛構 9 洞球場（兩圈示範）",
  hole_count: 9,
  source: "虛構幾何資料（Null Island 0°,0° 合成座標，非真實球場）",
  attribution: "© OpenStreetMap 貢獻者（實地路線採用時標示）",
  confidence: "high",
  holes: DEMO_COURSE_18.holes.slice(0, 9),
};

const CLUBS = {
  "1W": { tag_uid: "04AA0001", tag_name: "1 號木桿", tag_kind: "club", club_code: "1W", club_category: "wood" },
  "5W": { tag_uid: "04AA0002", tag_name: "5 號木桿", tag_kind: "club", club_code: "5W", club_category: "wood" },
  "7I": { tag_uid: "04AA0003", tag_name: "7 號鐵桿", tag_kind: "club", club_code: "7I", club_category: "iron" },
  "9I": { tag_uid: "04AA0004", tag_name: "9 號鐵桿", tag_kind: "club", club_code: "9I", club_category: "iron" },
  "PW": { tag_uid: "04AA0005", tag_name: "劈起桿 PW", tag_kind: "club", club_code: "PW", club_category: "wedge" },
  "PT": { tag_uid: "04AA0006", tag_name: "推桿", tag_kind: "club", club_code: "PT", club_category: "putter" },
  "PEN": { tag_uid: "04AA9999", tag_name: "罰桿貼紙", tag_kind: "penalty", club_code: null, club_category: null },
  "UNBOUND": { tag_uid: "04DEADBEEF", tag_name: null, tag_kind: null, club_code: null, club_category: null },
};

function makeEvent({
  id,
  seq,
  utcTime,
  clubKey,
  lat,
  lon,
  autoHole,
  autoStatus = "assigned",
  isHidden = false,
  manualHole = null,
}) {
  const meta = CLUBS[clubKey];
  const hasLoc = lat !== null && lon !== null;
  return {
    id,
    device_id: "phone-00000000-0000-4000-8000-000000000001",
    source: "phone",
    boot_id: 0,
    seq,
    received_at: utcTime,
    utc_time: utcTime,
    tag_uid: meta.tag_uid,
    tag_name: meta.tag_name,
    tag_kind: meta.tag_kind,
    club_code: meta.club_code,
    club_category: meta.club_category,
    tag_disabled: meta.tag_kind ? false : null,
    original_lat: lat,
    original_lon: lon,
    current_lat: lat,
    current_lon: lon,
    has_location: hasLoc,
    is_moved: false,
    is_hidden: isHidden,
    accuracy_m: hasLoc ? 4.5 : null,
    hdop: null,
    position_updated_at: null,
    visibility_updated_at: isHidden ? utcTime : null,
    auto_hole: autoHole,
    auto_status: isHidden ? "hidden" : autoStatus,
    auto_confidence: autoStatus === "assigned" ? 0.96 : 0.42,
    inferred_without_location: false,
    drift_guarded: autoStatus === "uncertain",
    manual_hole: manualHole,
    is_hole_overridden: manualHole !== null,
    effective_hole: isHidden ? null : manualHole !== null ? manualHole : autoHole,
    counts_as_stroke: false,
    hole_override_updated_at: manualHole !== null ? utcTime : null,
  };
}

function isoAt(baseMs, offsetSeconds) {
  return new Date(baseMs + offsetSeconds * 1000).toISOString().replace(".000Z", "Z");
}

function buildRound1InitialData() {
  const baseMs = Date.parse("2026-12-22T23:30:00Z"); // 台北 2026-12-23 07:30
  let id = 1001;
  let seq = 1;
  let sec = 0;
  const events = [];

  const push = (clubKey, lat, lon, autoHole, opts = {}) => {
    sec += opts.dt ?? 90;
    const ev = makeEvent({
      id: id++,
      seq: seq++,
      utcTime: isoAt(baseMs, sec),
      clubKey,
      lat,
      lon,
      autoHole,
      autoStatus: opts.autoStatus ?? (autoHole === null ? "uncertain" : autoHole === 0 ? "off_course" : "assigned"),
      isHidden: opts.isHidden ?? false,
    });
    events.push(ev);
    return ev;
  };

  // 會館誤刷（洞外不計 0）
  push("7I", -0.0028, 0.0, 0, { dt: 0, autoStatus: "off_course" });

  for (const h of DEMO_COURSE_18.holes) {
    // 第 6 洞故意漏刷（整洞無紀錄，顯示 —）
    if (h.hole === 6) {
      sec += 360;
      continue;
    }
    const tee = h.route[0];
    const mid = h.route.length >= 3 ? h.route[1] : [(tee[0] + h.route[1][0]) / 2, (tee[1] + h.route[1][1]) / 2];
    const green = h.greens[0];

    if (h.hole === 2) {
      // 第 2 洞含「換桿建議」：5W -> 35 秒後同位置改拿 7I
      push("1W", tee[0], tee[1], 2, { dt: 240 });
      push("5W", mid[0], mid[1], 2, { dt: 140 });
      push("7I", mid[0] + 0.00002, mid[1] + 0.00001, 2, { dt: 35 });
      push("PT", green.lat, green.lon, 2, { dt: 110 });
      push("PT", green.lat + 0.00001, green.lon, 2, { dt: 30 });
      continue;
    }

    if (h.hole === 4) {
      // 第 4 洞含「連刷兩次罰桿（+2）」
      push("1W", tee[0], tee[1], 4, { dt: 240 });
      push("PEN", mid[0], mid[1], 4, { dt: 120 });
      push("PEN", mid[0], mid[1], 4, { dt: 2 });
      push("7I", mid[0] + 0.00004, mid[1], 4, { dt: 45 });
      push("PT", green.lat, green.lon, 4, { dt: 110 });
      push("PT", green.lat + 0.00001, green.lon, 4, { dt: 30 });
      continue;
    }

    if (h.hole === 5) {
      // 第 5 洞含「暫定球合併建議」：開球處同支 1W 連刷 2 次（間隔 55s、距離 2m），隨後 7I 攻果嶺無罰桿
      push("1W", tee[0], tee[1], 5, { dt: 240 });
      push("1W", tee[0] + 0.000018, tee[1] + 0.000005, 5, { dt: 55 });
      push("7I", mid[0], mid[1], 5, { dt: 150 });
      push("PT", green.lat, green.lon, 5, { dt: 110 });
      push("PT", green.lat + 0.00001, green.lon, 5, { dt: 30 });
      continue;
    }

    if (h.hole === 8) {
      // 第 8 洞含 1 筆「不確定的點」＋ 1 筆「未綁定貼紙」
      push("1W", tee[0], tee[1], 8, { dt: 240 });
      push("7I", mid[0] + 0.0006, mid[1] - 0.0006, null, { dt: 110, autoStatus: "uncertain" });
      push("UNBOUND", mid[0], mid[1], 8, { dt: 60 });
      push("PW", green.lat - 0.0001, green.lon, 8, { dt: 80 });
      push("PT", green.lat, green.lon, 8, { dt: 75 });
      continue;
    }

    if (h.hole === 11) {
      // 第 11 洞含 1 筆已處理（已略過保留）換桿建議，供測試「已處理建議可查看與還原」
      push("1W", tee[0], tee[1], 11, { dt: 240 });
      const prevEv = push("5W", mid[0], mid[1], 11, { dt: 140 });
      const currEv = push("9I", mid[0] + 0.000015, mid[1], 11, { dt: 40 });
      push("PT", green.lat, green.lon, 11, { dt: 110 });
      push("PT", green.lat + 0.00001, green.lon, 11, { dt: 30 });
      events._initialResolutions = [
        {
          suggestion_type: "club_switch",
          target_event_id: prevEv.id,
          paired_event_id: currEv.id,
          action: "reject",
          updated_at: isoAt(baseMs, sec + 10),
        },
      ];
      continue;
    }

    // 一般球洞
    const teeClub = h.par === 3 ? "7I" : "1W";
    push(teeClub, tee[0], tee[1], h.hole, { dt: 240 });
    if (h.par >= 4) {
      push("7I", mid[0], mid[1], h.hole, { dt: 140 });
    }
    if (h.par === 5) {
      push("PW", (mid[0] + green.lat) / 2, (mid[1] + green.lon) / 2, h.hole, { dt: 110 });
    }
    push("PT", green.lat, green.lon, h.hole, { dt: 100 });
    push("PT", green.lat + 0.00001, green.lon, h.hole, { dt: 28 });
  }

  const resolutions = {};
  for (const item of events._initialResolutions ?? []) {
    resolutions[`${item.suggestion_type}:${item.target_event_id}:${item.paired_event_id}`] = item;
  }
  delete events._initialResolutions;

  return {
    course: DEMO_COURSE_18,
    events,
    manualDeltas: {},
    resolutions,
  };
}

function buildRound2NineHoleTwoLoopsData() {
  const baseMs = Date.parse("2026-12-20T00:00:00Z"); // 台北 2026-12-20 08:00
  let id = 2001;
  let seq = 1;
  let sec = 0;
  const events = [];

  for (let loop = 0; loop < 2; loop += 1) {
    if (loop === 1) {
      sec += 900; // 中場休息 15 分鐘（未超過 3 小時，同場兩圈）
    }
    for (const h of DEMO_COURSE_9.holes) {
      const tee = h.route[0];
      const mid = h.route.length >= 3 ? h.route[1] : [(tee[0] + h.route[1][0]) / 2, (tee[1] + h.route[1][1]) / 2];
      const green = h.greens[0];
      const clubs = h.par === 3 ? ["7I", "PT", "PT"] : h.par === 5 ? ["1W", "5W", "PW", "PT", "PT"] : ["1W", "7I", "PT", "PT"];
      const coords =
        clubs.length === 3
          ? [tee, [green.lat, green.lon], [green.lat + 0.00001, green.lon]]
          : clubs.length === 5
            ? [tee, mid, [(mid[0] + green.lat) / 2, (mid[1] + green.lon) / 2], [green.lat, green.lon], [green.lat + 0.00001, green.lon]]
            : [tee, mid, [green.lat, green.lon], [green.lat + 0.00001, green.lon]];
      for (let i = 0; i < clubs.length; i += 1) {
        sec += i === 0 ? 220 : 95;
        events.push(
          makeEvent({
            id: id++,
            seq: seq++,
            utcTime: isoAt(baseMs, sec),
            clubKey: clubs[i],
            lat: coords[i][0],
            lon: coords[i][1],
            autoHole: h.hole,
          }),
        );
      }
    }
  }

  return {
    course: DEMO_COURSE_9,
    events,
    manualDeltas: {},
    resolutions: {},
  };
}

function detectRepeatedHolesJs(visibleEvents) {
  const runs = [];
  for (const ev of visibleEvents) {
    const h = ev.effective_hole;
    if (h === null || h < 1 || h > 18) continue;
    if (runs.length > 0 && runs[runs.length - 1].hole === h) {
      runs[runs.length - 1].count += 1;
    } else {
      runs.push({ hole: h, count: 1 });
    }
  }
  const byHole = new Map();
  runs.forEach((run, idx) => {
    if (run.count >= 2) {
      const list = byHole.get(run.hole) ?? [];
      list.push(idx);
      byHole.set(run.hole, list);
    }
  });
  const repeated = [];
  for (const [h, positions] of [...byHole.entries()].sort((a, b) => a[0] - b[0])) {
    if (positions.length < 2) continue;
    const otherHoles = new Set();
    let otherEvents = 0;
    for (let m = positions[0] + 1; m < positions[positions.length - 1]; m += 1) {
      if (runs[m].hole !== h) {
        otherHoles.add(runs[m].hole);
        otherEvents += runs[m].count;
      }
    }
    if (otherHoles.size >= 2 || otherEvents >= 3) {
      repeated.push(h);
    }
  }
  return repeated;
}

function computeTotalsJs(holes) {
  const played = holes.filter((h) => h.has_record);
  const pars = holes.filter((h) => h.par !== null).map((h) => h.par);
  const coursePar = pars.length > 0 ? pars.reduce((a, b) => a + b, 0) : null;
  if (played.length === 0) {
    return {
      holes_played: 0,
      strokes: null,
      putts: null,
      penalties: null,
      course_par: coursePar,
      played_par: coursePar !== null ? 0 : null,
      to_par: null,
    };
  }
  const strokes = played.reduce((a, h) => a + h.strokes, 0);
  const putts = played.reduce((a, h) => a + h.putts, 0);
  const penalties = played.reduce((a, h) => a + h.penalty_strokes, 0);
  const playedPar = coursePar !== null ? played.reduce((a, h) => a + h.par, 0) : null;
  return {
    holes_played: played.length,
    strokes,
    putts,
    penalties,
    course_par: coursePar,
    played_par: playedPar,
    to_par: playedPar !== null ? strokes - playedPar : null,
  };
}

function computeDemoScorecard(state) {
  const course = state.course;
  const events = state.events.map((ev) => {
    const effectiveHole = ev.is_hidden
      ? null
      : ev.is_hole_overridden
        ? ev.manual_hole
        : ev.auto_hole;
    const countsAsStroke =
      !ev.is_hidden &&
      effectiveHole !== null &&
      effectiveHole >= 1 &&
      effectiveHole <= 18 &&
      (ev.tag_kind === "club" || ev.tag_kind === "penalty");
    return {
      ...ev,
      effective_hole: effectiveHole,
      counts_as_stroke: countsAsStroke,
    };
  });

  const visible = events.filter((e) => !e.is_hidden);
  const byId = new Map(events.map((e) => [e.id, e]));
  const byHole = new Map();
  for (const ev of visible) {
    if (ev.effective_hole !== null && ev.effective_hole >= 1 && ev.effective_hole <= 18) {
      const arr = byHole.get(ev.effective_hole) ?? [];
      arr.push(ev);
      byHole.set(ev.effective_hole, arr);
    }
  }

  const invalidHoles = [];
  const missingHoles = [];
  const holes = course.holes.map((h) => {
    const hEvs = byHole.get(h.hole) ?? [];
    const clubStrokes = hEvs.filter((e) => e.tag_kind === "club").length;
    const puttsRaw = hEvs.filter((e) => e.tag_kind === "club" && e.club_category === "putter").length;
    const penaltyStrokes = hEvs.filter((e) => e.tag_kind === "penalty").length;
    const rawStrokes = clubStrokes + penaltyStrokes;
    const manualDelta = Number(state.manualDeltas[h.hole] ?? 0);
    const total = rawStrokes + manualDelta;

    let hasRecord = false;
    let strokes = null;
    let putts = null;
    let toPar = null;
    if (rawStrokes === 0 && manualDelta === 0) {
      hasRecord = false;
    } else if (total >= 1) {
      hasRecord = true;
      strokes = total;
      putts = puttsRaw;
      toPar = strokes - h.par;
    } else {
      invalidHoles.push(h.hole);
    }
    if (!hasRecord) {
      missingHoles.push(h.hole);
    }
    return {
      hole_number: h.hole,
      par: h.par,
      route: h.route,
      greens: h.greens,
      has_record: hasRecord,
      strokes,
      club_strokes: clubStrokes,
      penalty_strokes: penaltyStrokes,
      putts,
      manual_delta: manualDelta,
      has_manual_adjustment: manualDelta !== 0,
      to_par: toPar,
      event_ids: hEvs.map((e) => e.id),
    };
  });

  // 已處理建議直接由 state.resolutions 產生
  const resolvedSuggestions = [];
  const resolvedKeys = new Set();
  for (const [key, res] of Object.entries(state.resolutions)) {
    if (res.action !== "accept" && res.action !== "reject") continue;
    const target = byId.get(res.target_event_id);
    const paired = byId.get(res.paired_event_id);
    if (!target || !paired) continue;
    const effStatus = res.action === "accept" && target.is_hidden ? "accepted" : "rejected";
    const holeNum = target.is_hidden
      ? paired.effective_hole >= 1
        ? paired.effective_hole
        : null
      : target.effective_hole >= 1
        ? target.effective_hole
        : paired.effective_hole >= 1
          ? paired.effective_hole
          : null;
    const distM =
      target.has_location && paired.has_location
        ? Math.round(sphericalDistanceMeters(target.current_lat, target.current_lon, paired.current_lat, paired.current_lon) * 100) / 100
        : 0;
    const dt = Math.round(Math.abs(Date.parse(paired.utc_time) - Date.parse(target.utc_time)) / 1000);
    resolvedSuggestions.push({
      suggestion_type: res.suggestion_type,
      target_event_id: res.target_event_id,
      paired_event_id: res.paired_event_id,
      hole_number: holeNum,
      status: effStatus,
      distance_m: distM,
      time_diff_seconds: dt,
      reason:
        res.suggestion_type === "club_switch"
          ? `相隔 ${dt} 秒、距離 ${distM.toFixed(1)} 公尺，可能是換桿`
          : `開球處相隔 ${dt} 秒、距離 ${distM.toFixed(1)} 公尺連刷同支球桿`,
      updated_at: res.updated_at,
    });
    resolvedKeys.add(key);
  }

  // 即時偵測待確認建議
  const pendingSuggestions = [];
  const firstIdxByHole = new Map();
  visible.forEach((ev, idx) => {
    if (ev.effective_hole >= 1 && !firstIdxByHole.has(ev.effective_hole)) {
      firstIdxByHole.set(ev.effective_hole, idx);
    }
  });

  for (let i = 0; i < visible.length - 1; i += 1) {
    const a = visible[i];
    const b = visible[i + 1];
    if (a.tag_kind !== "club" || b.tag_kind !== "club" || !a.has_location || !b.has_location) {
      continue;
    }
    const dt = Math.round((Date.parse(b.utc_time) - Date.parse(a.utc_time)) / 1000);
    const distM =
      Math.round(sphericalDistanceMeters(a.current_lat, a.current_lon, b.current_lat, b.current_lon) * 100) / 100;

    // club_switch
    if (
      dt >= 0 &&
      dt <= 120 &&
      distM <= 15 &&
      a.tag_uid !== b.tag_uid &&
      a.club_code !== b.club_code &&
      (!(a.effective_hole > 0 && b.effective_hole > 0) || a.effective_hole === b.effective_hole)
    ) {
      const k = `club_switch:${a.id}:${b.id}`;
      if (!resolvedKeys.has(k)) {
        pendingSuggestions.push({
          suggestion_type: "club_switch",
          target_event_id: a.id,
          paired_event_id: b.id,
          hole_number: b.effective_hole > 0 ? b.effective_hole : a.effective_hole > 0 ? a.effective_hole : null,
          status: "pending",
          distance_m: distM,
          time_diff_seconds: dt,
          reason: `相隔 ${dt} 秒、距離 ${distM.toFixed(1)} 公尺，可能是換桿`,
          updated_at: null,
        });
      }
    }

    // provisional_merge
    const h = a.effective_hole;
    if (
      h >= 1 &&
      b.effective_hole === h &&
      firstIdxByHole.get(h) === i &&
      (i === 0 || visible[i - 1].effective_hole !== null) &&
      ["wood", "hybrid", "iron"].includes(a.club_category) &&
      a.tag_uid === b.tag_uid &&
      dt >= 0 &&
      dt <= 900 &&
      distM <= 15
    ) {
      let cleanFollowup = false;
      for (let j = i + 2; j < visible.length; j += 1) {
        const ej = visible[j];
        if (ej.effective_hole > 0 && ej.effective_hole !== h) break;
        if (ej.tag_kind === "penalty" || ej.tag_kind === null) {
          cleanFollowup = false;
          break;
        }
        if (ej.effective_hole === h && ej.tag_kind === "club") {
          cleanFollowup = true;
          break;
        }
      }
      const k = `provisional_merge:${b.id}:${a.id}`;
      if (cleanFollowup && !resolvedKeys.has(k)) {
        pendingSuggestions.push({
          suggestion_type: "provisional_merge",
          target_event_id: b.id,
          paired_event_id: a.id,
          hole_number: h,
          status: "pending",
          distance_m: distM,
          time_diff_seconds: dt,
          reason: `第 ${h} 洞開球處相隔 ${dt} 秒、距離 ${distM.toFixed(1)} 公尺連刷同支球桿`,
          updated_at: null,
        });
      }
    }
  }

  const unboundByUid = new Map();
  for (const ev of visible) {
    if (ev.tag_kind === null) {
      const list = unboundByUid.get(ev.tag_uid) ?? [];
      list.push(ev.id);
      unboundByUid.set(ev.tag_uid, list);
    }
  }
  const unboundTags = [...unboundByUid.entries()].map(([tag_uid, event_ids]) => ({
    tag_uid,
    event_count: event_ids.length,
    event_ids,
  }));

  const uncertainIds = visible.filter((e) => e.effective_hole === null).map((e) => e.id);
  const repeatedHoles = detectRepeatedHolesJs(visible);

  const provisionalReasons = [];
  if (repeatedHoles.length > 0) {
    provisionalReasons.push({
      code: "repeated_holes",
      label: `同一場中有 ${repeatedHoles.length} 洞重複擊球，桿數為多圈加總`,
      count: repeatedHoles.length,
      holes: repeatedHoles,
      event_ids: [],
      tag_uids: [],
    });
  }
  if (pendingSuggestions.length > 0) {
    provisionalReasons.push({
      code: "pending_suggestions",
      label: `有 ${pendingSuggestions.length} 筆換桿或暫定球建議待確認`,
      count: pendingSuggestions.length,
      holes: [...new Set(pendingSuggestions.map((s) => s.hole_number).filter(Boolean))],
      event_ids: pendingSuggestions.map((s) => s.target_event_id),
      tag_uids: [],
    });
  }
  if (uncertainIds.length > 0) {
    provisionalReasons.push({
      code: "uncertain_events",
      label: `有 ${uncertainIds.length} 筆感應無法確定是哪一洞`,
      count: uncertainIds.length,
      holes: [],
      event_ids: uncertainIds,
      tag_uids: [],
    });
  }
  if (unboundTags.length > 0) {
    const allIds = unboundTags.flatMap((t) => t.event_ids);
    provisionalReasons.push({
      code: "unbound_tags",
      label: `有 ${unboundTags.length} 個未綁定貼紙（${allIds.length} 筆不計桿）`,
      count: unboundTags.length,
      holes: [],
      event_ids: allIds,
      tag_uids: unboundTags.map((t) => t.tag_uid),
    });
  }
  if (invalidHoles.length > 0) {
    provisionalReasons.push({
      code: "invalid_hole_strokes",
      label: `有 ${invalidHoles.length} 洞手動調整後不足 1 桿`,
      count: invalidHoles.length,
      holes: invalidHoles,
      event_ids: [],
      tag_uids: [],
    });
  }
  if (missingHoles.length > 0) {
    provisionalReasons.push({
      code: "missing_holes",
      label: `有 ${missingHoles.length} 洞沒有擊球紀錄`,
      count: missingHoles.length,
      holes: missingHoles,
      event_ids: [],
      tag_uids: [],
    });
  }

  const front9 = computeTotalsJs(holes.filter((h) => h.hole_number <= 9));
  const back9 = computeTotalsJs(holes.filter((h) => h.hole_number >= 10));
  const total = computeTotalsJs(holes);

  const startedAt = events[0].utc_time;
  const endedAt = events[events.length - 1].utc_time;
  const localDate = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Taipei",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(startedAt));

  return {
    round_id: `e${events[0].id}`,
    timezone: "Asia/Taipei",
    session_gap_seconds: 10800,
    started_at: startedAt,
    ended_at: endedAt,
    local_date: localDate,
    spans_multiple_days: false,
    course: {
      course_id: course.course_id,
      name: course.name,
      hole_count: course.hole_count,
      source: course.source,
      attribution: course.attribution,
      confidence: course.confidence,
    },
    course_status: "matched",
    course_message: null,
    is_provisional: provisionalReasons.length > 0,
    provisional_reasons: provisionalReasons,
    summary: { front9, back9, total },
    holes,
    events,
    pending_suggestions: pendingSuggestions,
    resolved_suggestions: resolvedSuggestions,
    unbound_tags: unboundTags,
  };
}

function toSummary(sc) {
  return {
    round_id: sc.round_id,
    started_at: sc.started_at,
    ended_at: sc.ended_at,
    local_date: sc.local_date,
    spans_multiple_days: sc.spans_multiple_days,
    course_id: sc.course.course_id,
    course_name: sc.course.name,
    course_status: sc.course_status,
    course_message: sc.course_message,
    course_hole_count: sc.course.hole_count,
    holes_played: sc.summary.total.holes_played,
    total_strokes: sc.summary.total.strokes,
    total_putts: sc.summary.total.putts,
    total_penalties: sc.summary.total.penalties,
    played_par: sc.summary.total.played_par,
    to_par: sc.summary.total.to_par,
    event_count: sc.events.length,
    visible_event_count: sc.events.filter((e) => !e.is_hidden).length,
    pending_count: sc.pending_suggestions.length,
    is_provisional: sc.is_provisional,
    provisional_reasons: sc.provisional_reasons,
  };
}

/**
 * 建立純記憶體示範球局儲存器（不呼叫任何 API、不寫入磁碟）。
 */
export function createDemoScorecardStore() {
  const states = {
    e1001: buildRound1InitialData(),
    e2001: buildRound2NineHoleTwoLoopsData(),
  };

  function getRoundsList() {
    const sc1 = computeDemoScorecard(states.e1001);
    const sc2 = computeDemoScorecard(states.e2001);
    return {
      timezone: "Asia/Taipei",
      session_gap_seconds: 10800,
      unknown_time_event_count: 1,
      rounds: [toSummary(sc1), toSummary(sc2)],
    };
  }

  function getScorecard(roundId) {
    const st = states[roundId];
    return st ? computeDemoScorecard(st) : null;
  }

  function applyHoleOverride(roundId, eventId, payload) {
    const st = states[roundId];
    if (!st) return { ok: false, message: "找不到示範球局" };
    const ev = st.events.find((e) => e.id === eventId);
    if (!ev) return { ok: false, message: "找不到示範紀錄" };
    if (payload.action === "set") {
      ev.manual_hole = payload.hole_number;
      ev.is_hole_overridden = true;
      ev.hole_override_updated_at = new Date().toISOString();
    } else {
      ev.manual_hole = null;
      ev.is_hole_overridden = false;
      ev.hole_override_updated_at = new Date().toISOString();
    }
    return { ok: true, scorecard: computeDemoScorecard(st) };
  }

  function applyHoleStrokes(roundId, holeNumber, payload) {
    const st = states[roundId];
    if (!st) return { ok: false, message: "找不到示範球局" };
    const current = computeDemoScorecard(st);
    const hole = current.holes.find((h) => h.hole_number === holeNumber);
    if (!hole) return { ok: false, message: "洞號不屬於此示範球場" };
    const raw = hole.club_strokes + hole.penalty_strokes;
    if (payload.action === "set") {
      if (raw + payload.manual_delta < 1) {
        return { ok: false, message: "單洞調整後總桿數至少須為 1 桿。" };
      }
      st.manualDeltas[holeNumber] = payload.manual_delta;
    } else {
      delete st.manualDeltas[holeNumber];
    }
    return { ok: true, scorecard: computeDemoScorecard(st) };
  }

  function applySuggestionResolve(roundId, payload) {
    const st = states[roundId];
    if (!st) return { ok: false, message: "找不到示範球局" };
    const target = st.events.find((e) => e.id === payload.target_event_id);
    if (!target) return { ok: false, message: "找不到目標紀錄" };
    const key = `${payload.suggestion_type}:${payload.target_event_id}:${payload.paired_event_id}`;
    const prev = st.resolutions[key];
    const wasEffectivelyAccepted = prev?.action === "accept" && target.is_hidden;
    const nowIso = new Date().toISOString();

    if (payload.action === "accept") {
      st.resolutions[key] = { ...payload, updated_at: nowIso };
      target.is_hidden = true;
      target.visibility_updated_at = nowIso;
    } else if (payload.action === "reject") {
      st.resolutions[key] = { ...payload, updated_at: nowIso };
      if (wasEffectivelyAccepted) {
        target.is_hidden = false;
        target.visibility_updated_at = nowIso;
      }
    } else {
      delete st.resolutions[key];
      if (wasEffectivelyAccepted) {
        target.is_hidden = false;
        target.visibility_updated_at = nowIso;
      }
    }
    return { ok: true, scorecard: computeDemoScorecard(st) };
  }

  function applyEventVisibility(roundId, eventId, action) {
    const st = states[roundId];
    if (!st) return { ok: false, message: "找不到示範球局" };
    const ev = st.events.find((e) => e.id === eventId);
    if (!ev) return { ok: false, message: "找不到示範紀錄" };
    ev.is_hidden = action === "hide";
    ev.visibility_updated_at = new Date().toISOString();
    return { ok: true, scorecard: computeDemoScorecard(st) };
  }

  function getCourseMapsList() {
    return {
      courses: [
        {
          course_id: DEMO_COURSE_18.course_id,
          name: DEMO_COURSE_18.name,
          hole_count: DEMO_COURSE_18.hole_count,
          outline_hole_count: DEMO_COURSE_18_OUTLINE_HOLES.size,
          source: DEMO_COURSE_18.source,
          attribution: "© OpenStreetMap 貢獻者；內政部國土測繪中心 PHOTO2（示範虛構資料）",
          confidence: DEMO_COURSE_18.confidence,
        },
      ],
    };
  }

  function getCourseMap(courseId) {
    if (courseId === DEMO_COURSE_18.course_id) {
      return {
        course_id: DEMO_COURSE_18.course_id,
        name: DEMO_COURSE_18.name,
        hole_count: DEMO_COURSE_18.hole_count,
        source: DEMO_COURSE_18.source,
        attribution: "© OpenStreetMap 貢獻者；內政部國土測繪中心 PHOTO2（示範虛構資料）",
        confidence: DEMO_COURSE_18.confidence,
        has_outlines: true,
        holes: DEMO_COURSE_18.holes.map((h) => ({
          hole: h.hole,
          par: h.par,
          route: h.route.map((pt) => [pt[0], pt[1]]),
          greens: h.greens.map((g) => ({ label: g.label, lat: g.lat, lon: g.lon })),
        })),
        outlines: DEMO_COURSE_18_OUTLINES.map((o) => ({
          ...o,
          points: o.points.map((pt) => [pt[0], pt[1]]),
        })),
      };
    }
    if (courseId === DEMO_COURSE_9.course_id) {
      return {
        course_id: DEMO_COURSE_9.course_id,
        name: DEMO_COURSE_9.name,
        hole_count: DEMO_COURSE_9.hole_count,
        source: DEMO_COURSE_9.source,
        attribution: DEMO_COURSE_9.attribution,
        confidence: DEMO_COURSE_9.confidence,
        has_outlines: false,
        holes: DEMO_COURSE_9.holes.map((h) => ({
          hole: h.hole,
          par: h.par,
          route: h.route.map((pt) => [pt[0], pt[1]]),
          greens: h.greens.map((g) => ({ label: g.label, lat: g.lat, lon: g.lon })),
        })),
        outlines: [],
      };
    }
    return null;
  }

  return {
    getRoundsList,
    getScorecard,
    getCourseMapsList,
    getCourseMap,
    applyHoleOverride,
    applyHoleStrokes,
    applySuggestionResolve,
    applyEventVisibility,
  };
}
