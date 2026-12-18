import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import maplibre from "maplibre-gl";

test("static home renders Step 1 NFC page and keeps MapLibre package intact", async () => {
  const html = await readFile(".next/server/app/index.html", "utf8");
  assert.match(html, /Golf Tracker/);
  assert.match(html, /NFC 刷標籤紀錄/);
  assert.match(html, /開始刷標籤/);
  assert.match(html, /總筆數/);
  assert.doesNotMatch(html, /刪除|清空/);
  assert.ok(typeof maplibre.getVersion() === "string" && maplibre.getVersion().length > 0);
});
