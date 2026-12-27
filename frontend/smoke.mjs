import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import maplibre from "maplibre-gl";

test("static home, events, clubs, map, and scorecard routes render Step 5 UI with isolated maplibre bundle and no delete/clear controls", async () => {
  const homeHtml = await readFile(".next/server/app/index.html", "utf8");
  assert.match(homeHtml, /Golf Tracker/);
  assert.match(homeHtml, /NFC 刷標籤紀錄/);
  assert.match(homeHtml, /開始刷標籤/);
  assert.match(homeHtml, /我的球桿/);
  assert.match(homeHtml, /衛星地圖/);
  assert.match(homeHtml, /成績/);
  assert.match(homeHtml, /已上傳/);
  assert.match(homeHtml, /待上傳/);
  assert.doesNotMatch(homeHtml, /刪除|清空/);
  assert.doesNotMatch(homeHtml, /maplibre/i);

  const eventsHtml = await readFile(".next/server/app/events.html", "utf8");
  assert.match(eventsHtml, /已上傳事件清單/);
  assert.match(eventsHtml, /我的球桿/);
  assert.match(eventsHtml, /衛星地圖/);
  assert.match(eventsHtml, /成績/);
  assert.doesNotMatch(eventsHtml, /刪除|清空/);
  assert.doesNotMatch(eventsHtml, /maplibre/i);

  const clubsHtml = await readFile(".next/server/app/clubs.html", "utf8");
  assert.match(clubsHtml, /我的球桿/);
  assert.match(clubsHtml, /衛星地圖/);
  assert.match(clubsHtml, /成績/);
  assert.doesNotMatch(clubsHtml, /刪除|清空/);
  assert.doesNotMatch(clubsHtml, /maplibre/i);

  const mapHtml = await readFile(".next/server/app/map.html", "utf8");
  assert.match(mapHtml, /衛星地圖/);
  assert.doesNotMatch(mapHtml, /刪除|清空/);

  const scorecardHtml = await readFile(".next/server/app/scorecard.html", "utf8");
  assert.match(scorecardHtml, /成績/);
  assert.doesNotMatch(scorecardHtml, /刪除|清空/);
  assert.doesNotMatch(scorecardHtml, /maplibre/i);

  const statsHtml = await readFile(".next/server/app/stats.html", "utf8");
  assert.match(statsHtml, /各球桿距離/);
  assert.doesNotMatch(statsHtml, /刪除|清空/);
  assert.doesNotMatch(statsHtml, /maplibre/i);
  assert.match(homeHtml, /距離與分析/);

  assert.ok(typeof maplibre.getVersion() === "string" && maplibre.getVersion().length > 0);
});
