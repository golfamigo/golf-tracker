import { test } from "node:test";
import assert from "node:assert/strict";
import { placeDistanceLabels, roundedPath } from "../lib/hole-map-art.mjs";
import { computeHoleOutlineProjection } from "../lib/scorecard-logic.mjs";

const square = [
  { x: 0, y: 0 },
  { x: 100, y: 0 },
  { x: 100, y: 100 },
  { x: 0, y: 100 },
];
const numbers = (d) => [...d.matchAll(/-?\d+(?:\.\d+)?/g)].map(Number);

test("rounded outlines stay inside the original shape", () => {
  const d = roundedPath(square, { radius: 500 });
  assert.match(d, /^M.* Z$/);
  assert.ok(numbers(d).every((n) => n >= 0 && n <= 100), d);
  assert.equal(d.match(/Q/g).length, 4);
});

test("an open line keeps both ends", () => {
  const d = roundedPath(square, { closed: false, radius: 10 });
  assert.ok(d.startsWith("M0,0 ") && d.endsWith("L0,100"), d);
  assert.equal(d.match(/Q/g).length, 2);
  assert.equal(roundedPath([{ x: 1, y: 1 }]), "");
});

const shot = (order, x, y, lat, tag_kind = "club") => ({
  order,
  x,
  y,
  rawX: x,
  rawY: y,
  event: { id: order, tag_kind, current_lat: lat, current_lon: 0 },
});
const bounds = { width: 320, height: 400 };
const format = (yards) => `${yards} 碼`;

test("each full shot gets its distance, placed inside the map and off the markers", () => {
  const shots = [shot(1, 160, 370, 0), shot(2, 160, 190, 0.0018), shot(3, 160, 40, 0.0033)];
  const labels = placeDistanceLabels(shots, format, bounds);
  assert.deepEqual(labels.map((l) => l.order), [2, 3]);
  // 0.0018 度緯度約 200 公尺
  assert.ok(Math.abs(labels[0].yards - 219) <= 1, String(labels[0].yards));
  for (const label of labels) {
    assert.ok(label.x >= 0 && label.x + label.w <= bounds.width);
    for (const s of shots) {
      const clear = label.x > s.x + 12 || label.x + label.w < s.x - 12 || label.y > s.y + 12 || label.y + label.h < s.y - 12;
      assert.ok(clear, `${label.text} covers shot ${s.order}`);
    }
  }
});

test("no distance across penalties, gaps in the order, or very short strokes", () => {
  const penalty = [shot(1, 160, 370, 0), shot(2, 160, 200, 0.0018, "penalty"), shot(3, 160, 40, 0.0033)];
  assert.deepEqual(placeDistanceLabels(penalty, format, bounds), []);
  const gap = [shot(1, 160, 370, 0), shot(3, 160, 40, 0.0033)];
  assert.deepEqual(placeDistanceLabels(gap, format, bounds), []);
  const putt = [shot(1, 160, 100, 0.001), shot(2, 160, 80, 0.00102)];
  assert.deepEqual(placeDistanceLabels(putt, format, bounds), []);
});

test("cart paths are kept in the data but not drawn, listed or framed", () => {
  const hole = { hole_number: 1, par: 4, route: [[0, 0], [0.003, 0]], greens: [{ label: "main", lat: 0.003, lon: 0 }] };
  const square = (lat, lon) => [[lat, lon], [lat, lon + 0.0001], [lat + 0.0001, lon + 0.0001]];
  const grass = { hole: 1, kind: "grass", certain: true, points: square(0.001, 0) };
  // 很遠、又標成不確定的車道
  const paths = ["path", "patharea"].map((kind) => ({ hole: 1, kind, certain: false, points: square(0.001, 0.01) }));
  const outlines = [grass, ...paths];
  const projection = computeHoleOutlineProjection(hole, outlines);
  assert.deepEqual(projection.shapes.map((s) => s.kind), ["grass"]);
  assert.deepEqual(projection.legendItems.map((i) => i.key), ["grass"]);
  assert.deepEqual(projection, computeHoleOutlineProjection(hole, [grass]));
  assert.equal(computeHoleOutlineProjection(hole, paths), null);
  assert.equal(outlines.length, 3);
});
