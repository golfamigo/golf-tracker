/**
 * 第 4 步衛星地圖 API 客戶端。
 * 僅在正式模式使用；示範模式（?demo=1）嚴禁呼叫本模組任何函式。
 */

import { fetchWithTimeout } from "./uploader.mjs";

export const MAP_FETCH_TIMEOUT_MS = 12_000;
export const MAP_ADJUST_TIMEOUT_MS = 12_000;

async function readJsonSafe(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function describeHttpError(status, detail) {
  if (status === 401) {
    return "尚未登入或登入已過期，請重新登入。";
  }
  if (status === 403) {
    return "來源網址驗證未通過，請從正式網址重新開啟頁面。";
  }
  if (status === 404) {
    return "找不到這筆紀錄，可能資料已變更。";
  }
  if (status === 409) {
    return "這筆紀錄沒有原始定位座標，無法移動位置。";
  }
  if (status === 400) {
    return detail ? `送出的調整內容無效（${detail}）。` : "送出的調整內容無效。";
  }
  if (status === 503) {
    return "資料庫暫時無法存取，請稍後再試。";
  }
  return `伺服器回傳錯誤（HTTP ${status}），請稍後再試。`;
}

function describeNetworkError(error) {
  if (error && error.name === "AbortError") {
    return "連線逾時，請檢查網路狀態後重試。";
  }
  return "無法連線至伺服器，請檢查網路狀態後重試。";
}

/**
 * 取得可選日期清單（GET /api/v1/map/days）。
 */
export async function fetchMapDays({
  fetchImpl = fetch,
  timeoutMs = MAP_FETCH_TIMEOUT_MS,
  controller = null,
} = {}) {
  try {
    const response = await fetchWithTimeout(
      fetchImpl,
      "/api/v1/map/days",
      {
        method: "GET",
        credentials: "include",
        cache: "no-store",
      },
      { timeoutMs, controller },
    );
    if (response.status === 401) {
      return { kind: "unauthenticated", message: describeHttpError(401) };
    }
    const body = await readJsonSafe(response);
    if (!response.ok || !body || !Array.isArray(body.days)) {
      return {
        kind: "error",
        status: response.status,
        message: describeHttpError(response.status, body?.detail),
      };
    }
    return { kind: "ok", timezone: body.timezone ?? "Asia/Taipei", days: body.days };
  } catch (error) {
    if (controller?.signal?.aborted) {
      return { kind: "aborted", message: "" };
    }
    return { kind: "error", status: 0, message: describeNetworkError(error) };
  }
}

/**
 * 取得單日點位與連線資料（GET /api/v1/map/days/{date}）。
 */
export async function fetchMapDayDetail({
  date,
  fetchImpl = fetch,
  timeoutMs = MAP_FETCH_TIMEOUT_MS,
  controller = null,
}) {
  const safeDate = encodeURIComponent(String(date));
  try {
    const response = await fetchWithTimeout(
      fetchImpl,
      `/api/v1/map/days/${safeDate}`,
      {
        method: "GET",
        credentials: "include",
        cache: "no-store",
      },
      { timeoutMs, controller },
    );
    if (response.status === 401) {
      return { kind: "unauthenticated", message: describeHttpError(401) };
    }
    const body = await readJsonSafe(response);
    if (
      !response.ok ||
      !body ||
      !Array.isArray(body.events) ||
      !Array.isArray(body.unknown_time_events)
    ) {
      return {
        kind: "error",
        status: response.status,
        message: describeHttpError(response.status, body?.detail),
      };
    }
    return { kind: "ok", detail: body };
  } catch (error) {
    if (controller?.signal?.aborted) {
      return { kind: "aborted", message: "" };
    }
    return { kind: "error", status: 0, message: describeNetworkError(error) };
  }
}

/**
 * 新增點位調整紀錄（POST /api/v1/events/{event_id}/adjustments）。
 */
export async function postEventAdjustment({
  eventId,
  payload,
  fetchImpl = fetch,
  timeoutMs = MAP_ADJUST_TIMEOUT_MS,
  controller = null,
}) {
  const safeId = encodeURIComponent(String(eventId));
  try {
    const response = await fetchWithTimeout(
      fetchImpl,
      `/api/v1/events/${safeId}/adjustments`,
      {
        method: "POST",
        credentials: "include",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      },
      { timeoutMs, controller },
    );
    if (response.status === 401) {
      return { kind: "unauthenticated", status: 401, message: describeHttpError(401) };
    }
    const body = await readJsonSafe(response);
    if (!response.ok || !body || !body.event) {
      return {
        kind: "error",
        status: response.status,
        message: describeHttpError(response.status, body?.detail),
      };
    }
    return {
      kind: "ok",
      event: body.event,
      adjustment_id: body.adjustment_id ?? null,
      changed: Boolean(body.changed),
    };
  } catch (error) {
    if (controller?.signal?.aborted) {
      return { kind: "aborted", status: 0, message: "" };
    }
    return { kind: "error", status: 0, message: describeNetworkError(error) };
  }
}
