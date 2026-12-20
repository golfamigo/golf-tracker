export const CACHE_NAME = "golf-tracker-shell-v2";
export const PRECACHE_URLS = ["/"];

/**
 * 判斷請求是否應由 Service Worker 處理：
 * - 僅處理同源 GET 請求。
 * - 嚴禁快取任何 /api/ 路徑或 /sw.js 本身。
 *
 * @param {string} requestUrl
 * @param {string} method
 * @param {string} swOrigin
 * @returns {boolean}
 */
export function shouldHandleOfflineCache(requestUrl, method, swOrigin) {
  if (String(method).toUpperCase() !== "GET") {
    return false;
  }
  let parsed;
  try {
    parsed = new URL(requestUrl);
  } catch {
    return false;
  }
  if (parsed.origin !== swOrigin) {
    return false;
  }
  if (parsed.pathname === "/api" || parsed.pathname.startsWith("/api/")) {
    return false;
  }
  if (parsed.pathname === "/sw.js") {
    return false;
  }
  return true;
}

/**
 * 網路優先（Network-First）快取策略：
 * - 有網路時優先取新版並寫入快取；
 * - 離線時回退讀取快取（導覽請求可回退至 "/"），確保沒網路也能重新開啟刷標籤頁。
 *
 * @param {{
 *   request: any,
 *   cache: { put: (req: any, res: any) => Promise<void>, match: (req: any) => Promise<any> },
 *   fetchImpl: (req: any) => Promise<any>,
 *   swOrigin: string,
 * }} params
 */
export async function handleNetworkFirstFetch({
  request,
  cache,
  fetchImpl,
  swOrigin,
}) {
  const url = typeof request === "string" ? request : request.url;
  const method = typeof request === "string" ? "GET" : request.method || "GET";
  const isNavigate = typeof request === "object" && request?.mode === "navigate";

  if (!shouldHandleOfflineCache(url, method, swOrigin)) {
    return fetchImpl(request);
  }

  try {
    const fresh = await fetchImpl(request);
    if (fresh && fresh.ok) {
      try {
        await cache.put(request, fresh.clone());
      } catch {
        // Ignore quota errors on shell caching; never break page response.
      }
    }
    return fresh;
  } catch (networkError) {
    const cached = await cache.match(request);
    if (cached) {
      return cached;
    }
    if (isNavigate) {
      const rootFallback = await cache.match("/");
      if (rootFallback) {
        return rootFallback;
      }
    }
    throw networkError;
  }
}
