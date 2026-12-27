import { buttonBinding } from "./club-buttons.mjs";
import { fetchJsonWithTimeout } from "./uploader.mjs";

export const TAGS_TIMEOUT_MS = 15_000;

/**
 * 將伺服器回傳的貼紙陣列轉成以大寫 tag_uid 為鍵的查表物件（供離線顯示與 IDB 快取）。
 *
 * @param {readonly any[]} tags
 * @returns {Record<string, any>}
 */
export function buildBindingsMap(tags) {
  /** @type {Record<string, any>} */
  const map = {};
  if (!Array.isArray(tags)) {
    return map;
  }
  for (const item of tags) {
    if (!item || typeof item.tag_uid !== "string") {
      continue;
    }
    const uid = item.tag_uid.toUpperCase();
    if (item.status === "active" || item.status === "disabled") {
      map[uid] = Object.freeze({
        tag_uid: uid,
        status: item.status,
        tag_kind: item.tag_kind ?? null,
        club_code: item.club_code ?? null,
        display_name: item.display_name ?? null,
        club_category: item.club_category ?? null,
        updated_at: item.updated_at ?? null,
      });
    }
  }
  return map;
}

/**
 * 依大寫 UID 查詢本機快取的貼紙顯示資訊。
 *
 * @param {string} tagUid
 * @param {Record<string, any> | null | undefined} bindingsMap
 */
export function resolveTagDisplay(tagUid, bindingsMap) {
  const normalizedUid = typeof tagUid === "string" ? tagUid.toUpperCase() : "";
  const entry =
    (normalizedUid && bindingsMap ? bindingsMap[normalizedUid] : null) ??
    buttonBinding(normalizedUid);
  if (!entry || (entry.status !== "active" && entry.status !== "disabled")) {
    return {
      isBound: false,
      isDisabled: false,
      isPenalty: false,
      displayName: null,
      clubCategory: null,
      status: "unbound",
    };
  }
  return {
    isBound: true,
    isDisabled: entry.status === "disabled",
    isPenalty: entry.tag_kind === "penalty",
    displayName: entry.display_name ?? null,
    clubCategory: entry.club_category ?? null,
    status: entry.status,
  };
}

/**
 * 找出同名且使用中的其他球桿貼紙，供綁定前詢問「停用舊貼紙／兩張都用／取消」。
 *
 * @param {readonly any[]} tags
 * @param {{ targetUid: string, displayName: string }} target
 */
export function findDuplicateActiveClubs(tags, target) {
  if (!Array.isArray(tags) || !target?.displayName) {
    return [];
  }
  const normalizedTargetUid = String(target.targetUid || "").toUpperCase();
  const wantedName = String(target.displayName).trim();
  if (!wantedName) {
    return [];
  }
  return tags.filter(
    (item) =>
      item &&
      item.status === "active" &&
      item.tag_kind === "club" &&
      item.display_name === wantedName &&
      String(item.tag_uid || "").toUpperCase() !== normalizedTargetUid,
  );
}

/**
 * @param {unknown} error
 * @param {string} timeoutMsg
 * @param {string} networkMsg
 */
function classifyFetchError(error, timeoutMsg, networkMsg) {
  const isTimeout =
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    error.name === "TimeoutError";
  if (isTimeout) {
    return { kind: "timeout", message: timeoutMsg };
  }
  return { kind: "network_error", message: networkMsg };
}

/**
 * 讀取貼紙與球桿綁定清單（逾時涵蓋標頭與 JSON 內容讀取）。
 *
 * @param {{
 *   fetchImpl?: typeof fetch,
 *   timeoutMs?: number,
 *   controller?: AbortController,
 *   setTimer?: (fn: () => void, ms: number) => any,
 *   clearTimer?: (handle: any) => void,
 * }} [options]
 */
export async function fetchTagsList(options = {}) {
  const fetchImpl = options.fetchImpl ?? ((...args) => globalThis.fetch(...args));
  const timeoutMs = options.timeoutMs ?? TAGS_TIMEOUT_MS;

  try {
    const { response, body } = await fetchJsonWithTimeout(
      fetchImpl,
      "/api/v1/tags",
      {
        method: "GET",
        credentials: "include",
        cache: "no-store",
      },
      {
        timeoutMs,
        controller: options.controller,
        setTimer: options.setTimer,
        clearTimer: options.clearTimer,
        readBody: (res) => (res.ok ? res.json() : Promise.resolve(null)),
      },
    );

    if (response.status === 401) {
      return { kind: "unauthenticated" };
    }
    if (!response.ok) {
      return {
        kind: "http_error",
        status: response.status,
        message: "無法載入球桿清單，請稍後重試。",
      };
    }
    if (!body || !Array.isArray(body.tags)) {
      return {
        kind: "http_error",
        status: response.status,
        message: "伺服器回傳格式異常，請稍後重試。",
      };
    }
    return { kind: "ok", tags: body.tags };
  } catch (error) {
    return classifyFetchError(
      error,
      "連線逾時，無法載入球桿清單，請確認網路後重試。",
      "無法連線至伺服器，請檢查網路狀態後重試。",
    );
  }
}

/**
 * 儲存綁定、更正或解除綁定（需要網路，絕不假裝成功；逾時涵蓋回應內容讀取）。
 *
 * @param {{
 *   tagUid: string,
 *   payload: Record<string, any>,
 *   fetchImpl?: typeof fetch,
 *   timeoutMs?: number,
 *   controller?: AbortController,
 *   setTimer?: (fn: () => void, ms: number) => any,
 *   clearTimer?: (handle: any) => void,
 * }} options
 */
export async function saveTagBinding(options) {
  const fetchImpl = options.fetchImpl ?? ((...args) => globalThis.fetch(...args));
  const timeoutMs = options.timeoutMs ?? TAGS_TIMEOUT_MS;
  const uid = String(options.tagUid || "").toUpperCase();

  try {
    const { response, body } = await fetchJsonWithTimeout(
      fetchImpl,
      `/api/v1/tags/${encodeURIComponent(uid)}`,
      {
        method: "PUT",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(options.payload),
      },
      {
        timeoutMs,
        controller: options.controller,
        setTimer: options.setTimer,
        clearTimer: options.clearTimer,
        readBody: (res) => (res.ok ? res.json() : Promise.resolve(null)),
      },
    );

    if (response.status === 401) {
      return { kind: "unauthenticated" };
    }
    if (response.status === 400) {
      return {
        kind: "http_error",
        status: 400,
        message: "綁定內容格式不正確，請檢查名稱與分類後重試。",
      };
    }
    if (response.status === 409) {
      return {
        kind: "http_error",
        status: 409,
        message: "舊貼紙狀態已改變，請先重新整理清單再試。",
      };
    }
    if (!response.ok || !body || !body.tag) {
      return {
        kind: "http_error",
        status: response.status,
        message: "儲存綁定失敗，伺服器未確認存檔，請稍後重試。",
      };
    }
    return {
      kind: "ok",
      tag: body.tag,
      deactivated_tag_uids: Array.isArray(body.deactivated_tag_uids)
        ? body.deactivated_tag_uids
        : [],
      changed: Boolean(body.changed),
    };
  } catch (error) {
    return classifyFetchError(
      error,
      "儲存逾時，未能確認是否成功，請檢查網路後重試。",
      "目前沒有網路連線，綁定與更正需要網路，請恢復連線後重試。",
    );
  }
}

/**
 * 停用貼紙（需要網路，逾時涵蓋內容讀取）。
 *
 * @param {{
 *   tagUid: string,
 *   fetchImpl?: typeof fetch,
 *   timeoutMs?: number,
 *   controller?: AbortController,
 *   setTimer?: (fn: () => void, ms: number) => any,
 *   clearTimer?: (handle: any) => void,
 * }} options
 */
export async function deactivateTag(options) {
  const fetchImpl = options.fetchImpl ?? ((...args) => globalThis.fetch(...args));
  const timeoutMs = options.timeoutMs ?? TAGS_TIMEOUT_MS;
  const uid = String(options.tagUid || "").toUpperCase();

  try {
    const { response, body } = await fetchJsonWithTimeout(
      fetchImpl,
      `/api/v1/tags/${encodeURIComponent(uid)}/deactivate`,
      {
        method: "POST",
        credentials: "include",
      },
      {
        timeoutMs,
        controller: options.controller,
        setTimer: options.setTimer,
        clearTimer: options.clearTimer,
        readBody: (res) => (res.ok ? res.json() : Promise.resolve(null)),
      },
    );

    if (response.status === 401) {
      return { kind: "unauthenticated" };
    }
    if (!response.ok || !body || !body.tag) {
      return {
        kind: "http_error",
        status: response.status,
        message: "停用貼紙失敗，請重新整理後再試。",
      };
    }
    return { kind: "ok", tag: body.tag, changed: Boolean(body.changed) };
  } catch (error) {
    return classifyFetchError(
      error,
      "停用請求逾時，請檢查網路後重試。",
      "目前沒有網路連線，停用貼紙需要網路，請恢復連線後重試。",
    );
  }
}

/**
 * 恢復已停用貼紙（需要網路，逾時涵蓋內容讀取）。
 *
 * @param {{
 *   tagUid: string,
 *   fetchImpl?: typeof fetch,
 *   timeoutMs?: number,
 *   controller?: AbortController,
 *   setTimer?: (fn: () => void, ms: number) => any,
 *   clearTimer?: (handle: any) => void,
 * }} options
 */
export async function reactivateTag(options) {
  const fetchImpl = options.fetchImpl ?? ((...args) => globalThis.fetch(...args));
  const timeoutMs = options.timeoutMs ?? TAGS_TIMEOUT_MS;
  const uid = String(options.tagUid || "").toUpperCase();

  try {
    const { response, body } = await fetchJsonWithTimeout(
      fetchImpl,
      `/api/v1/tags/${encodeURIComponent(uid)}/reactivate`,
      {
        method: "POST",
        credentials: "include",
      },
      {
        timeoutMs,
        controller: options.controller,
        setTimer: options.setTimer,
        clearTimer: options.clearTimer,
        readBody: (res) => (res.ok ? res.json() : Promise.resolve(null)),
      },
    );

    if (response.status === 401) {
      return { kind: "unauthenticated" };
    }
    if (!response.ok || !body || !body.tag) {
      return {
        kind: "http_error",
        status: response.status,
        message: "恢復貼紙失敗，請重新整理後再試。",
      };
    }
    return { kind: "ok", tag: body.tag, changed: Boolean(body.changed) };
  } catch (error) {
    return classifyFetchError(
      error,
      "恢復請求逾時，請檢查網路後重試。",
      "目前沒有網路連線，恢復貼紙需要網路，請恢復連線後重試。",
    );
  }
}
