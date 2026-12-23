/**
 * 球道圖 360 px 真實觸控事件行為驗證與示範模式截圖。
 *
 * 僅使用虛構示範資料（Null Island 0°, 0°）與 Playwright 路由模擬，不含任何真實球場座標或截圖。
 * 涵蓋：點桿次、換洞、先顯示示意圖再無縫替換且不清空已選桿次與不改捲動位置、
 * 讀取失敗回退示意圖、登入過期與登出清空記憶體快取（不寫 localStorage）、無圖的洞回退示意圖、
 * 以及「看球場圖」入口（含無球局時瀏覽）。
 *
 * 執行方式：node frontend/tests/hole-map-touch.mjs
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createDemoScorecardStore } from "../lib/scorecard-demo-data.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND_DIR = path.resolve(__dirname, "..");
const REPO_ROOT = path.resolve(FRONTEND_DIR, "..");
const SHOT_DIR = path.join(REPO_ROOT, "docs", "screenshots", "hole-map");
const PORT = 3107;
const BASE_URL = `http://127.0.0.1:${PORT}`;

function loadPlaywright() {
  const require = createRequire(import.meta.url);
  const candidates = [
    "playwright",
    "C:/Users/88698/AppData/Local/pnpm/global/5/.pnpm/playwright@1.51.1/node_modules/playwright",
  ];
  for (const mod of candidates) {
    try {
      return require(mod);
    } catch {
      // try next
    }
  }
  throw new Error("playwright module not found");
}

async function waitForServer(url, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.status === 200) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function assertNoHorizontalOverflowAndMin44(page, label) {
  const m = await page.evaluate(() => {
    const doc = document.documentElement;
    const small = [];
    for (const el of document.querySelectorAll("button, a, select")) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.height < 43.5) {
        small.push({
          tag: el.tagName,
          text: (el.textContent || "").trim().slice(0, 24),
          h: Math.round(r.height),
        });
      }
    }
    return { scrollWidth: doc.scrollWidth, clientWidth: doc.clientWidth, small };
  });
  assert.ok(
    m.scrollWidth <= m.clientWidth,
    `${label}: horizontal overflow ${m.scrollWidth} > ${m.clientWidth}`,
  );
  assert.deepEqual(m.small, [], `${label}: targets < 44px: ${JSON.stringify(m.small)}`);
}

async function newMobilePage(browser) {
  const context = await browser.newContext({
    viewport: { width: 360, height: 780 },
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  return { context, page };
}

async function main() {
  await mkdir(SHOT_DIR, { recursive: true });
  const { chromium } = loadPlaywright();

  const server = spawn(
    process.execPath,
    [path.join(FRONTEND_DIR, "node_modules", "next", "dist", "bin", "next"), "start", "-H", "127.0.0.1", "-p", String(PORT)],
    {
      cwd: FRONTEND_DIR,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, NODE_ENV: "production" },
    },
  );

  let browser;
  try {
    await waitForServer(`${BASE_URL}/scorecard?demo=1`);
    browser = await chromium.launch({ headless: true, channel: "msedge" });

    // =========================================================================
    // 情境 1：示範模式單洞球道圖（點桿次、換洞、圖例、來源標示、無圖洞回退、截圖）
    // =========================================================================
    {
      const { context, page } = await newMobilePage(browser);
      try {
        // 第 1 洞（含雙果嶺 green2 + unsure 虛線）
        await page.goto(`${BASE_URL}/scorecard?demo=1&round=e1001&hole=1`, {
          waitUntil: "networkidle",
        });
        await page.waitForSelector('[data-testid="hole-map-panel"][data-map-mode="outline"]');
        await assertNoHorizontalOverflowAndMin44(page, "demo-hole1-outline");

        const legendText = await page.locator('[data-testid="hole-map-legend"]').innerText();
        assert.ok(legendText.includes("樹林間草地"), "grass must be labeled 樹林間草地");
        assert.ok(legendText.includes("推測的第二果嶺"), "green2 must be labeled 推測的第二果嶺");
        assert.ok(legendText.includes("不確定"), "uncertain shapes must note 不確定");

        const attrText = await page.locator('[data-testid="hole-map-attribution"]').innerText();
        assert.ok(attrText.includes("© OpenStreetMap 貢獻者"), "missing OSM attribution");
        assert.ok(attrText.includes("內政部國土測繪中心 PHOTO2"), "missing PHOTO2 attribution");

        // 點選圖上第一桿
        const firstShot = page.locator('[data-testid^="hole-map-shot-"]').first();
        await firstShot.tap();
        const badgeText = await page.locator('[data-testid="hole-map-selected-badge"]').innerText();
        assert.match(badgeText, /已選：#1/);

        await page.screenshot({
          path: path.join(SHOT_DIR, "demo-hole1-outline-360.png"),
          fullPage: true,
        });

        // 換下一洞至第 2 洞（長洞 Par 5），確認捲動回頂端且球道圖正常
        await page.locator("button", { hasText: "下一洞" }).tap();
        await page.waitForFunction(
          () => document.querySelector('[data-testid="hole-detail-heading"]')?.textContent?.includes("第 2 洞"),
        );
        await page.waitForSelector('[data-testid="hole-map-panel"][data-map-mode="outline"]');
        assert.equal(await page.evaluate(() => window.scrollY), 0, "switching hole must scroll to top");

        // 直接開啟第 4 洞（轉彎洞＋多桿重疊錯開）截圖
        await page.goto(`${BASE_URL}/scorecard?demo=1&round=e1001&hole=4`, {
          waitUntil: "networkidle",
        });
        await page.waitForSelector('[data-testid="hole-map-panel"][data-map-mode="outline"]');
        await page.locator('[data-testid^="hole-map-shot-"]').nth(2).tap();
        await page.screenshot({
          path: path.join(SHOT_DIR, "demo-hole4-dogleg-shots-360.png"),
          fullPage: true,
        });

        // 無圖的洞（第 18 洞）：必須回退示意圖且桿次與加減桿照常可用
        await page.goto(`${BASE_URL}/scorecard?demo=1&round=e1001&hole=18`, {
          waitUntil: "networkidle",
        });
        await page.waitForSelector('[data-testid="hole-map-panel"][data-map-mode="schematic"]');
        await assertNoHorizontalOverflowAndMin44(page, "demo-hole18-no-outline-fallback");
        await page.locator('[data-testid^="hole-map-shot-"]').first().tap();
        assert.match(
          await page.locator('[data-testid="hole-map-selected-badge"]').innerText(),
          /已選：#1/,
        );
        await page.screenshot({
          path: path.join(SHOT_DIR, "demo-hole18-fallback-360.png"),
          fullPage: true,
        });

        // 示範模式「看球場圖」入口與上一洞／下一洞翻洞
        await page.goto(`${BASE_URL}/scorecard?demo=1`, { waitUntil: "networkidle" });
        await page.locator('[data-testid="open-course-maps-btn"]').tap();
        await page.waitForSelector('[data-testid="course-maps-view"]');
        await page.waitForSelector('[data-testid="hole-map-panel"][data-map-mode="outline"]');
        await assertNoHorizontalOverflowAndMin44(page, "demo-course-maps-view");
        assert.match(
          await page.locator('[data-testid="course-map-hole-heading"]').innerText(),
          /第 1 洞 · 標準桿 4/,
        );
        await page.screenshot({
          path: path.join(SHOT_DIR, "demo-course-maps-browse-360.png"),
          fullPage: true,
        });

        await page.locator('[data-testid="course-maps-next-hole-btn"]').tap();
        assert.match(
          await page.locator('[data-testid="course-map-hole-heading"]').innerText(),
          /第 2 洞 · 標準桿 5/,
        );
        await page.locator('[data-testid="course-maps-prev-hole-btn"]').tap();
        assert.match(
          await page.locator('[data-testid="course-map-hole-heading"]').innerText(),
          /第 1 洞 · 標準桿 4/,
        );
        console.log("PASS 1: demo hole maps, legend, attribution, shot tap, next/prev hole, fallback & browse");
      } finally {
        await context.close();
      }
    }

    // =========================================================================
    // 情境 2：正式模式（模擬 API）— 懶載入每場一次、先示意圖後替換不丟選取與捲動、不寫入 localStorage
    // =========================================================================
    {
      const { context, page } = await newMobilePage(browser);
      try {
        const store = createDemoScorecardStore();
        const roundsBody = store.getRoundsList();
        const sc1 = store.getScorecard("e1001");
        const demoCourseMap = store.getCourseMap("demo-fictional-18");

        let mapFetchCount = 0;
        let releaseMapFetch = null;

        await page.route("**/api/v1/**", async (route) => {
          const url = new URL(route.request().url());
          if (url.pathname === "/api/v1/rounds") {
            return route.fulfill({
              status: 200,
              contentType: "application/json",
              body: JSON.stringify(roundsBody),
            });
          }
          if (url.pathname === "/api/v1/rounds/e1001") {
            return route.fulfill({
              status: 200,
              contentType: "application/json",
              body: JSON.stringify(sc1),
            });
          }
          if (url.pathname === "/api/v1/courses/demo-fictional-18/map") {
            mapFetchCount += 1;
            await new Promise((resolve) => {
              releaseMapFetch = resolve;
            });
            return route.fulfill({
              status: 200,
              contentType: "application/json",
              body: JSON.stringify(demoCourseMap),
            });
          }
          return route.fulfill({ status: 404, body: "{}" });
        });

        await page.goto(`${BASE_URL}/scorecard`, { waitUntil: "networkidle" });
        // 球局清單階段不可呼叫球場圖 API
        assert.equal(mapFetchCount, 0, "list view must not fetch course map");

        await page.locator('[data-testid="round-card-e1001"]').tap();
        await page.waitForSelector('[data-testid="scorecard-detail-view"]');
        // 成績卡階段不可呼叫球場圖 API
        assert.equal(mapFetchCount, 0, "scorecard view must not fetch course map");

        // 點進第 1 洞：此時 map 請求被暫停，應先立即顯示示意圖
        await page.getByTestId("hole-row-1").locator("button").tap();
        await page.waitForSelector('[data-testid="hole-map-panel"][data-map-mode="schematic"]');
        await page.waitForFunction(() => true);
        assert.equal(mapFetchCount, 1, "opening hole 1 should trigger exactly 1 course map fetch");

        // 在球道圖尚未到達前：先選第 2 桿並向下捲動
        const secondShot = page.locator('[data-testid^="shot-select-btn-"]').nth(1);
        await secondShot.scrollIntoViewIfNeeded();
        await secondShot.tap();
        const scrollBefore = await page.evaluate(() => window.scrollY);
        assert.ok(scrollBefore > 50, "expected scrolled position before map resolves");
        assert.match(
          await page.locator('[data-testid="hole-map-selected-badge"]').innerText(),
          /已選：#2/,
        );

        // 放行球道圖回應：應無縫替換成 outline，不可清空 #2 選取也不可跳回頂端
        releaseMapFetch();
        await page.waitForSelector('[data-testid="hole-map-panel"][data-map-mode="outline"]');
        assert.match(
          await page.locator('[data-testid="hole-map-selected-badge"]').innerText(),
          /已選：#2/,
          "replacing schematic with outline must preserve selected shot",
        );
        const scrollAfter = await page.evaluate(() => window.scrollY);
        assert.equal(
          scrollAfter,
          scrollBefore,
          `replacing schematic with outline must not change scrollY (${scrollBefore} -> ${scrollAfter})`,
        );

        // 切換到同球場第 2 洞：必須命中記憶體快取，不再呼叫 API
        await page.locator("button", { hasText: "下一洞" }).tap();
        await page.waitForSelector('[data-testid="hole-map-panel"][data-map-mode="outline"]');
        assert.equal(mapFetchCount, 1, "same course must be fetched only once (in-memory cache)");

        // 不可寫入 localStorage
        const lsLen = await page.evaluate(() => window.localStorage.length);
        assert.equal(lsLen, 0, "course map must never be persisted to localStorage");

        console.log("PASS 2: lazy fetch once per course, progressive swap preserves selection & scroll, zero localStorage");
      } finally {
        await context.close();
      }
    }

    // =========================================================================
    // 情境 3：球道圖讀取失敗（503）回退示意圖、登入過期（401）清除快取、無球局仍可「看球場圖」
    // =========================================================================
    {
      const { context, page } = await newMobilePage(browser);
      try {
        const store = createDemoScorecardStore();
        const sc1 = store.getScorecard("e1001");
        const demoCourseMap = store.getCourseMap("demo-fictional-18");
        const demoMapsList = store.getCourseMapsList();

        let mapStatus = 503;
        let roundsEmpty = false;
        let mapsListStatus = 200;
        let mapFetchesAfterRelogin = 0;

        await page.route("**/api/v1/**", async (route) => {
          const url = new URL(route.request().url());
          if (url.pathname === "/api/v1/auth/login") {
            mapStatus = 200;
            mapsListStatus = 200;
            return route.fulfill({ status: 200, contentType: "application/json", body: '{"authenticated":true}' });
          }
          if (url.pathname === "/api/v1/auth/logout") {
            return route.fulfill({ status: 200, contentType: "application/json", body: '{"authenticated":false}' });
          }
          if (url.pathname === "/api/v1/rounds") {
            return route.fulfill({
              status: 200,
              contentType: "application/json",
              body: JSON.stringify(
                roundsEmpty
                  ? { timezone: "Asia/Taipei", session_gap_seconds: 10800, unknown_time_event_count: 0, rounds: [] }
                  : store.getRoundsList(),
              ),
            });
          }
          if (url.pathname === "/api/v1/rounds/e1001") {
            return route.fulfill({
              status: 200,
              contentType: "application/json",
              body: JSON.stringify(sc1),
            });
          }
          if (url.pathname === "/api/v1/courses/maps") {
            if (mapsListStatus === 401) {
              return route.fulfill({ status: 401, contentType: "application/json", body: '{"detail":"unauthenticated"}' });
            }
            return route.fulfill({
              status: 200,
              contentType: "application/json",
              body: JSON.stringify(demoMapsList),
            });
          }
          if (url.pathname === "/api/v1/courses/demo-fictional-18/map") {
            if (mapStatus === 200) {
              mapFetchesAfterRelogin += 1;
              return route.fulfill({
                status: 200,
                contentType: "application/json",
                body: JSON.stringify(demoCourseMap),
              });
            }
            return route.fulfill({
              status: mapStatus,
              contentType: "application/json",
              body: JSON.stringify({ detail: mapStatus === 401 ? "unauthenticated" : "database unavailable" }),
            });
          }
          return route.fulfill({ status: 404, body: "{}" });
        });

        // 3a. 球道圖 503 失敗：仍顯示示意圖、顯示失敗提示、點桿次照常運作
        await page.goto(`${BASE_URL}/scorecard`, { waitUntil: "networkidle" });
        await page.locator('[data-testid="round-card-e1001"]').tap();
        await page.waitForSelector('[data-testid="scorecard-detail-view"]');
        await page.getByTestId("hole-row-1").locator("button").tap();
        await page.waitForSelector('[data-testid="hole-map-fallback-note"]');
        assert.equal(
          await page.locator('[data-testid="hole-map-panel"]').getAttribute("data-map-mode"),
          "schematic",
        );
        await page.locator('[data-testid^="hole-map-shot-"]').first().tap();
        assert.match(
          await page.locator('[data-testid="hole-map-selected-badge"]').innerText(),
          /已選：#1/,
        );

        // 3b. 返回清單 → 設為「無球局」並點「看球場圖」時遭遇 401 登入過期 → 跳登入畫面
        roundsEmpty = true;
        await page.locator("button", { hasText: "← 成績卡" }).tap();
        await page.locator("button", { hasText: "← 球局清單" }).tap();
        await page.waitForSelector('[data-testid="rounds-list-view"]');
        mapsListStatus = 401;
        await page.locator('[data-testid="open-course-maps-btn"]').tap();
        await page.waitForSelector('[data-testid="login-panel"]');

        // 3c. 重新登入後直接回到「看球場圖」，在沒有球局的情況下也能瀏覽球道圖（且快取已清空重新讀取）
        await page.locator('input[type="password"]').fill("dummy-test-pass");
        await page.locator('button[type="submit"]').tap();
        await page.waitForSelector('[data-testid="course-maps-view"]');
        await page.waitForSelector('[data-testid="hole-map-panel"][data-map-mode="outline"]');
        assert.equal(mapFetchesAfterRelogin, 1, "re-login must refetch course map after cache cleared");

        // 3d. 登出後快取必須清空（再登入會重新抓一次）
        await page.locator("button", { hasText: "登出" }).tap();
        await page.waitForSelector('[data-testid="login-panel"]');
        await page.locator('input[type="password"]').fill("dummy-test-pass");
        await page.locator('button[type="submit"]').tap();
        await page.waitForSelector('[data-testid="rounds-list-view"]');
        await page.locator('[data-testid="open-course-maps-btn"]').tap();
        await page.waitForSelector('[data-testid="hole-map-panel"][data-map-mode="outline"]');
        assert.equal(mapFetchesAfterRelogin, 2, "logout must clear in-memory course map cache");

        console.log("PASS 3: map 503 fallback, 401 re-auth, logout cache clear, and 0-round course map browsing");
      } finally {
        await context.close();
      }
    }

    console.log("ALL HOLE-MAP 360px TOUCH TESTS PASSED");
  } finally {
    if (browser) await browser.close();
    server.kill();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
