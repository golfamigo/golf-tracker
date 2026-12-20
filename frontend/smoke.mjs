import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import maplibre from "maplibre-gl";

test("static home and events routes render Step 2 UI without delete/clear controls", async () => {
  const homeHtml = await readFile(".next/server/app/index.html", "utf8");
  assert.match(homeHtml, /Golf Tracker/);
  assert.match(homeHtml, /NFC 刷標籤紀錄/);
  assert.match(homeHtml, /開始刷標籤/);
  assert.match(homeHtml, /已上傳/);
  assert.match(homeHtml, /待上傳/);
  assert.doesNotMatch(homeHtml, /刪除|清空/);

  const eventsHtml = await readFile(".next/server/app/events.html", "utf8");
  assert.match(eventsHtml, /已上傳事件清單/);
  assert.doesNotMatch(eventsHtml, /刪除|清空/);

  assert.ok(typeof maplibre.getVersion() === "string" && maplibre.getVersion().length > 0);
});
