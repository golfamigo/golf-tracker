const CACHE_NAME = "golf-tracker-shell-v5";
const NAVIGATE_TIMEOUT_MS = 3000;
const STATIC_ASSET_HTML_RE = /\/_next\/static\/[^"'\\\s<>)]+/g;
const STATIC_PATH_RE = /^\/_next\/static\/|\.(?:js|css|woff2?|png|svg|ico|webp)$/i;
const AERIAL_TILE_PATH_RE = /\/wmts\/|\/MapServer\/tile\//i;

function shouldHandle(request) {
  if (request.method !== "GET") {
    return false;
  }
  const url = new URL(request.url);
  // 跨源請求（包含國土測繪 PHOTO2 與 Esri 空照圖磚）一律不攔截、不快取
  if (url.origin !== self.location.origin) {
    return false;
  }
  if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
    return false;
  }
  if (AERIAL_TILE_PATH_RE.test(url.pathname)) {
    return false;
  }
  if (url.pathname === "/sw.js") {
    return false;
  }
  return true;
}

function isStaticAsset(url) {
  return STATIC_PATH_RE.test(url.pathname);
}

function extractStaticAssetsFromHtml(html) {
  if (typeof html !== "string" || !html) {
    return [];
  }
  const matches = html.match(STATIC_ASSET_HTML_RE) || [];
  return Array.from(new Set(matches)).sort();
}

async function syncShellFromRoot(cache, rootResponse) {
  const htmlResponse = rootResponse || (await fetch("/", { cache: "no-store" }));
  if (!htmlResponse || !htmlResponse.ok) {
    throw new Error("Failed to fetch root HTML");
  }
  const htmlText = await htmlResponse.clone().text();
  const assetUrls = extractStaticAssetsFromHtml(htmlText);

  const downloaded = [];
  for (const assetUrl of assetUrls) {
    const existing = await cache.match(assetUrl);
    if (existing) {
      continue;
    }
    const assetRes = await fetch(assetUrl, { cache: "no-store" });
    if (!assetRes || !assetRes.ok) {
      throw new Error("Failed to precache " + assetUrl);
    }
    downloaded.push({ url: assetUrl, response: assetRes });
  }

  for (const item of downloaded) {
    await cache.put(item.url, item.response.clone());
  }

  // 新版靜態檔全部存好後才取代舊版首頁
  await cache.put("/", htmlResponse.clone());

  // 清除不再使用的舊 /_next/static/ 檔案
  const validSet = new Set(
    assetUrls.map((u) => {
      const parsed = new URL(u, self.location.origin);
      return parsed.pathname + parsed.search;
    }),
  );
  const keys = await cache.keys();
  for (const req of keys) {
    const reqUrl = new URL(req.url);
    const pathWithSearch = reqUrl.pathname + reqUrl.search;
    if (reqUrl.pathname.startsWith("/_next/static/") && !validSet.has(pathWithSearch)) {
      await cache.delete(req);
    }
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      await syncShellFromRoot(cache, null);
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (!shouldHandle(request)) {
    return;
  }

  const url = new URL(request.url);

  // 靜態檔案優先用快取
  if (request.mode !== "navigate" && isStaticAsset(url)) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_NAME);
        const cached = await cache.match(request);
        if (cached) {
          return cached;
        }
        const fresh = await fetch(request);
        if (fresh && fresh.ok) {
          cache.put(request, fresh.clone()).catch(() => {});
        }
        return fresh;
      })(),
    );
    return;
  }

  // 導覽請求：最多等 3 秒，逾時改用快取，背景仍更新快取
  if (request.mode === "navigate") {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_NAME);
        const isRootPage = url.pathname === "/";
        const networkPromise = fetch(request);

        const bgUpdate = networkPromise
          .then(async (fresh) => {
            if (!fresh || !fresh.ok) {
              return;
            }
            if (isRootPage) {
              await syncShellFromRoot(cache, fresh.clone());
            } else {
              await cache.put(request, fresh.clone());
            }
          })
          .catch(() => {});

        event.waitUntil(bgUpdate);

        const cachedPage = (await cache.match(request)) || (await cache.match("/"));
        if (!cachedPage) {
          return networkPromise;
        }

        let timerId = null;
        try {
          const outcome = await Promise.race([
            networkPromise.then(
              (res) => ({ kind: "network", response: res }),
              () => ({ kind: "error", response: null }),
            ),
            new Promise((resolve) => {
              timerId = setTimeout(() => {
                timerId = null;
                resolve({ kind: "timeout", response: null });
              }, NAVIGATE_TIMEOUT_MS);
            }),
          ]);

          if (outcome.kind === "network" && outcome.response && outcome.response.ok) {
            return outcome.response;
          }
          return cachedPage;
        } finally {
          if (timerId !== null) {
            clearTimeout(timerId);
          }
        }
      })(),
    );
    return;
  }

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      try {
        const fresh = await fetch(request);
        if (fresh && fresh.ok) {
          cache.put(request, fresh.clone()).catch(() => {});
        }
        return fresh;
      } catch (error) {
        const cached = await cache.match(request);
        if (cached) {
          return cached;
        }
        throw error;
      }
    })(),
  );
});
