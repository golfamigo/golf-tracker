/**
 * 球桿距離與賽後分析 API（shared/web_api_contract.json v1.5）。
 * 球桿距離另存一份在本機（只有距離，沒有座標），供場上建議在訊號不好時使用。
 */

import { fetchWithTimeout } from "./uploader.mjs";

export const STATS_FETCH_TIMEOUT_MS = 15_000;
export const CLUB_STATS_KEY = "golf-tracker-club-stats-v1";

async function getJson(url, isValid, { fetchImpl = fetch, timeoutMs = STATS_FETCH_TIMEOUT_MS } = {}) {
  try {
    const response = await fetchWithTimeout(
      fetchImpl,
      url,
      { method: "GET", credentials: "include", cache: "no-store" },
      { timeoutMs },
    );
    if (response.status === 401) {
      return { kind: "error", status: 401, message: "登入已過期或尚未登入，請先到首頁登入。" };
    }
    const body = await response.json().catch(() => null);
    if (!response.ok || !body || !isValid(body)) {
      return { kind: "error", status: response.status, message: "暫時讀不到資料，請稍後再試。" };
    }
    return { kind: "ok", data: body };
  } catch {
    return { kind: "error", status: 0, message: "無法連線，請檢查網路後再試。" };
  }
}

export function fetchClubStats(options) {
  return getJson("/api/v1/stats/clubs", (body) => Array.isArray(body.clubs), options);
}

export function fetchCoachReport(options) {
  return getJson(
    "/api/v1/stats/coach",
    (body) => Array.isArray(body.leaks) && Array.isArray(body.trend),
    options,
  );
}

export function fetchRoundAnalysis(roundId, options) {
  return getJson(
    `/api/v1/rounds/${encodeURIComponent(String(roundId))}/analysis`,
    (body) => Array.isArray(body.holes) && !!body.fairway && !!body.gir,
    options,
  );
}

export function saveClubStats(storage, data) {
  try {
    storage?.setItem(CLUB_STATS_KEY, JSON.stringify({ clubs: data.clubs }));
  } catch {
    // 本機空間不足時略過
  }
}

export function loadClubStats(storage) {
  try {
    const parsed = JSON.parse(storage?.getItem(CLUB_STATS_KEY) ?? "null");
    return Array.isArray(parsed?.clubs) ? parsed.clubs : null;
  } catch {
    return null;
  }
}
