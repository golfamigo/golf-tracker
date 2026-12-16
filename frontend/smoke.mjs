import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import maplibre from "maplibre-gl";

test("static home and MapLibre", async () => {
  const html = await readFile(".next/server/app/index.html", "utf8");
  assert.match(html, /Hello Golf Tracker/);
  assert.ok(html.includes(maplibre.getVersion()));
});
