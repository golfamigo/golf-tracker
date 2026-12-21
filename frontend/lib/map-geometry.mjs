/**
 * 第 4 步衛星地圖球面距離、排序與連線計算模組。
 *
 * 與 backend/map_store.py 使用完全相同的公式與常數：
 * - 地球平均半徑 EARTH_RADIUS_M = 6371008.8 公尺（IUGG WGS84）
 * - 1 碼 = 0.9144 公尺
 * - 顯示碼數採 Math.floor(yards + 0.5) 整數進位
 * - 前端拖曳即時計算與儲存後顯示均使用同一組計算函式。
 */

export const TAIPEI_TIMEZONE = "Asia/Taipei";
export const EARTH_RADIUS_M = 6_371_008.8;
export const METERS_PER_YARD = 0.9144;

const DEG_TO_RAD = Math.PI / 180;

/**
 * 球面 Haversine 距離（公尺）。
 *
 * @param {number} lat1
 * @param {number} lon1
 * @param {number} lat2
 * @param {number} lon2
 * @returns {number}
 */
export function sphericalDistanceMeters(lat1, lon1, lat2, lon2) {
  const phi1 = lat1 * DEG_TO_RAD;
  const phi2 = lat2 * DEG_TO_RAD;
  const dphi = (lat2 - lat1) * DEG_TO_RAD;
  const dlambda = (lon2 - lon1) * DEG_TO_RAD;
  const sinDphi = Math.sin(dphi / 2);
  const sinDlambda = Math.sin(dlambda / 2);
  const rawA =
    sinDphi * sinDphi +
    Math.cos(phi1) * Math.cos(phi2) * sinDlambda * sinDlambda;
  const a = Math.min(1, Math.max(0, rawA));
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_M * c;
}

/**
 * 將公尺換算為顯示用整數碼數（1 碼 = 0.9144 公尺）。
 *
 * @param {number} meters
 * @returns {number}
 */
export function metersToDisplayYards(meters) {
  if (!Number.isFinite(meters) || meters <= 0) {
    return 0;
  }
  return Math.floor(meters / METERS_PER_YARD + 0.5);
}

/**
 * 球面距離（顯示用整數碼數）。
 *
 * @param {number} lat1
 * @param {number} lon1
 * @param {number} lat2
 * @param {number} lon2
 * @returns {number}
 */
export function sphericalDistanceYards(lat1, lon1, lat2, lon2) {
  return metersToDisplayYards(sphericalDistanceMeters(lat1, lon1, lat2, lon2));
}

/**
 * 將 UTC ISO 字串轉換為 Asia/Taipei 日期字串 YYYY-MM-DD。
 *
 * @param {string} isoUtc
 * @returns {string}
 */
export function getTaipeiDateString(isoUtc) {
  const date = new Date(isoUtc);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: TAIPEI_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return formatter.format(date);
}

/**
 * 格式化 UTC ISO 時間為 Asia/Taipei 時分秒（HH:mm:ss）。
 *
 * @param {string | null | undefined} isoUtc
 * @returns {string}
 */
export function formatTaipeiTime(isoUtc) {
  if (!isoUtc) {
    return "時間不明";
  }
  const date = new Date(isoUtc);
  if (Number.isNaN(date.getTime())) {
    return isoUtc;
  }
  return new Intl.DateTimeFormat("zh-TW", {
    timeZone: TAIPEI_TIMEZONE,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(date);
}

/**
 * 依 utc_time ASC、同時間再依 id ASC 排序定時事件。
 *
 * @param {{ id: number, utc_time: string | null }} a
 * @param {{ id: number, utc_time: string | null }} b
 * @returns {number}
 */
export function compareTimedEvents(a, b) {
  const ta = a.utc_time ? Date.parse(a.utc_time) : Number.POSITIVE_INFINITY;
  const tb = b.utc_time ? Date.parse(b.utc_time) : Number.POSITIVE_INFINITY;
  if (ta !== tb) {
    return ta - tb;
  }
  return a.id - b.id;
}

/**
 * 取得事件目前有效座標（優先採用拖曳中預覽座標）。
 *
 * @param {{
 *   id: number,
 *   has_location: boolean,
 *   current_lat: number | null,
 *   current_lon: number | null,
 * }} ev
 * @param {Record<number, { lat: number, lon: number }> | null | undefined} previewCoordsById
 * @returns {{ lat: number, lon: number } | null}
 */
export function getEffectiveCoords(ev, previewCoordsById) {
  if (!ev.has_location) {
    return null;
  }
  const preview = previewCoordsById?.[ev.id];
  if (preview && Number.isFinite(preview.lat) && Number.isFinite(preview.lon)) {
    return { lat: preview.lat, lon: preview.lon };
  }
  if (
    typeof ev.current_lat === "number" &&
    typeof ev.current_lon === "number" &&
    Number.isFinite(ev.current_lat) &&
    Number.isFinite(ev.current_lon)
  ) {
    return { lat: ev.current_lat, lon: ev.current_lon };
  }
  return null;
}

/**
 * 依序取得所有可繪製且未隱藏的定時點位（維持 utc_time ASC, id ASC）。
 *
 * @param {Array<any>} events
 * @param {Record<number, { lat: number, lon: number }> | null | undefined} previewCoordsById
 */
export function getVisiblePlottableEvents(events, previewCoordsById = null) {
  return [...events]
    .filter((ev) => {
      if (!ev || ev.utc_time === null || ev.is_hidden || !ev.has_location) {
        return false;
      }
      return getEffectiveCoords(ev, previewCoordsById) !== null;
    })
    .sort(compareTimedEvents);
}

/**
 * 計算相鄰可見點位的連線與球面碼數。
 * 前端拖曳中（傳入 previewCoordsById）與儲存後（不傳 previewCoordsById）皆使用本函式。
 *
 * @param {Array<any>} events
 * @param {Record<number, { lat: number, lon: number }> | null | undefined} previewCoordsById
 */
export function computeMapSegments(events, previewCoordsById = null) {
  const visible = getVisiblePlottableEvents(events, previewCoordsById);
  const segments = [];
  for (let i = 0; i < visible.length - 1; i += 1) {
    const prev = visible[i];
    const curr = visible[i + 1];
    const p1 = getEffectiveCoords(prev, previewCoordsById);
    const p2 = getEffectiveCoords(curr, previewCoordsById);
    if (!p1 || !p2) {
      continue;
    }
    const distM = sphericalDistanceMeters(p1.lat, p1.lon, p2.lat, p2.lon);
    segments.push({
      from_event_id: prev.id,
      to_event_id: curr.id,
      distance_yards: metersToDisplayYards(distM),
      distance_m: Math.round(distM * 100) / 100,
      from_lat: p1.lat,
      from_lon: p1.lon,
      to_lat: p2.lat,
      to_lon: p2.lon,
      mid_lat: (p1.lat + p2.lat) / 2,
      mid_lon: (p1.lon + p2.lon) / 2,
    });
  }
  return segments;
}

/**
 * 查詢某點位的前一段與後一段連線碼數（拖曳時即時顯示用）。
 *
 * @param {Array<any>} events
 * @param {number} targetEventId
 * @param {Record<number, { lat: number, lon: number }> | null | undefined} previewCoordsById
 */
export function computeAdjacentSegments(
  events,
  targetEventId,
  previewCoordsById = null,
) {
  const segments = computeMapSegments(events, previewCoordsById);
  const prevSegment =
    segments.find((seg) => seg.to_event_id === targetEventId) ?? null;
  const nextSegment =
    segments.find((seg) => seg.from_event_id === targetEventId) ?? null;
  return { prevSegment, nextSegment, segments };
}

/**
 * 找出距離目標點位在指定公尺內的其他可見點位（解決近距離推桿／換桿重疊選取問題）。
 *
 * @param {Array<any>} events
 * @param {number} targetEventId
 * @param {number} radiusMeters
 * @param {Record<number, { lat: number, lon: number }> | null | undefined} previewCoordsById
 */
export function findNearbyVisibleEvents(
  events,
  targetEventId,
  radiusMeters = 15,
  previewCoordsById = null,
) {
  const visible = getVisiblePlottableEvents(events, previewCoordsById);
  const target = visible.find((ev) => ev.id === targetEventId);
  if (!target) {
    return [];
  }
  const targetCoords = getEffectiveCoords(target, previewCoordsById);
  if (!targetCoords) {
    return [];
  }
  return visible.filter((ev) => {
    const coords = getEffectiveCoords(ev, previewCoordsById);
    if (!coords) {
      return false;
    }
    return (
      sphericalDistanceMeters(
        targetCoords.lat,
        targetCoords.lon,
        coords.lat,
        coords.lon,
      ) <= radiusMeters
    );
  });
}

/**
 * 取得點位顯示標籤：已綁定顯示球桿名稱／罰桿貼紙，未綁定顯示「未綁定」。
 *
 * @param {{ tag_name: string | null, tag_kind: string | null }} ev
 * @returns {string}
 */
export function getMapEventLabel(ev) {
  if (ev.tag_kind === "penalty") {
    return ev.tag_name || "罰桿貼紙";
  }
  return ev.tag_name || "未綁定";
}
