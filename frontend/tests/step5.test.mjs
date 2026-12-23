import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  fetchCourseMapDetail,
  fetchCourseMapsList,
  fetchRoundScorecard,
  fetchRoundsList,
  postEventHoleOverride,
  postRoundHoleStrokes,
  postSuggestionResolve,
} from "../lib/scorecard-client.mjs";
import {
  buildHoleMapLegendItems,
  computeHoleOutlineProjection,
  computeHoleSvgProjection,
  computeNextStrokeAdjustmentPayload,
  describeProvisionalReason,
  describeSuggestionPrompt,
  formatScoreCell,
  formatToPar,
  getUnaccountedEvents,
  hasRepeatedHolesWarning,
  OSM_ATTRIBUTION,
  PHOTO2_ATTRIBUTION,
} from "../lib/scorecard-logic.mjs";
import {
  createDemoScorecardStore,
  DEMO_SCORECARD_BADGE,
} from "../lib/scorecard-demo-data.mjs";
import { shouldHandleOfflineCache } from "../lib/sw-cache.mjs";

test("Step 5: Service Worker never caches any scorecard API endpoints", async () => {
  const origin = "https://golf.fatelie.com";
  const scorecardApiCases = [
    ["https://golf.fatelie.com/api/v1/rounds", "GET"],
    ["https://golf.fatelie.com/api/v1/rounds/e1001", "GET"],
    ["https://golf.fatelie.com/api/v1/events/1001/hole-override", "POST"],
    ["https://golf.fatelie.com/api/v1/rounds/e1001/holes/1/strokes", "POST"],
    ["https://golf.fatelie.com/api/v1/suggestions/resolve", "POST"],
    ["https://golf.fatelie.com/api/v1/courses/maps", "GET"],
    ["https://golf.fatelie.com/api/v1/courses/huihuang-18/map", "GET"],
  ];
  for (const [url, method] of scorecardApiCases) {
    assert.equal(
      shouldHandleOfflineCache(url, method, origin),
      false,
      `SW must never cache ${method} ${url}`,
    );
  }
  const swSource = await readFile(new URL("../public/sw.js", import.meta.url), "utf8");
  assert.match(swSource, /url\.pathname\.startsWith\("\/api\/"\)/);
});

test("Step 5: scorecard-client cleanly separates offline, auth expired (401), forbidden (403), conflict (409), and server error (5xx)", async () => {
  const makeResp = (status, body) => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  });

  // 401 登入過期
  const r401 = await fetchRoundsList({
    fetchImpl: async () => makeResp(401, { detail: "unauthenticated" }),
  });
  assert.equal(r401.kind, "unauthenticated");
  assert.match(r401.message, /登入/);

  // 403 來源錯誤
  const r403 = await postEventHoleOverride({
    eventId: 1,
    payload: { action: "set", hole_number: 2 },
    fetchImpl: async () => makeResp(403, { detail: "invalid origin" }),
  });
  assert.equal(r403.kind, "forbidden");
  assert.match(r403.message, /來源/);

  // 409 桿數不可小於 1
  const r409 = await postRoundHoleStrokes({
    roundId: "e1",
    holeNumber: 1,
    payload: { action: "set", manual_delta: -5 },
    fetchImpl: async () => makeResp(409, { detail: "resulting hole strokes must be at least 1" }),
  });
  assert.equal(r409.kind, "conflict");
  assert.match(r409.message, /至少須為 1 桿/);

  // 503 伺服器錯誤（不可誤判為成功）
  const r503 = await postSuggestionResolve({
    payload: {
      suggestion_type: "club_switch",
      target_event_id: 1,
      paired_event_id: 2,
      action: "accept",
    },
    fetchImpl: async () => makeResp(503, { detail: "database unavailable" }),
  });
  assert.equal(r503.kind, "server");
  assert.match(r503.message, /尚未儲存/);

  // 網路斷線／fetch 拋錯
  const rNet = await fetchRoundScorecard({
    roundId: "e1",
    fetchImpl: async () => {
      throw new TypeError("Failed to fetch");
    },
  });
  assert.equal(rNet.kind, "network");
  assert.match(rNet.message, /無法連線/);
});

test("Step 5: demo data uses only fictional Null Island coords, zero API calls, and covers all required scenarios", () => {
  assert.equal(DEMO_SCORECARD_BADGE, "示範資料");
  assert.equal(OSM_ATTRIBUTION, "© OpenStreetMap 貢獻者");

  const store = createDemoScorecardStore();
  const list = store.getRoundsList();
  assert.equal(list.rounds.length, 2);

  // Round 1: 虛構 18 洞球場，含待確認建議（換桿＋暫定球）、已處理建議、不確定點、洞外點、雙罰桿、未綁定、漏刷洞
  const sc1 = store.getScorecard("e1001");
  assert.ok(sc1);
  for (const ev of sc1.events) {
    if (ev.current_lat !== null && ev.current_lon !== null) {
      assert.ok(
        Math.abs(ev.current_lat) < 0.02 && Math.abs(ev.current_lon) < 0.02,
        "demo coords must remain at fictional Null Island (0, 0)",
      );
    }
  }
  assert.ok(sc1.pending_suggestions.some((s) => s.suggestion_type === "club_switch"));
  assert.ok(sc1.pending_suggestions.some((s) => s.suggestion_type === "provisional_merge"));
  assert.ok(sc1.resolved_suggestions.length >= 1);
  assert.ok(sc1.unbound_tags.length >= 1);

  const unaccounted = getUnaccountedEvents(sc1);
  assert.ok(unaccounted.uncertain.length >= 1, "must include uncertain event");
  assert.ok(unaccounted.offCourse.length >= 1, "must include off-course event");
  assert.ok(unaccounted.unbound.length >= 1, "must include unbound tag event");

  const h4 = sc1.holes.find((h) => h.hole_number === 4);
  assert.equal(h4.penalty_strokes, 2, "hole 4 must have double penalty");

  const h6 = sc1.holes.find((h) => h.hole_number === 6);
  assert.equal(h6.has_record, false, "hole 6 must be missed hole");
  assert.equal(h6.strokes, null);
  assert.equal(formatScoreCell(h6.strokes), "—");

  // 接受建議後再還原顯示：桿數回來、不再重新提示、仍可在已處理建議還原
  const clubSwitch = sc1.pending_suggestions.find((s) => s.suggestion_type === "club_switch");
  const hole2Before = sc1.holes.find((h) => h.hole_number === 2).strokes;
  const afterAccept = store.applySuggestionResolve("e1001", {
    suggestion_type: clubSwitch.suggestion_type,
    target_event_id: clubSwitch.target_event_id,
    paired_event_id: clubSwitch.paired_event_id,
    action: "accept",
  });
  assert.equal(afterAccept.ok, true);
  assert.equal(
    afterAccept.scorecard.holes.find((h) => h.hole_number === 2).strokes,
    hole2Before - 1,
  );

  const afterShow = store.applyEventVisibility("e1001", clubSwitch.target_event_id, "show");
  assert.equal(afterShow.ok, true);
  assert.equal(afterShow.scorecard.holes.find((h) => h.hole_number === 2).strokes, hole2Before);
  assert.equal(
    afterShow.scorecard.pending_suggestions.some(
      (s) => s.target_event_id === clubSwitch.target_event_id,
    ),
    false,
  );
  const resolvedEntry = afterShow.scorecard.resolved_suggestions.find(
    (s) => s.target_event_id === clubSwitch.target_event_id,
  );
  assert.ok(resolvedEntry && resolvedEntry.status === "rejected");

  // Round 2: 虛構 9 洞連打兩圈 → 明確標示「這是兩圈加總」
  const sc2 = store.getScorecard("e2001");
  assert.ok(sc2);
  assert.equal(sc2.course.hole_count, 9);
  assert.equal(sc2.is_provisional, true);
  assert.equal(hasRepeatedHolesWarning(sc2), true);
  const repReason = sc2.provisional_reasons.find((r) => r.code === "repeated_holes");
  assert.ok(repReason);
  assert.match(describeProvisionalReason(repReason, 9), /這是兩圈加總/);
});

test("Step 5: scorecard-logic formatting, stroke target delta guard, plain-language prompts, and SVG projection", () => {
  assert.equal(formatScoreCell(null), "—");
  assert.equal(formatScoreCell(4), "4");
  assert.equal(formatToPar(null), "—");
  assert.equal(formatToPar(0), "E");
  assert.equal(formatToPar(2), "+2");
  assert.equal(formatToPar(-1), "-1");

  // 加減桿目標計算：歸零轉 reset、不可減到 < 1 桿
  const h = { hole_number: 1, club_strokes: 2, penalty_strokes: 0, manual_delta: 1 };
  assert.deepEqual(computeNextStrokeAdjustmentPayload(h, -1), {
    ok: true,
    payload: { action: "reset" },
    nextDelta: 0,
  });
  const hMin = { hole_number: 1, club_strokes: 1, penalty_strokes: 0, manual_delta: 0 };
  assert.equal(computeNextStrokeAdjustmentPayload(hMin, -1).ok, false);

  const store = createDemoScorecardStore();
  const sc1 = store.getScorecard("e1001");
  const byId = new Map(sc1.events.map((e) => [e.id, e]));
  const clubSwitch = sc1.pending_suggestions.find((s) => s.suggestion_type === "club_switch");
  const prompt = describeSuggestionPrompt(clubSwitch, byId);
  assert.match(prompt.title, /可能是換桿/);

  const h1 = sc1.holes.find((x) => x.hole_number === 1);
  const h1Evs = sc1.events.filter((e) => !e.is_hidden && e.effective_hole === 1);
  const proj = computeHoleSvgProjection(h1, h1Evs, 320, 220, 24);
  assert.ok(proj);
  assert.equal(proj.routePoints.length, h1.route.length);
  assert.equal(proj.greenPoints.length, h1.greens.length);
  assert.equal(proj.shotPoints.length, h1Evs.length);

  // 第 4 洞有重疊的雙罰桿（#2, #3）＋ 7 鐵（#4）與近距離兩推（#5, #6）：錯開後任兩桿皆不重疊
  const h4 = sc1.holes.find((x) => x.hole_number === 4);
  const h4Evs = sc1.events.filter((e) => !e.is_hidden && e.effective_hole === 4);
  const proj4 = computeHoleSvgProjection(h4, h4Evs, 320, 220, 28);
  assert.ok(proj4);
  assert.equal(proj4.shotPoints.length, 6);
  assert.ok(proj4.clusters.length >= 2, "hole 4 must detect both fairway and green overlap clusters");
  for (let i = 0; i < proj4.shotPoints.length; i += 1) {
    for (let j = i + 1; j < proj4.shotPoints.length; j += 1) {
      const d = Math.hypot(
        proj4.shotPoints[i].x - proj4.shotPoints[j].x,
        proj4.shotPoints[i].y - proj4.shotPoints[j].y,
      );
      assert.ok(
        d >= 20,
        `shots #${proj4.shotPoints[i].order} and #${proj4.shotPoints[j].order} overlap (dist=${d.toFixed(1)}px)`,
      );
    }
  }

  // 中間第 2 桿沒有定位時：圖上標記與錯開群組必須沿用清單編號並跳過 #2（1, 3, 4, 5, 6）
  const h4WithNoLoc2 = h4Evs.map((ev, idx) =>
    idx === 1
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
  );
  const proj4NoLoc = computeHoleSvgProjection(h4, h4WithNoLoc2, 320, 220, 28);
  assert.ok(proj4NoLoc);
  assert.deepEqual(
    proj4NoLoc.shotPoints.map((pt) => pt.order),
    [1, 3, 4, 5, 6],
  );
  assert.deepEqual(
    proj4NoLoc.clusters.map((c) => c.orders),
    [
      [3, 4],
      [5, 6],
    ],
  );
});

test("Hole Map: client errors, tee-bottom/green-top equal-aspect projection, out-of-frame shots, legend, and demo outlines", async () => {
  assert.equal(PHOTO2_ATTRIBUTION, "內政部國土測繪中心 PHOTO2");

  const makeResp = (status, body) => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  });

  // 1. 球場圖 API 客戶端分類 401 / 503 / 網路錯誤
  const m401 = await fetchCourseMapsList({
    fetchImpl: async () => makeResp(401, { detail: "unauthenticated" }),
  });
  assert.equal(m401.kind, "unauthenticated");

  const d503 = await fetchCourseMapDetail({
    courseId: "demo-fictional-18",
    fetchImpl: async () => makeResp(503, { detail: "database unavailable" }),
  });
  assert.equal(d503.kind, "server");

  const dNet = await fetchCourseMapDetail({
    courseId: "demo-fictional-18",
    fetchImpl: async () => {
      throw new TypeError("Failed to fetch");
    },
  });
  assert.equal(dNet.kind, "network");

  // 2. 示範模式虛構 18 洞球場圖：只列出有圖的 18 洞球場、含長/短/轉彎洞、保留無圖洞、全部在 Null Island
  const store = createDemoScorecardStore();
  const mapsList = store.getCourseMapsList();
  assert.deepEqual(
    mapsList.courses.map((c) => c.course_id),
    ["demo-fictional-18"],
  );
  const demoMap = store.getCourseMap("demo-fictional-18");
  assert.ok(demoMap && demoMap.has_outlines);
  assert.equal(store.getCourseMap("demo-fictional-9")?.has_outlines, false);

  const outlineHoles = new Set(demoMap.outlines.map((o) => o.hole));
  assert.ok(outlineHoles.has(2), "Par 5 long hole 2 must have outlines");
  assert.ok(outlineHoles.has(3), "Par 3 short hole 3 must have outlines");
  assert.ok(outlineHoles.has(4), "Par 4 dogleg hole 4 must have outlines");
  assert.ok(!outlineHoles.has(6) && !outlineHoles.has(18), "must keep holes without outlines for fallback verification");
  for (const shape of demoMap.outlines) {
    for (const [lat, lon] of shape.points) {
      assert.ok(Math.abs(lat) < 0.02 && Math.abs(lon) < 0.02, "demo outline must stay at Null Island");
    }
  }

  // 3. 球道圖投影：發球台在下、果嶺在上、1:1 等比例、落點超出圖框仍看得到、維持無定位跳號
  const sc1 = store.getScorecard("e1001");
  const h4 = sc1.holes.find((h) => h.hole_number === 4);
  const h4Evs = sc1.events.filter((e) => !e.is_hidden && e.effective_hole === 4);
  const h4Outlines = demoMap.outlines.filter((o) => o.hole === 4);

  // 加入一顆明顯超出球道圖外框的落點（偏移 ~80 公尺），以及把第 2 筆改無定位測跳號
  const modifiedH4Evs = h4Evs.map((ev, idx) => {
    if (idx === 1) {
      return { ...ev, has_location: false, original_lat: null, original_lon: null, current_lat: null, current_lon: null };
    }
    if (idx === 0) {
      return { ...ev, current_lat: ev.current_lat - 0.0008, current_lon: ev.current_lon - 0.0008 };
    }
    return ev;
  });

  const proj = computeHoleOutlineProjection(h4, h4Outlines, modifiedH4Evs);
  assert.ok(proj);
  // 發球台（route[0]）在下（y 較大），果嶺（route[last] / greenPoints[0]）在上（y 較小）
  assert.ok(
    proj.routePoints[0].y > proj.greenPoints[0].y,
    `tee must be below green (teeY=${proj.routePoints[0].y}, greenY=${proj.greenPoints[0].y})`,
  );
  // 落點在圖框外仍須落在可視畫布內
  for (const pt of proj.shotPoints) {
    assert.ok(pt.x >= 0 && pt.x <= proj.width && pt.y >= 0 && pt.y <= proj.height, `shot #${pt.order} clipped`);
  }
  // 維持 PR #21 無定位跳號規則（跳過 #2）
  assert.deepEqual(
    proj.shotPoints.map((pt) => pt.order),
    [1, 3, 4, 5, 6],
  );

  // 4. 白話圖例：grass 一律顯示「樹林間草地」不可寫成球道；green2 註明「推測的第二果嶺」；certain=false/unsure 標「不確定」
  const h1Outlines = demoMap.outlines.filter((o) => o.hole === 1);
  const legend1 = buildHoleMapLegendItems(h1Outlines);
  const grassItem = legend1.find((i) => i.key === "grass");
  assert.equal(grassItem?.label, "樹林間草地");
  assert.ok(!legend1.some((i) => i.key === "grass" && i.label === "球道"));
  const green2Item = legend1.find((i) => i.key === "green2");
  assert.equal(green2Item?.label, "推測的第二果嶺");
  const unsureItem = legend1.find((i) => i.key === "unsure");
  assert.ok(unsureItem && unsureItem.dashed && unsureItem.label.includes("不確定"));
});
