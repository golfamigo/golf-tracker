/**
 * 第 5 步「成績」API 客戶端（對應 shared/web_api_contract.json v1.3）。
 * 僅於正式模式使用；示範模式（?demo=1）嚴禁呼叫本模組任何函式。
 *
 * 錯誤分類（供畫面明確區分）：
 * - kind: "offline"         瀏覽器明確離線（navigator.onLine === false）
 * - kind: "network"         連線逾時或無法連線至伺服器
 * - kind: "unauthenticated" HTTP 401（登入過期或尚未登入）
 * - kind: "forbidden"       HTTP 403（來源網址驗證未通過）
 * - kind: "conflict"        HTTP 409（例如桿數不可低於 1 桿、球洞不屬於球場）
 * - kind: "server"          HTTP 5xx（伺服器或資料庫暫時錯誤）
 * - kind: "client"          HTTP 400 / 404（請求無效或資料不存在）
 * - kind: "aborted"         因較新請求主動中止
 */

import { fetchWithTimeout } from "./uploader.mjs";

export const SCORECARD_FETCH_TIMEOUT_MS = 15_000;
export const SCORECARD_WRITE_TIMEOUT_MS = 12_000;

async function readJsonSafe(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function isBrowserOffline() {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

function classifyHttpError(status, detail) {
  if (status === 401) {
    return {
      kind: "unauthenticated",
      status,
      message: "登入已過期或尚未登入，請重新登入。",
    };
  }
  if (status === 403) {
    return {
      kind: "forbidden",
      status,
      message: "來源網址驗證未通過，請從正式網址重新開啟頁面。",
    };
  }
  if (status === 404) {
    return {
      kind: "client",
      status,
      message: "找不到這場球局或感應紀錄，可能資料已更新。",
    };
  }
  if (status === 409) {
    const raw = typeof detail === "string" ? detail : "";
    let msg = "目前資料狀態無法完成此操作，請重新整理後再試。";
    if (raw.includes("at least 1")) {
      msg = "單洞調整後總桿數至少須為 1 桿。";
    } else if (raw.includes("hole not in matched course")) {
      msg = "這個洞號不屬於目前比對到的球場。";
    } else if (raw.includes("no timestamp")) {
      msg = "這筆感應沒有時間紀錄，無法指定洞號。";
    } else if (raw.includes("same round")) {
      msg = "這兩筆紀錄目前不在同一場球局中，無法合併處理。";
    }
    return {
      kind: "conflict",
      status,
      message: msg,
    };
  }
  if (status === 400) {
    return {
      kind: "client",
      status,
      message: detail ? `送出的資料格式無效（${detail}）。` : "送出的資料格式無效。",
    };
  }
  if (status >= 500) {
    return {
      kind: "server",
      status,
      message:
        status === 503
          ? "伺服器或資料庫暫時忙碌，請稍後再試（剛才的變更尚未儲存）。"
          : `伺服器發生錯誤（HTTP ${status}），請稍後再試（剛才的變更尚未儲存）。`,
    };
  }
  return {
    kind: "client",
    status,
    message: `無法完成請求（HTTP ${status}），請稍後再試。`,
  };
}

function classifyNetworkFailure(error) {
  if (isBrowserOffline()) {
    return {
      kind: "offline",
      status: 0,
      message: "目前沒有網路連線，請恢復網路後再試（變更尚未儲存）。",
    };
  }
  if (error && (error.name === "AbortError" || error.name === "TimeoutError")) {
    return {
      kind: "network",
      status: 0,
      message: "連線逾時，無法確認伺服器是否已儲存，請檢查網路後重試。",
    };
  }
  return {
    kind: "network",
    status: 0,
    message: "無法連線至伺服器，請檢查網路狀態後再試。",
  };
}

/**
 * 取得球局清單（GET /api/v1/rounds）。
 */
export async function fetchRoundsList({
  fetchImpl = fetch,
  timeoutMs = SCORECARD_FETCH_TIMEOUT_MS,
  controller = null,
} = {}) {
  if (isBrowserOffline()) {
    return {
      kind: "offline",
      status: 0,
      message: "目前沒有網路連線，無法讀取球局清單，請恢復網路後再試。",
    };
  }
  try {
    const response = await fetchWithTimeout(
      fetchImpl,
      "/api/v1/rounds",
      {
        method: "GET",
        credentials: "include",
        cache: "no-store",
      },
      { timeoutMs, controller },
    );
    const body = await readJsonSafe(response);
    if (!response.ok || !body || !Array.isArray(body.rounds)) {
      return classifyHttpError(response.status, body?.detail);
    }
    return {
      kind: "ok",
      data: body,
    };
  } catch (error) {
    if (controller?.signal?.aborted) {
      return { kind: "aborted", status: 0, message: "" };
    }
    return classifyNetworkFailure(error);
  }
}

/**
 * 取得單場成績卡（GET /api/v1/rounds/{round_id}）。
 */
export async function fetchRoundScorecard({
  roundId,
  fetchImpl = fetch,
  timeoutMs = SCORECARD_FETCH_TIMEOUT_MS,
  controller = null,
}) {
  if (isBrowserOffline()) {
    return {
      kind: "offline",
      status: 0,
      message: "目前沒有網路連線，無法讀取最新成績卡，請恢復網路後再試。",
    };
  }
  const safeId = encodeURIComponent(String(roundId));
  try {
    const response = await fetchWithTimeout(
      fetchImpl,
      `/api/v1/rounds/${safeId}`,
      {
        method: "GET",
        credentials: "include",
        cache: "no-store",
      },
      { timeoutMs, controller },
    );
    const body = await readJsonSafe(response);
    if (!response.ok || !body || !Array.isArray(body.holes) || !Array.isArray(body.events)) {
      return classifyHttpError(response.status, body?.detail);
    }
    return {
      kind: "ok",
      scorecard: body,
    };
  } catch (error) {
    if (controller?.signal?.aborted) {
      return { kind: "aborted", status: 0, message: "" };
    }
    return classifyNetworkFailure(error);
  }
}

/**
 * 單點改洞號／設為不計／還原（POST /api/v1/events/{event_id}/hole-override）。
 */
export async function postEventHoleOverride({
  eventId,
  payload,
  fetchImpl = fetch,
  timeoutMs = SCORECARD_WRITE_TIMEOUT_MS,
  controller = null,
}) {
  if (isBrowserOffline()) {
    return {
      kind: "offline",
      status: 0,
      message: "目前沒有網路連線，洞號修改尚未儲存，請恢復網路後再試。",
    };
  }
  const safeId = encodeURIComponent(String(eventId));
  try {
    const response = await fetchWithTimeout(
      fetchImpl,
      `/api/v1/events/${safeId}/hole-override`,
      {
        method: "POST",
        credentials: "include",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      },
      { timeoutMs, controller },
    );
    const body = await readJsonSafe(response);
    if (!response.ok || !body || typeof body.changed !== "boolean") {
      return classifyHttpError(response.status, body?.detail);
    }
    return {
      kind: "ok",
      result: body,
    };
  } catch (error) {
    if (controller?.signal?.aborted) {
      return { kind: "aborted", status: 0, message: "" };
    }
    return classifyNetworkFailure(error);
  }
}

/**
 * 單洞手動加減桿／還原（POST /api/v1/rounds/{round_id}/holes/{hole_number}/strokes）。
 */
export async function postRoundHoleStrokes({
  roundId,
  holeNumber,
  payload,
  fetchImpl = fetch,
  timeoutMs = SCORECARD_WRITE_TIMEOUT_MS,
  controller = null,
}) {
  if (isBrowserOffline()) {
    return {
      kind: "offline",
      status: 0,
      message: "目前沒有網路連線，桿數調整尚未儲存，請恢復網路後再試。",
    };
  }
  const safeRound = encodeURIComponent(String(roundId));
  const safeHole = encodeURIComponent(String(holeNumber));
  try {
    const response = await fetchWithTimeout(
      fetchImpl,
      `/api/v1/rounds/${safeRound}/holes/${safeHole}/strokes`,
      {
        method: "POST",
        credentials: "include",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      },
      { timeoutMs, controller },
    );
    const body = await readJsonSafe(response);
    if (!response.ok || !body || typeof body.changed !== "boolean") {
      return classifyHttpError(response.status, body?.detail);
    }
    return {
      kind: "ok",
      result: body,
    };
  } catch (error) {
    if (controller?.signal?.aborted) {
      return { kind: "aborted", status: 0, message: "" };
    }
    return classifyNetworkFailure(error);
  }
}

/**
 * 建議處理：接受／略過／還原（POST /api/v1/suggestions/resolve）。
 */
export async function postSuggestionResolve({
  payload,
  fetchImpl = fetch,
  timeoutMs = SCORECARD_WRITE_TIMEOUT_MS,
  controller = null,
}) {
  if (isBrowserOffline()) {
    return {
      kind: "offline",
      status: 0,
      message: "目前沒有網路連線，建議處理尚未儲存，請恢復網路後再試。",
    };
  }
  try {
    const response = await fetchWithTimeout(
      fetchImpl,
      "/api/v1/suggestions/resolve",
      {
        method: "POST",
        credentials: "include",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      },
      { timeoutMs, controller },
    );
    const body = await readJsonSafe(response);
    if (!response.ok || !body || typeof body.changed !== "boolean") {
      return classifyHttpError(response.status, body?.detail);
    }
    return {
      kind: "ok",
      result: body,
    };
  } catch (error) {
    if (controller?.signal?.aborted) {
      return { kind: "aborted", status: 0, message: "" };
    }
    return classifyNetworkFailure(error);
  }
}

/**
 * 取得有球道圖的球場清單（GET /api/v1/courses/maps）。
 */
export async function fetchCourseMapsList({
  fetchImpl = fetch,
  timeoutMs = SCORECARD_FETCH_TIMEOUT_MS,
  controller = null,
} = {}) {
  if (isBrowserOffline()) {
    return {
      kind: "offline",
      status: 0,
      message: "目前沒有網路連線，無法讀取球場圖清單，請恢復網路後再試。",
    };
  }
  try {
    const response = await fetchWithTimeout(
      fetchImpl,
      "/api/v1/courses/maps",
      {
        method: "GET",
        credentials: "include",
        cache: "no-store",
      },
      { timeoutMs, controller },
    );
    const body = await readJsonSafe(response);
    if (!response.ok || !body || !Array.isArray(body.courses)) {
      return classifyHttpError(response.status, body?.detail);
    }
    return {
      kind: "ok",
      data: body,
    };
  } catch (error) {
    if (controller?.signal?.aborted) {
      return { kind: "aborted", status: 0, message: "" };
    }
    return classifyNetworkFailure(error);
  }
}

/**
 * 取得單座球場的路線、果嶺與外框（GET /api/v1/courses/{course_id}/map）。
 */
export async function fetchCourseMapDetail({
  courseId,
  fetchImpl = fetch,
  timeoutMs = SCORECARD_FETCH_TIMEOUT_MS,
  controller = null,
}) {
  if (isBrowserOffline()) {
    return {
      kind: "offline",
      status: 0,
      message: "目前沒有網路連線，無法讀取球場球道圖。",
    };
  }
  const safeId = encodeURIComponent(String(courseId));
  try {
    const response = await fetchWithTimeout(
      fetchImpl,
      `/api/v1/courses/${safeId}/map`,
      {
        method: "GET",
        credentials: "include",
        cache: "no-store",
      },
      { timeoutMs, controller },
    );
    const body = await readJsonSafe(response);
    if (
      !response.ok ||
      !body ||
      typeof body.course_id !== "string" ||
      !Array.isArray(body.holes) ||
      !Array.isArray(body.outlines)
    ) {
      return classifyHttpError(response.status, body?.detail);
    }
    return {
      kind: "ok",
      courseMap: body,
    };
  } catch (error) {
    if (controller?.signal?.aborted) {
      return { kind: "aborted", status: 0, message: "" };
    }
    return classifyNetworkFailure(error);
  }
}
