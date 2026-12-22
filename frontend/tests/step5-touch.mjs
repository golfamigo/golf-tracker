/**
 * 第 5 步 360 px 真實觸控事件行為驗證（涵蓋 PR #21 審核退件第 1–6 項與截圖）。
 *
 * 僅使用虛構示範資料（Null Island 0°, 0°）與 Playwright 路由模擬，不連線真實資料庫。
 * 執行方式：node frontend/tests/step5-touch.mjs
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
const SHOT_DIR = path.join(REPO_ROOT, "docs", "screenshots", "step5");
const PORT = 3106;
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

async function assertBannerVisibleAndNoButtonOverlap(page, bannerSelector, label) {
  const result = await page.evaluate((sel) => {
    const banner = document.querySelector(sel);
    if (!banner) return { found: false };
    const b = banner.getBoundingClientRect();
    const overlaps = [];
    for (const el of document.querySelectorAll("button, a, select, input")) {
      if (banner.contains(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const hit = !(r.right <= b.left + 0.5 || r.left >= b.right - 0.5 || r.bottom <= b.top + 0.5 || r.top >= b.bottom - 0.5);
      if (hit) {
        overlaps.push({
          tag: el.tagName,
          text: (el.textContent || "").trim().slice(0, 24),
        });
      }
    }
    return {
      found: true,
      top: Math.round(b.top),
      bottom: Math.round(b.bottom),
      innerHeight: window.innerHeight,
      overlaps,
    };
  }, bannerSelector);

  assert.equal(result.found, true, `${label}: banner ${bannerSelector} not found`);
  assert.ok(
    result.top >= 0 && result.bottom <= result.innerHeight,
    `${label}: banner out of viewport (top=${result.top}, bottom=${result.bottom}, vh=${result.innerHeight})`,
  );
  assert.deepEqual(result.overlaps, [], `${label}: banner overlaps controls: ${JSON.stringify(result.overlaps)}`);
  return result;
}

async function assertNoHorizontalOverflowAndMin44(page, label) {
  const m = await page.evaluate(() => {
    const doc = document.documentElement;
    const small = [];
    for (const el of document.querySelectorAll("button, a, select")) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.height < 43.5) {
        small.push({ tag: el.tagName, text: (el.textContent || "").trim().slice(0, 20), h: Math.round(r.height) });
      }
    }
    return { scrollWidth: doc.scrollWidth, clientWidth: doc.clientWidth, small };
  });
  assert.ok(m.scrollWidth <= m.clientWidth, `${label}: horizontal overflow ${m.scrollWidth} > ${m.clientWidth}`);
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
    [path.join(FRONTEND_DIR, "node_modules", "next", "dist", "bin", "next"), "start", "-p", String(PORT), "-H", "127.0.0.1"],
    { cwd: FRONTEND_DIR, stdio: ["ignore", "pipe", "pipe"] },
  );

  let browser = null;
  try {
    await waitForServer(`${BASE_URL}/scorecard`);
    browser = await chromium.launch({ headless: true, channel: "msedge" });

    // =========================================================================
    // 測試 1：單洞頁捲到底按「設為不計」回 503，失敗提示須在畫面內且不遮住按鈕；
    //         成功後提示亦須在畫面內、不遮按鈕，且維持原捲動位置
    // =========================================================================
    {
      const demo = createDemoScorecardStore();
      const { context, page } = await newMobilePage(browser);
      let overrideMode = "503";

      await page.route("**/api/v1/**", async (route) => {
        const req = route.request();
        const url = new URL(req.url());
        if (url.pathname === "/api/v1/rounds" && req.method() === "GET") {
          return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(demo.getRoundsList()) });
        }
        if (url.pathname === "/api/v1/rounds/e1001" && req.method() === "GET") {
          return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(demo.getScorecard("e1001")) });
        }
        const mOverride = url.pathname.match(/^\/api\/v1\/events\/(\d+)\/hole-override$/);
        if (mOverride && req.method() === "POST") {
          if (overrideMode === "503") {
            return route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ detail: "database unavailable" }) });
          }
          const evId = Number(mOverride[1]);
          const body = req.postDataJSON();
          demo.applyHoleOverride("e1001", evId, body);
          return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ event_id: evId, action: body.action, manual_hole: body.hole_number ?? null, override_id: 99, changed: true, updated_at: new Date().toISOString() }),
          });
        }
        return route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ detail: "not mocked" }) });
      });

      await page.goto(`${BASE_URL}/scorecard`, { waitUntil: "networkidle" });
      await page.getByTestId("round-card-e1001").tap();
      await page.getByTestId("scorecard-detail-view").waitFor({ state: "visible" });
      await page.getByTestId("hole-row-4").locator("button").tap();
      await page.getByTestId("hole-detail-view").waitFor({ state: "visible" });

      const sc4 = demo.getScorecard("e1001");
      const h4Evs = sc4.events.filter((e) => !e.is_hidden && e.effective_hole === 4);
      const lastShot = h4Evs[h4Evs.length - 1];

      // 捲到單洞頁最底部並觸控「設為不計」（回 503）
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      const scrollAtBottom = await page.evaluate(() => window.scrollY);
      assert.ok(scrollAtBottom > 300, `expected scrolled down, got scrollY=${scrollAtBottom}`);

      await page.getByTestId(`shot-exclude-btn-${lastShot.id}`).tap();
      await page.getByTestId("action-banner-server").waitFor({ state: "visible" });
      const errPos = await assertBannerVisibleAndNoButtonOverlap(page, '[data-testid="action-banner-server"]', "Item 1 (503 at bottom)");
      await assertNoHorizontalOverflowAndMin44(page, "Item 1 (503 at bottom)");

      // 補拍截圖 1：單洞頁捲到底操作失敗
      await page.screenshot({
        path: path.join(SHOT_DIR, "scorecard_demo_360px_hole_bottom_error.png"),
        fullPage: false,
      });
      console.log(`[PASS Item 1a] bottom 503 banner in viewport (top=${errPos.top}, bottom=${errPos.bottom}, overlaps=0) & screenshot saved`);

      // 改為 200 成功後再點一次「設為不計」：成功提示也在畫面內、不遮按鈕、且不跳回頂端
      overrideMode = "200";
      await page.getByTestId(`shot-exclude-btn-${lastShot.id}`).tap();
      await page.getByTestId("action-banner-success").waitFor({ state: "visible" });
      const okPos = await assertBannerVisibleAndNoButtonOverlap(page, '[data-testid="action-banner-success"]', "Item 1 (200 at bottom)");
      const scrollAfterSave = await page.evaluate(() => window.scrollY);
      assert.ok(scrollAfterSave > 200, `in-view save must keep scroll position, got scrollY=${scrollAfterSave}`);
      console.log(`[PASS Item 1b] bottom 200 success banner in viewport (top=${okPos.top}, bottom=${okPos.bottom}, scrollY=${scrollAfterSave})`);

      await context.close();
    }

    // =========================================================================
    // 測試 2：切換畫面與上一洞／下一洞皆從頂端開始（含第 18 洞開啟後截圖）；
    //         同畫面存檔後維持原位置
    // =========================================================================
    {
      const { context, page } = await newMobilePage(browser);
      await page.goto(`${BASE_URL}/scorecard?demo=1`, { waitUntil: "networkidle" });
      await page.getByTestId("round-card-e1001").tap();
      await page.getByTestId("scorecard-detail-view").waitFor({ state: "visible" });

      // 捲到成績卡下方第 18 洞並觸控點進第 18 洞
      await page.getByTestId("hole-row-18").scrollIntoViewIfNeeded();
      const beforeHole18Scroll = await page.evaluate(() => window.scrollY);
      assert.ok(beforeHole18Scroll > 400, `expected scrolled down before tapping hole 18, got ${beforeHole18Scroll}`);

      await page.getByTestId("hole-row-18").locator("button").tap();
      await page.getByTestId("hole-detail-view").waitFor({ state: "visible" });
      await page.waitForTimeout(80);
      const hole18Scroll = await page.evaluate(() => window.scrollY);
      const headingRect = await page.getByTestId("hole-detail-heading").boundingBox();
      assert.equal(hole18Scroll, 0, `expected scrollY=0 after opening hole 18, got ${hole18Scroll}`);
      assert.ok(headingRect && headingRect.y >= 0 && headingRect.y < 400, `hole 18 heading must be visible near top: ${JSON.stringify(headingRect)}`);
      await assertNoHorizontalOverflowAndMin44(page, "Item 2 (hole 18 top)");

      // 補拍截圖 2：第 18 洞開啟後
      await page.screenshot({
        path: path.join(SHOT_DIR, "scorecard_demo_360px_hole18_top.png"),
        fullPage: false,
      });

      // 在第 18 洞往下捲，按「上一洞」→ 須回到頂端
      await page.evaluate(() => window.scrollTo(0, 350));
      await page.getByRole("button", { name: "上一洞" }).tap();
      await page.waitForTimeout(80);
      assert.equal(await page.evaluate(() => window.scrollY), 0, "prev hole must scroll to top");
      assert.match(await page.getByTestId("hole-detail-heading").textContent(), /第 17 洞/);

      // 在第 17 洞往下捲，按「下一洞」→ 須回到頂端
      await page.evaluate(() => window.scrollTo(0, 350));
      await page.getByRole("button", { name: "下一洞" }).tap();
      await page.waitForTimeout(80);
      assert.equal(await page.evaluate(() => window.scrollY), 0, "next hole must scroll to top");
      assert.match(await page.getByTestId("hole-detail-heading").textContent(), /第 18 洞/);

      // 同畫面內存檔（捲到第 18 洞底部按最後一桿「隱藏此筆」）→ 維持捲動位置不跳回 0
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      const yBeforeInPlace = await page.evaluate(() => window.scrollY);
      assert.ok(yBeforeInPlace > 200);
      await page.locator('[data-testid^="shot-item-"]').last().getByRole("button", { name: "隱藏此筆" }).tap();
      await page.getByTestId("action-banner-success").waitFor({ state: "visible" });
      const yAfterInPlace = await page.evaluate(() => window.scrollY);
      assert.ok(yAfterInPlace > 150, `in-view save must preserve scrollY, got ${yAfterInPlace}`);

      // 返回成績卡 → 頂端；開未計入 → 頂端；回清單 → 頂端
      await page.getByRole("button", { name: "← 成績卡" }).tap();
      await page.waitForTimeout(80);
      assert.equal(await page.evaluate(() => window.scrollY), 0, "back to scorecard must scroll to top");

      await page.getByTestId("open-unaccounted-btn").scrollIntoViewIfNeeded();
      await page.getByTestId("open-unaccounted-btn").tap();
      await page.getByTestId("unaccounted-list-view").waitFor({ state: "visible" });
      await page.waitForTimeout(80);
      assert.equal(await page.evaluate(() => window.scrollY), 0, "open unaccounted must scroll to top");

      await page.evaluate(() => window.scrollTo(0, 300));
      await page.getByRole("button", { name: "← 成績卡" }).tap();
      await page.waitForTimeout(80);
      assert.equal(await page.evaluate(() => window.scrollY), 0, "unaccounted -> scorecard must scroll to top");

      await page.evaluate(() => window.scrollTo(0, 400));
      await page.getByRole("button", { name: "← 球局清單" }).tap();
      await page.waitForTimeout(80);
      assert.equal(await page.evaluate(() => window.scrollY), 0, "scorecard -> list must scroll to top");

      console.log("[PASS Item 2] all screen switches & prev/next hole reset scrollY=0, in-view save preserved scrollY, hole18 screenshot saved");
      await context.close();
    }

    // =========================================================================
    // 測試 3：存檔成功後不在背景重抓球局清單；清單失敗絕不蓋掉已載入的成績卡；
    //         返回清單時才重新抓球局清單
    // =========================================================================
    {
      const demo = createDemoScorecardStore();
      const { context, page } = await newMobilePage(browser);
      let roundsListCalls = 0;

      await page.route("**/api/v1/**", async (route) => {
        const req = route.request();
        const url = new URL(req.url());
        if (url.pathname === "/api/v1/rounds" && req.method() === "GET") {
          roundsListCalls += 1;
          if (roundsListCalls === 1) {
            return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(demo.getRoundsList()) });
          }
          // 之後球局清單一律回 503
          return route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ detail: "database unavailable" }) });
        }
        if (url.pathname === "/api/v1/rounds/e1001" && req.method() === "GET") {
          return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(demo.getScorecard("e1001")) });
        }
        if (url.pathname === "/api/v1/suggestions/resolve" && req.method() === "POST") {
          const body = req.postDataJSON();
          demo.applySuggestionResolve("e1001", body);
          return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({ ...body, status: "accepted", resolution_id: 1, event_adjustment_id: 2, changed: true }),
          });
        }
        return route.fulfill({ status: 404, contentType: "application/json", body: "{}" });
      });

      await page.goto(`${BASE_URL}/scorecard`, { waitUntil: "networkidle" });
      assert.equal(roundsListCalls, 1);
      await page.getByTestId("round-card-e1001").tap();
      await page.getByTestId("scorecard-detail-view").waitFor({ state: "visible" });

      // 觸控接受建議 → 成功後不得背景呼叫 /api/v1/rounds，也不得把成績卡換成錯誤畫面
      await page.getByTestId("suggestion-accept-btn").tap();
      await page.getByTestId("action-banner-success").waitFor({ state: "visible" });
      await page.waitForTimeout(150);
      assert.equal(roundsListCalls, 1, "save must NOT trigger background GET /api/v1/rounds");
      assert.equal(await page.getByTestId("scorecard-detail-view").isVisible(), true, "scorecard must remain visible after save");
      assert.equal(await page.getByTestId("page-error-panel").count(), 0, "error screen must NOT replace loaded scorecard");

      // 點「← 球局清單」時才重抓清單
      await page.getByRole("button", { name: "← 球局清單" }).tap();
      await page.getByTestId("page-error-panel").waitFor({ state: "visible" });
      assert.equal(roundsListCalls, 2, "returning to list must refresh GET /api/v1/rounds");
      console.log("[PASS Item 3] save does not refetch list or overwrite scorecard; list refreshes on return");
      await context.close();
    }

    // =========================================================================
    // 測試 4：登入過期重新登入後，若單場成績讀取失敗，提供「重新嘗試」與「球局清單」按鈕
    // =========================================================================
    {
      const demo = createDemoScorecardStore();
      const { context, page } = await newMobilePage(browser);
      let roundDetailMode = "200";
      let resolveMode = "401";

      await page.route("**/api/v1/**", async (route) => {
        const req = route.request();
        const url = new URL(req.url());
        if (url.pathname === "/api/v1/rounds" && req.method() === "GET") {
          return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(demo.getRoundsList()) });
        }
        if (url.pathname === "/api/v1/rounds/e1001" && req.method() === "GET") {
          if (roundDetailMode === "503") {
            return route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ detail: "database unavailable" }) });
          }
          return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(demo.getScorecard("e1001")) });
        }
        if (url.pathname === "/api/v1/suggestions/resolve" && req.method() === "POST") {
          if (resolveMode === "401") {
            return route.fulfill({ status: 401, contentType: "application/json", body: JSON.stringify({ detail: "unauthenticated" }) });
          }
          return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ changed: true }) });
        }
        if (url.pathname === "/api/v1/auth/login" && req.method() === "POST") {
          return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ authenticated: true }) });
        }
        return route.fulfill({ status: 404, contentType: "application/json", body: "{}" });
      });

      await page.goto(`${BASE_URL}/scorecard`, { waitUntil: "networkidle" });
      await page.getByTestId("round-card-e1001").tap();
      await page.getByTestId("scorecard-detail-view").waitFor({ state: "visible" });

      // 觸發 401 登入過期
      await page.getByTestId("suggestion-accept-btn").tap();
      await page.getByTestId("login-panel").waitFor({ state: "visible" });

      // 重登成功但單場成績回 503 → 必須看到「重新嘗試」與「球局清單」，不可卡在空白頁
      roundDetailMode = "503";
      await page.locator('input[type="password"]').fill("synthetic-pass");
      await page.getByRole("button", { name: "登入" }).tap();
      await page.getByTestId("scorecard-load-error-panel").waitFor({ state: "visible" });
      assert.equal(await page.getByTestId("scorecard-retry-btn").isVisible(), true);
      assert.equal(await page.getByTestId("scorecard-back-to-list-btn").isVisible(), true);
      await assertNoHorizontalOverflowAndMin44(page, "Item 4 (reauth recovery panel)");

      // 按「重新嘗試」成功載回成績卡
      roundDetailMode = "200";
      await page.getByTestId("scorecard-retry-btn").tap();
      await page.getByTestId("scorecard-detail-view").waitFor({ state: "visible" });

      // 再測一次 401 → 503 後按「球局清單」回到清單頁
      await page.getByTestId("suggestion-accept-btn").tap();
      await page.getByTestId("login-panel").waitFor({ state: "visible" });
      roundDetailMode = "503";
      await page.locator('input[type="password"]').fill("synthetic-pass");
      await page.getByRole("button", { name: "登入" }).tap();
      await page.getByTestId("scorecard-load-error-panel").waitFor({ state: "visible" });
      await page.getByTestId("scorecard-back-to-list-btn").tap();
      await page.getByTestId("rounds-list-view").waitFor({ state: "visible" });

      console.log("[PASS Item 4] re-login + scorecard 503 displays retry & rounds-list buttons and both work via tap");
      await context.close();
    }

    // =========================================================================
    // 測試 5：單洞圖重疊桿次錯開可辨識與點選；點下方清單桿次時圖上標出
    // =========================================================================
    {
      const demo = createDemoScorecardStore();
      const sc1 = demo.getScorecard("e1001");
      const h4Evs = sc1.events.filter((e) => !e.is_hidden && e.effective_hole === 4);
      assert.equal(h4Evs.length, 6);

      const { context, page } = await newMobilePage(browser);
      await page.goto(`${BASE_URL}/scorecard?demo=1`, { waitUntil: "networkidle" });
      await page.getByTestId("round-card-e1001").tap();
      await page.getByTestId("hole-row-4").locator("button").tap();
      await page.getByTestId("hole-map-panel").waitFor({ state: "visible" });

      // 驗證 6 桿標記彼此皆錯開、未互相覆蓋
      const centers = [];
      for (const ev of h4Evs) {
        const box = await page.getByTestId(`hole-map-shot-${ev.id}`).boundingBox();
        assert.ok(box && box.width > 10 && box.height > 10, `shot ${ev.id} marker must be visible`);
        centers.push({ id: ev.id, cx: box.x + box.width / 2, cy: box.y + box.height / 2 });
      }
      for (let i = 0; i < centers.length; i += 1) {
        for (let j = i + 1; j < centers.length; j += 1) {
          const d = Math.hypot(centers[i].cx - centers[j].cx, centers[i].cy - centers[j].cy);
          assert.ok(d >= 18, `rendered markers ${i + 1} and ${j + 1} overlap too closely (${d.toFixed(1)}px)`);
        }
      }

      // 觸控圖上原本被蓋住的第 2 桿（罰桿）與第 5 桿（推桿）皆可獨立選取
      await page.getByTestId(`hole-map-shot-${h4Evs[1].id}`).tap();
      assert.equal(await page.getByTestId(`hole-map-shot-${h4Evs[1].id}`).getAttribute("data-selected"), "true");
      assert.match(await page.getByTestId("hole-map-selected-badge").textContent(), /#2/);

      await page.getByTestId(`hole-map-shot-${h4Evs[4].id}`).tap();
      assert.equal(await page.getByTestId(`hole-map-shot-${h4Evs[4].id}`).getAttribute("data-selected"), "true");
      assert.match(await page.getByTestId("hole-map-selected-badge").textContent(), /#5/);

      // 觸控下方清單第 3 桿（罰桿貼紙）→ 圖上標記同步標出 #3
      await page.getByTestId(`shot-select-btn-${h4Evs[2].id}`).tap();
      assert.equal(await page.getByTestId(`hole-map-shot-${h4Evs[2].id}`).getAttribute("data-selected"), "true");
      assert.match(await page.getByTestId("hole-map-selected-badge").textContent(), /#3/);
      await page.getByTestId("hole-map-panel").scrollIntoViewIfNeeded();

      // 補拍截圖 3：重疊桿次（顯示 6 桿全部錯開、指引線與 #3 在圖上標出）
      await page.screenshot({
        path: path.join(SHOT_DIR, "scorecard_demo_360px_overlapping_shots.png"),
        fullPage: false,
      });
      // 同步更新原本單洞全頁截圖，讓其也呈現新版錯開標記
      await page.screenshot({
        path: path.join(SHOT_DIR, "scorecard_demo_360px_hole.png"),
        fullPage: true,
      });

      console.log("[PASS Item 5] all 6 overlapping markers separated & tappable; list tap highlights map marker & screenshot saved");
      await context.close();
    }

    // =========================================================================
    // 測試 6：點球局後立即顯示載入中，並防止重複點擊
    // =========================================================================
    {
      const demo = createDemoScorecardStore();
      const { context, page } = await newMobilePage(browser);
      let detailCalls = 0;
      let releaseDetail = null;
      const detailGate = new Promise((resolve) => {
        releaseDetail = resolve;
      });

      await page.route("**/api/v1/**", async (route) => {
        const req = route.request();
        const url = new URL(req.url());
        if (url.pathname === "/api/v1/rounds" && req.method() === "GET") {
          return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(demo.getRoundsList()) });
        }
        if (url.pathname.startsWith("/api/v1/rounds/") && req.method() === "GET") {
          detailCalls += 1;
          await detailGate;
          return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(demo.getScorecard("e1001")) });
        }
        return route.fulfill({ status: 404, contentType: "application/json", body: "{}" });
      });

      await page.goto(`${BASE_URL}/scorecard`, { waitUntil: "networkidle" });
      await page.getByTestId("round-card-e1001").tap();

      // 立即顯示載入中且禁用球局卡
      await page.getByTestId("round-opening-status").waitFor({ state: "visible" });
      await page.getByTestId("round-card-loading-badge").waitFor({ state: "visible" });
      assert.equal(await page.getByTestId("round-card-e1001").isDisabled(), true);
      assert.equal(await page.getByTestId("round-card-e2001").isDisabled(), true);

      // 模擬使用者快速連點第 2 次（force: true 繞過 disabled 檢查，仍須被程式擋下）
      await page.getByTestId("round-card-e1001").tap({ force: true });
      await page.waitForTimeout(80);
      assert.equal(detailCalls, 1, `duplicate tap must not send second request, got ${detailCalls}`);

      // 放行回應後順利進入成績卡
      releaseDetail();
      await page.getByTestId("scorecard-detail-view").waitFor({ state: "visible" });
      assert.equal(detailCalls, 1);

      console.log("[PASS Item 6] round tap shows loading state immediately and blocks duplicate taps");
      await context.close();
    }

    // =========================================================================
    // 測試 7（複審必修）：單洞中間一桿（第 4 洞 #2）沒有定位時，圖上跳號沿用清單編號
    //                     （#1、#3、#4、#5、#6），且無定位桿顯示「沒有定位，圖上無法標出」
    // =========================================================================
    {
      const demo = createDemoScorecardStore();
      const sc1 = demo.getScorecard("e1001");
      const h4Evs = sc1.events.filter((e) => !e.is_hidden && e.effective_hole === 4);
      const noLocShotId = h4Evs[1].id; // 第 2 筆改為沒有定位
      const patchedScorecard = {
        ...sc1,
        events: sc1.events.map((ev) =>
          ev.id === noLocShotId
            ? {
                ...ev,
                has_location: false,
                original_lat: null,
                original_lon: null,
                current_lat: null,
                current_lon: null,
                inferred_without_location: true,
              }
            : ev,
        ),
      };

      const { context, page } = await newMobilePage(browser);
      await page.route("**/api/v1/**", async (route) => {
        const req = route.request();
        const url = new URL(req.url());
        if (url.pathname === "/api/v1/rounds" && req.method() === "GET") {
          return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify(demo.getRoundsList()),
          });
        }
        if (url.pathname === "/api/v1/rounds/e1001" && req.method() === "GET") {
          return route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify(patchedScorecard),
          });
        }
        return route.fulfill({ status: 404, contentType: "application/json", body: "{}" });
      });

      await page.goto(`${BASE_URL}/scorecard`, { waitUntil: "networkidle" });
      await page.getByTestId("round-card-e1001").tap();
      await page.getByTestId("scorecard-detail-view").waitFor({ state: "visible" });
      await page.getByTestId("hole-row-4").locator("button").tap();
      await page.getByTestId("hole-map-panel").waitFor({ state: "visible" });

      // 圖上應僅有 5 個標記且編號為 1, 3, 4, 5, 6（跳過無定位的 #2）
      const mapOrders = await page.locator('[data-testid^="hole-map-shot-"]').evaluateAll((els) =>
        els
          .map((el) => Number(el.getAttribute("data-order")))
          .sort((a, b) => a - b),
      );
      assert.deepEqual(mapOrders, [1, 3, 4, 5, 6]);
      assert.equal(await page.getByTestId(`hole-map-shot-${noLocShotId}`).count(), 0);
      assert.match(await page.getByTestId("hole-map-cluster-note").textContent(), /#3–4、#5–6/);
      assert.match(
        (await page.getByTestId(`hole-map-shot-${h4Evs[2].id}`).getAttribute("aria-label")) ?? "",
        /^第 3 筆：/,
      );
      assert.match(
        (await page.getByTestId(`hole-map-shot-${h4Evs[5].id}`).getAttribute("aria-label")) ?? "",
        /^第 6 筆：/,
      );

      // 觸控清單 #3 → 圖上顯示「已選：#3 罰桿貼紙」
      await page.getByTestId(`shot-select-btn-${h4Evs[2].id}`).tap();
      assert.match(await page.getByTestId("hole-map-selected-badge").textContent(), /已選：#3 罰桿貼紙/);
      assert.equal(await page.getByTestId(`hole-map-shot-${h4Evs[2].id}`).getAttribute("data-selected"), "true");

      // 觸控清單 #6 → 圖上顯示「已選：#6 推桿」
      await page.getByTestId(`shot-select-btn-${h4Evs[5].id}`).tap();
      assert.match(await page.getByTestId("hole-map-selected-badge").textContent(), /已選：#6 推桿/);
      assert.equal(await page.getByTestId(`hole-map-shot-${h4Evs[5].id}`).getAttribute("data-selected"), "true");

      // 觸控沒有定位的清單 #2 → 清單顯示「沒有定位，圖上無法標出」，不得顯示「圖上已標出」，圖上無已選徽章
      await page.getByTestId(`shot-select-btn-${noLocShotId}`).tap();
      const noLocItemText = (await page.getByTestId(`shot-item-${noLocShotId}`).textContent()) ?? "";
      assert.match(noLocItemText, /沒有定位，圖上無法標出/);
      assert.doesNotMatch(noLocItemText, /圖上已標出/);
      assert.equal(await page.getByTestId("hole-map-selected-badge").count(), 0);
      await assertNoHorizontalOverflowAndMin44(page, "Item 7 (no-location mid shot)");

      console.log("[PASS Item 7] mid-hole no-location shot skipped cleanly on map (#1,#3,#4,#5,#6) and labeled in list");
      await context.close();
    }

    console.log("\n[ALL PASS] All 7 real-touch behavioral checks & 3 new 360px screenshots passed!");
  } finally {
    if (browser) {
      await browser.close();
    }
    server.kill();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
