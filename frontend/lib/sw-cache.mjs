export const CACHE_PREFIX = "golf-tracker-shell-";
export const ACTIVE_CACHE_NAME = "golf-tracker-shell-v5";
export const NAVIGATE_TIMEOUT_MS = 3_000;

const STATIC_ASSET_HTML_RE = /\/_next\/static\/[^"'\\\s<>)]+/g;
const STATIC_PATH_RE = /^\/_next\/static\/|\.(?:js|css|woff2?|png|svg|ico|webp)$/i;
const AERIAL_TILE_PATH_RE = /\/wmts\/|\/MapServer\/tile\//i;

/**
 * 判斷請求是否應由 Service Worker 處理：
 * - 僅處理同源 GET 請求（自然排除國土測繪 PHOTO2、Esri 等跨源空照圖磚）。
 * - 嚴禁快取任何 /api/ 路徑、空照圖路徑或 /sw.js 本身。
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
  if (AERIAL_TILE_PATH_RE.test(parsed.pathname)) {
    return false;
  }
  if (parsed.pathname === "/sw.js") {
    return false;
  }
  return true;
}

/**
 * @param {string} requestUrl
 * @returns {boolean}
 */
export function isStaticAssetUrl(requestUrl) {
  try {
    const parsed = new URL(requestUrl, "https://example.invalid");
    return STATIC_PATH_RE.test(parsed.pathname);
  } catch {
    return false;
  }
}

/**
 * 從首頁 HTML 解析所有 /_next/static/ 靜態檔案（JS、CSS、字型等），去重並排序。
 *
 * @param {string} html
 * @returns {string[]}
 */
export function extractStaticAssetsFromHtml(html) {
  if (typeof html !== "string" || !html) {
    return [];
  }
  const matches = html.match(STATIC_ASSET_HTML_RE) ?? [];
  return [...new Set(matches)].sort();
}

/**
 * 以原子方式預先快取首頁與其引用的全部靜態檔案：
 * 只有全部新檔案皆成功下載並存入快取後，才更新首頁 HTML 並清除不再使用的舊 /_next/static/ 檔案。
 *
 * @param {{
 *   cache: {
 *     put: (req: any, res: any) => Promise<void>,
 *     match: (req: any) => Promise<any>,
 *     keys?: () => Promise<any[]>,
 *     delete?: (req: any) => Promise<boolean>,
 *   },
 *   fetchImpl: (req: any, init?: any) => Promise<any>,
 *   rootUrl?: string,
 *   rootResponse?: any,
 * }} params
 */
export async function syncShellFromRoot({
  cache,
  fetchImpl,
  rootUrl = "/",
  rootResponse = null,
}) {
  const htmlResponse =
    rootResponse ??
    (await fetchImpl(rootUrl, {
      cache: "no-store",
    }));

  if (!htmlResponse || !htmlResponse.ok) {
    throw new Error("Failed to fetch root HTML for shell cache");
  }

  const htmlText = await htmlResponse.clone().text();
  const assetUrls = extractStaticAssetsFromHtml(htmlText);

  // 先下載並驗證全部新版靜態檔（任一失敗就不覆蓋舊首頁與不刪舊檔）
  /** @type {Array<{ url: string, response: any }>} */
  const downloaded = [];
  for (const assetUrl of assetUrls) {
    const existing = await cache.match(assetUrl);
    if (existing) {
      continue;
    }
    const assetRes = await fetchImpl(assetUrl, { cache: "no-store" });
    if (!assetRes || !assetRes.ok) {
      throw new Error(`Failed to precache static asset: ${assetUrl}`);
    }
    downloaded.push({ url: assetUrl, response: assetRes });
  }

  for (const item of downloaded) {
    await cache.put(item.url, item.response.clone());
  }

  // 全部靜態檔就緒後，才將新版首頁寫入快取取代舊版
  await cache.put(rootUrl, htmlResponse.clone());

  // 清除不再被新版首頁引用的舊 /_next/static/ 檔案
  if (typeof cache.keys === "function" && typeof cache.delete === "function") {
    const validSet = new Set(
      assetUrls.map((u) => {
        try {
          const parsed = new URL(u, "https://example.invalid");
          return `${parsed.pathname}${parsed.search}`;
        } catch {
          return u;
        }
      }),
    );
    const cachedRequests = await cache.keys();
    for (const req of cachedRequests) {
      const urlStr = typeof req === "string" ? req : req.url;
      let pathWithSearch = urlStr;
      let pathname = urlStr;
      try {
        const parsed = new URL(urlStr, "https://example.invalid");
        pathname = parsed.pathname;
        pathWithSearch = `${parsed.pathname}${parsed.search}`;
      } catch {
        // Keep raw pathname.
      }
      if (pathname.startsWith("/_next/static/") && !validSet.has(pathWithSearch)) {
        await cache.delete(req);
      }
    }
  }

  return {
    rootUrl,
    assetUrls,
  };
}

/**
 * 處理 Service Worker 請求：
 * - /api/、/sw.js、非 GET、跨來源：完全不快取，直接走網路。
 * - 靜態檔案（/_next/static/ 等）：快取優先（Cache-First）。
 * - 導覽請求（navigate）：網路優先但最多等 3 秒，逾時改用快取，並在背景持續更新快取與靜態檔。
 *
 * @param {{
 *   request: any,
 *   cache: {
 *     put: (req: any, res: any) => Promise<void>,
 *     match: (req: any) => Promise<any>,
 *     keys?: () => Promise<any[]>,
 *     delete?: (req: any) => Promise<boolean>,
 *   },
 *   fetchImpl: (req: any, init?: any) => Promise<any>,
 *   swOrigin: string,
 *   navigateTimeoutMs?: number,
 *   waitUntil?: (promise: Promise<any>) => void,
 *   setTimer?: (fn: () => void, ms: number) => any,
 *   clearTimer?: (handle: any) => void,
 * }} params
 */
export async function handleSwFetch({
  request,
  cache,
  fetchImpl,
  swOrigin,
  navigateTimeoutMs = NAVIGATE_TIMEOUT_MS,
  waitUntil,
  setTimer = (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimer = (handle) => globalThis.clearTimeout(handle),
}) {
  const url = typeof request === "string" ? request : request.url;
  const method = typeof request === "string" ? "GET" : request.method || "GET";
  const isNavigate = typeof request === "object" && request?.mode === "navigate";

  if (!shouldHandleOfflineCache(url, method, swOrigin)) {
    return fetchImpl(request);
  }

  // 靜態檔案優先用快取
  if (!isNavigate && isStaticAssetUrl(url)) {
    const cachedStatic = await cache.match(request);
    if (cachedStatic) {
      return cachedStatic;
    }
    const freshStatic = await fetchImpl(request);
    if (freshStatic && freshStatic.ok) {
      try {
        await cache.put(request, freshStatic.clone());
      } catch {
        // Ignore cache write errors.
      }
    }
    return freshStatic;
  }

  // 導覽請求：最多等 3 秒，逾時改用快取，背景仍更新快取
  if (isNavigate) {
    const parsed = new URL(url);
    const isRootPage = parsed.pathname === "/";

    const networkPromise = Promise.resolve().then(() => fetchImpl(request));

    const updateCacheInBackground = networkPromise
      .then(async (fresh) => {
        if (!fresh || !fresh.ok) {
          return;
        }
        if (isRootPage) {
          await syncShellFromRoot({
            cache,
            fetchImpl,
            rootUrl: "/",
            rootResponse: fresh.clone(),
          });
        } else {
          await cache.put(request, fresh.clone());
        }
      })
      .catch(() => {});

    if (typeof waitUntil === "function") {
      waitUntil(updateCacheInBackground);
    }

    const cachedPage = (await cache.match(request)) ?? (await cache.match("/"));
    if (!cachedPage) {
      return networkPromise;
    }

    let timeoutHandle = null;
    try {
      const outcome = await Promise.race([
        networkPromise.then(
          (res) => ({ kind: "network", response: res }),
          () => ({ kind: "error", response: null }),
        ),
        new Promise((resolve) => {
          timeoutHandle = setTimer(() => {
            timeoutHandle = null;
            resolve({ kind: "timeout", response: null });
          }, navigateTimeoutMs);
        }),
      ]);

      if (outcome.kind === "network" && outcome.response && outcome.response.ok) {
        return outcome.response;
      }
      return cachedPage;
    } finally {
      if (timeoutHandle !== null) {
        clearTimer(timeoutHandle);
      }
    }
  }

  // 其餘同源 GET（非 /api/、非靜態檔）：網路優先，失敗回退快取
  try {
    const fresh = await fetchImpl(request);
    if (fresh && fresh.ok) {
      try {
        await cache.put(request, fresh.clone());
      } catch {
        // Ignore quota errors.
      }
    }
    return fresh;
  } catch (networkError) {
    const cached = await cache.match(request);
    if (cached) {
      return cached;
    }
    throw networkError;
  }
}
