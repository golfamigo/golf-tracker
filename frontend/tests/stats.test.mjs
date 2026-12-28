import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { ensureSession, rememberAccount } from "../lib/anonymous-session.mjs";
import { adviseClub, greenDistances, isOnGreen, nearestHole, offCourseMessage, sideTendency } from "../lib/advice.mjs";
import { createCourseLocator } from "../lib/course-locator.mjs";
import { progressRows, progressText } from "../lib/progress.mjs";
import { buildShareModel, fitPaths } from "../lib/share-card.mjs";
import { defaultUnit, formatDistance, getUnit } from "../lib/units.mjs";
import { fetchClubStats, loadClubStats, saveClubStats } from "../lib/stats-client.mjs";

const club = (name, yards, extra = {}) => ({
  club_name: name,
  club_category: "iron",
  shot_count: 5,
  median_yards: yards,
  side_count: 5,
  left_count: 0,
  right_count: 0,
  ...extra,
});

const clubs = [club("1W", 230), club("7I", 150), club("8I", 135), club("SW", 70)];

test("advice picks the closest usual distance and never a putter", () => {
  const advice = adviseClub({ yards: 146, onGreen: false, clubs: [...clubs, club("PT", 145, { club_category: "putter" })] });
  assert.equal(advice.kind, "club");
  assert.equal(advice.club.club_name, "7I");
  assert.equal(advice.longer.club_name, "1W");
  assert.equal(advice.shorter.club_name, "8I");

  assert.equal(adviseClub({ yards: 146, onGreen: true, clubs }).kind, "green");
  assert.equal(adviseClub({ yards: 10, onGreen: false, clubs }).kind, "green");
  assert.equal(adviseClub({ yards: 300, onGreen: false, clubs }).kind, "long");
  assert.equal(adviseClub({ yards: 30, onGreen: false, clubs }).kind, "short");
  assert.equal(
    adviseClub({ yards: 140, onGreen: false, clubs: [club("7I", 150, { shot_count: 2 })] }).kind,
    "no_data",
  );
});

test("side tendency needs enough shots", () => {
  assert.equal(sideTendency(club("7I", 150, { right_count: 3 })), "常偏右");
  assert.equal(sideTendency(club("7I", 150, { left_count: 4 })), "常偏左");
  assert.equal(sideTendency(club("7I", 150, { side_count: 2, right_count: 2 })), null);
});

test("nearest hole, green distance and on-green check (fictional coordinates)", () => {
  const holes = [
    { hole: 1, route: [[0, 0], [0.003, 0]] },
    { hole: 2, route: [[0, 0.002], [0.003, 0.002]] },
  ];
  assert.equal(nearestHole(holes, 0.001, 0.0018), 2);
  assert.equal(nearestHole([], 0, 0), null);

  const [distance] = greenDistances({ greens: [{ label: "single", lat: 0.001, lon: 0 }] }, 0, 0);
  assert.equal(distance.yards, 122);

  const square = [[0, 0], [0, 0.001], [0.001, 0.001], [0.001, 0]];
  const outlines = [{ hole: 1, kind: "green", points: square }];
  assert.equal(isOnGreen(outlines, 1, 0.0005, 0.0005), true);
  assert.equal(isOnGreen(outlines, 2, 0.0005, 0.0005), false);
});

test("share card summarises the round and fits the path in the box", () => {
  const scorecard = {
    local_date: "2026-01-01",
    course: { name: "Null Island" },
    summary: { total: { strokes: 5, to_par: 1, putts: 2, holes_played: 1 } },
    holes: [{ hole_number: 1, par: 4, strokes: 5, event_ids: [1, 2] }],
    events: [
      { id: 1, current_lat: 0, current_lon: 0 },
      { id: 2, current_lat: 0.003, current_lon: 0.001 },
    ],
  };
  const model = buildShareModel(scorecard, {
    fairway: { hit: 1, total: 1 },
    gir: { hit: 0, total: 0 },
  });
  assert.equal(model.toPar, "+1");
  assert.deepEqual(model.facts, ["球道 1/1", "推桿 2"]);

  const [points] = fitPaths(model.paths, { x: 0, y: 0, width: 100, height: 100 });
  for (const [x, y] of points) {
    assert.ok(x >= -1e-9 && x <= 100 + 1e-9 && y >= -1e-9 && y <= 100 + 1e-9);
  }
  assert.ok(points[0][1] > points[1][1], "北方在上");
});

test("club stats are cached without coordinates and 401 is reported", async () => {
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  saveClubStats(storage, { clubs });
  assert.equal(loadClubStats(storage).length, 4);

  const result = await fetchClubStats({
    fetchImpl: async () => new Response("{}", { status: 401 }),
  });
  assert.equal(result.kind, "error");
  assert.equal(result.status, 401);
});

test("on-course advice only when standing on that course, even with a single course", () => {
  const holes = [
    { hole: 1, route: [[0, 0], [0.003, 0]] },
    { hole: 14, route: [[0, 0.002], [0.003, 0.002]] },
  ];
  // 球場內（球道旁約 55 公尺）
  assert.equal(nearestHole(holes, 0.0015, -0.0005), 1);
  // 球場外：不給洞號
  assert.equal(nearestHole(holes, 0.3, 0.3), null);
  assert.equal(nearestHole(holes, 0.0015, -0.004), null);
  assert.match(offCourseMessage(1), /目前位置不在這座球場/);
  assert.match(offCourseMessage(2), /改選球場/);
});

test("course locator asks once per spot and retries after a failure", async () => {
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  let online = false;
  const bodies = [];
  const locator = createCourseLocator({
    storage,
    fetchImpl: async (url, init) => {
      if (!online) throw new TypeError("offline");
      bodies.push(JSON.parse(init.body));
      return Response.json({ status: "ready", courses: [{ course_id: "osm-1", name: "虛構球場" }] });
    },
  });

  assert.equal((await locator.ensure(0.0011, 0.0012)).status, "unavailable");
  online = true;
  const [first, second] = await Promise.all([locator.ensure(0.0011, 0.0012), locator.ensure(0.0013, 0.0014)]);
  assert.equal(first.status, "ready");
  assert.equal(second.courses[0].course_id, "osm-1");
  assert.equal((await locator.ensure(0.0012, 0.0012)).status, "ready");
  assert.equal(bodies.length, 1);
});

test("not found is asked again after walking on, or a few minutes later", async () => {
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  let now = 0;
  let asked = 0;
  const locator = createCourseLocator({
    storage,
    now: () => now,
    fetchImpl: async (url, init) => {
      asked += 1;
      const { lat } = JSON.parse(init.body);
      return Response.json(
        lat > 0.005
          ? { status: "not_found", courses: [] }
          : { status: "ready", courses: [{ course_id: "osm-1", name: "虛構球場" }] },
      );
    },
  });

  assert.equal((await locator.ensure(0.009, 0)).status, "not_found");
  assert.equal((await locator.ensure(0.009, 0)).status, "not_found");
  assert.equal(asked, 1);
  // 走進球場（離剛才約 900 公尺）
  assert.equal((await locator.ensure(0.001, 0)).status, "ready");
  now += 11 * 60_000;
  await locator.ensure(0.009, 0);
  assert.equal(asked, 3);
});

const trendRound = (strokes, holes) => ({ strokes, holes_played: holes });

test("progress ignores short rounds and counts how many rounds ago correctly", () => {
  assert.deepEqual(progressRows([trendRound(6, 1), trendRound(3, 1)], 6), []);
  assert.equal(progressText([], 6), "打滿 6 洞的場次滿兩場，才比得出進步或退步。");

  const mixed = progressRows([trendRound(3, 1), trendRound(45, 9)], 6);
  assert.deepEqual(mixed.map((r) => r.per18), [90]);
  assert.equal(progressText(mixed, 6), "再打一場滿 6 洞的球，就能比出進步或退步。");

  const rows = (...values) => values.map((per18) => ({ per18 }));
  assert.equal(progressText(rows(80, 77), 6), "最近一場比 1 場前少了 3 桿（只比這兩場）。");
  assert.equal(progressText(rows(77, 78, 80), 6), "最近一場比 2 場前多了 3 桿（只比這兩場）。");
  assert.equal(progressText(rows(90, 92, 84, 86), 6), "最近 2 場平均比最早 2 場少 6 桿。");
  // 單場失常不翻轉結論
  assert.equal(progressText(rows(100, 98, 96, 90, 89, 103), 6), "最近 3 場平均比最早 3 場少 4 桿。");
});

test("distance unit follows the saved choice, otherwise the phone language", () => {
  assert.equal(defaultUnit("de-DE"), "m");
  assert.equal(defaultUnit("en-AU"), "m");
  assert.equal(defaultUnit("en-US"), "yd");
  assert.equal(defaultUnit("zh-TW"), "yd");
  assert.equal(getUnit({ getItem: () => "yd" }, "de-DE"), "yd");
  assert.equal(formatDistance(150, "m"), "137 公尺");
  assert.equal(formatDistance(150, "yd"), "150 碼");
});

test("distance text never reads the browser; screens pass the unit in", () => {
  const before = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  let reads = 0;
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: { getItem: () => ((reads += 1), "m") },
  });
  try {
    // 伺服器與瀏覽器首次繪製必須得到同樣文字
    assert.equal(formatDistance(150, "yd"), "150 碼");
    assert.equal(formatDistance(150), "150 碼");
    assert.equal(reads, 0);
  } finally {
    if (before) Object.defineProperty(globalThis, "localStorage", before);
    else delete globalThis.localStorage;
  }
  for (const name of ["MapWorkspace", "MapCanvas", "ClubAdvice", "StatsWorkspace"]) {
    const source = readFileSync(new URL(`../components/${name}.tsx`, import.meta.url), "utf8");
    for (const [call] of source.matchAll(/formatDistance\((?:[^()]|\([^()]*\))*\)/g)) {
      assert.match(call, /,\s*(unit|distanceUnitRef\.current)\)$/, `${name}: ${call}`);
    }
    if (name.startsWith("Map")) {
      const visible = source.replace(/\/\/.*$|\/\*[\s\S]*?\*\//gm, "");
      assert.doesNotMatch(visible, /碼數/, name);
    }
  }
});

test("anonymous account is only created for a phone that never used the password", async () => {
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return Response.json({ account: "anonymous" });
  };

  assert.equal(await ensureSession({ storage, hasUploaded: true, fetchImpl }), null);
  rememberAccount(storage, "owner");
  assert.equal(await ensureSession({ storage, hasUploaded: false, fetchImpl }), null);
  assert.equal(calls, 0);

  store.clear();
  assert.equal(await ensureSession({ storage, hasUploaded: false, fetchImpl }), "anon");
  assert.equal(await ensureSession({ storage, hasUploaded: true, fetchImpl }), "anon");
  assert.equal(calls, 2);

  store.clear();
  const disabled = async () => new Response("{}", { status: 404 });
  assert.equal(await ensureSession({ storage, hasUploaded: false, fetchImpl: disabled }), null);
});
