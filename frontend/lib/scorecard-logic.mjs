/**
 * 第 5 步「成績」純邏輯、白話文案、未計入紀錄分類、加減桿目標計算與單洞示意圖投影。
 */

export const OSM_ATTRIBUTION = "© OpenStreetMap 貢獻者";
export const PHOTO2_ATTRIBUTION = "內政部國土測繪中心 PHOTO2";

export const OUTLINE_DRAW_ORDER = [
  "grass",
  "fairway",
  "water",
  "patharea",
  "path",
  "trees",
  "tee",
  "bunker",
  "green2",
  "green",
  "unsure",
];

export const OUTLINE_LINE_KINDS = new Set(["path", "unsure"]);

// 球車道資料保留，但逐洞圖不畫：對看球路沒有幫助
const HIDDEN_OUTLINE_KINDS = new Set(["path", "patharea"]);
const drawableOutlines = (outlines) => outlines.filter((shape) => !HIDDEN_OUTLINE_KINDS.has(shape?.kind));

export const OUTLINE_LEGEND_META = {
  grass: { label: "樹林間草地", fill: "#569848", stroke: "#74b359", isLine: false },
  fairway: { label: "球道", fill: "#7fc457", stroke: "#98d46d", isLine: false },
  green: { label: "主果嶺", fill: "#bdec8c", stroke: "#eafbd6", isLine: false },
  green2: { label: "推測的第二果嶺", fill: "#9fd276", stroke: "#e2f5c9", isLine: false },
  bunker: { label: "沙坑", fill: "#f1dca2", stroke: "#cfaf6c", isLine: false },
  water: { label: "水池", fill: "#3f9fd4", stroke: "#c6e9f8", isLine: false },
  tee: { label: "發球台", fill: "#a9dc78", stroke: "#eafbd6", isLine: false },
  trees: { label: "樹林", fill: "#17432c", stroke: "#3c7a4f", isLine: false },
  path: { label: "車道", fill: "#d8cfb8", stroke: "#bdb39a", isLine: true },
  patharea: { label: "車道", fill: "#d8cfb8", stroke: "#bdb39a", isLine: false },
  unsure: { label: "不確定（虛線）", fill: "none", stroke: "#ff5a4d", isLine: true, dashed: true },
};

const METERS_PER_DEG_LAT = 111_320.0;

export function formatScoreCell(value) {
  if (value === null || value === undefined) {
    return "—";
  }
  return String(value);
}

export function formatToPar(toPar) {
  if (toPar === null || toPar === undefined) {
    return "—";
  }
  if (toPar === 0) {
    return "E";
  }
  return toPar > 0 ? `+${toPar}` : String(toPar);
}

export function formatDateRange(startedAt, endedAt, localDate, spansMultipleDays) {
  const fmtTime = (iso) => {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) {
      return iso;
    }
    return new Intl.DateTimeFormat("zh-TW", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(d);
  };
  const startStr = fmtTime(startedAt);
  const endStr = fmtTime(endedAt);
  return spansMultipleDays
    ? `${localDate} ${startStr} – 隔日 ${endStr}`
    : `${localDate} ${startStr} – ${endStr}`;
}

export function getShotDisplayName(event) {
  if (!event) {
    return "未知感應";
  }
  if (event.tag_kind === "penalty") {
    return event.tag_name || "罰桿貼紙";
  }
  if (event.tag_name) {
    return event.tag_name;
  }
  return `未綁定 (${event.tag_uid})`;
}

/**
 * 產生白話「待確認建議」主標題、說明與按鈕文字。
 */
export function describeSuggestionPrompt(suggestion, eventsById) {
  const target = eventsById.get(suggestion.target_event_id) ?? null;
  const paired = eventsById.get(suggestion.paired_event_id) ?? null;
  const holePrefix = suggestion.hole_number ? `第 ${suggestion.hole_number} 洞` : "同位置";

  if (suggestion.suggestion_type === "club_switch") {
    const prevName = getShotDisplayName(target);
    const currName = getShotDisplayName(paired);
    return {
      title: "這兩筆可能是換桿，要隱藏前一筆嗎？",
      detail: `${holePrefix}：先刷了「${prevName}」，${suggestion.time_diff_seconds} 秒後在 ${suggestion.distance_m.toFixed(1)} 公尺內改刷「${currName}」。`,
      acceptLabel: `隱藏前一筆（${prevName}）`,
      rejectLabel: "兩筆都保留",
    };
  }

  const clubName = getShotDisplayName(target ?? paired);
  return {
    title: "這兩筆像是打了暫定球後找到第一顆球，要隱藏暫定球嗎？",
    detail: `${holePrefix}開球處：同一支「${clubName}」相隔 ${suggestion.time_diff_seconds} 秒、距離 ${suggestion.distance_m.toFixed(1)} 公尺連刷兩次，中間沒有罰桿。`,
    acceptLabel: "隱藏暫定球（少算 1 桿）",
    rejectLabel: "兩桿都保留",
  };
}

/**
 * 將暫定原因轉為白話說明，9 洞連打兩圈特別明確標出「這是兩圈加總」。
 */
export function describeProvisionalReason(reason, courseHoleCount = null) {
  switch (reason.code) {
    case "unknown_course":
      return "找不到這座球場的資料，目前尚未自動分洞，您可以手動指定每一桿的洞號。";
    case "repeated_holes": {
      const holeList =
        reason.holes && reason.holes.length > 0 ? `（第 ${reason.holes.join("、")} 洞）` : "";
      if (courseHoleCount === 9) {
        return `這是兩圈加總：這座 9 洞球場同一場打了多圈${holeList}，目前桿數為兩圈累加，不會自動拆成兩場。`;
      }
      return `這是兩圈加總：同一場中有 ${reason.count} 洞重複擊球${holeList}，目前桿數為多圈累加。`;
    }
    case "pending_suggestions":
      return `還有 ${reason.count} 筆換桿或暫定球建議尚未確認，請先在最上方逐筆決定。`;
    case "uncertain_events":
      return `有 ${reason.count} 筆感應無法確定是哪一洞，請點「未計入」檢視並指定洞號。`;
    case "unbound_tags":
      return `有 ${reason.count} 個貼紙尚未綁定球桿或罰桿，這 ${reason.event_ids.length} 筆目前不計桿，請至「我的球桿」綁定。`;
    case "invalid_hole_strokes":
      return `第 ${reason.holes.join("、")} 洞手動減桿後不足 1 桿，暫時不計入成績，請還原或重新調整桿數。`;
    case "missing_holes":
      return `有 ${reason.count} 洞沒有擊球紀錄（第 ${reason.holes.join("、")} 洞），畫面上以「—」表示。`;
    default:
      return reason.label;
  }
}

export function hasRepeatedHolesWarning(scorecard) {
  if (!scorecard || !Array.isArray(scorecard.provisional_reasons)) {
    return false;
  }
  return scorecard.provisional_reasons.some((r) => r.code === "repeated_holes");
}

/**
 * 整理「未計入」感應紀錄：
 * 包含所有未隱藏、但未納入任何球洞桿數的點位（不確定洞號、洞外不計 0、或未綁定貼紙）。
 */
export function getUnaccountedEvents(scorecard) {
  if (!scorecard || !Array.isArray(scorecard.events)) {
    return {
      all: [],
      uncertain: [],
      offCourse: [],
      unbound: [],
    };
  }
  const uncertain = [];
  const offCourse = [];
  const unbound = [];
  const all = [];

  for (const ev of scorecard.events) {
    if (ev.is_hidden) {
      continue;
    }
    const isUncertain = ev.effective_hole === null;
    const isOffCourse = ev.effective_hole === 0;
    const isUnbound = ev.tag_kind === null;
    if (isUncertain) uncertain.push(ev);
    if (isOffCourse) offCourse.push(ev);
    if (isUnbound) unbound.push(ev);
    if (isUncertain || isOffCourse || isUnbound) {
      all.push(ev);
    }
  }
  return { all, uncertain, offCourse, unbound };
}

/**
 * 計算按下 +1 或 -1 後要送往後端的目標 manual_delta（冪等目標值語意）。
 * 若結果為 0 → 回傳 reset；若總桿數會小於 1 或超出 [-10, 20] → 回傳 error。
 */
export function computeNextStrokeAdjustmentPayload(hole, deltaStep) {
  const rawStrokes = Number(hole.club_strokes ?? 0) + Number(hole.penalty_strokes ?? 0);
  const currentDelta = Number(hole.manual_delta ?? 0);
  const nextDelta = currentDelta + deltaStep;

  if (nextDelta < -10 || nextDelta > 20) {
    return { ok: false, reason: "單洞手動調整範圍為 -10 到 +20 桿。" };
  }
  if (nextDelta === 0) {
    return { ok: true, payload: { action: "reset" }, nextDelta: 0 };
  }
  if (rawStrokes + nextDelta < 1) {
    return { ok: false, reason: "單洞調整後至少須為 1 桿，不可減到 0 桿以下。" };
  }
  return {
    ok: true,
    payload: { action: "set", manual_delta: nextDelta },
    nextDelta,
  };
}

/**
 * 將單洞路線、果嶺與該洞有座標之擊球點投影到標準 SVG 畫布（width x height）。
 * - 離線或虛構球場（0°, 0°）下也能清晰繪出球道線、發球台、左右果嶺與每一桿。
 * - 重疊或距離過近的桿次標記（< 22 px）自動以微幅錯開排列，並保留原始座標 (rawX, rawY)
 *   供繪製指引線與軌跡折線，確保每一桿都能辨識與獨立點選。
 */
export function computeHoleSvgProjection(hole, holeEvents, width = 320, height = 220, pad = 28) {
  const allLatLon = [];
  if (Array.isArray(hole?.route)) {
    for (const pt of hole.route) {
      allLatLon.push([Number(pt[0]), Number(pt[1])]);
    }
  }
  if (Array.isArray(hole?.greens)) {
    for (const g of hole.greens) {
      allLatLon.push([Number(g.lat), Number(g.lon)]);
    }
  }
  for (const ev of holeEvents ?? []) {
    if (ev.has_location && typeof ev.current_lat === "number" && typeof ev.current_lon === "number") {
      allLatLon.push([ev.current_lat, ev.current_lon]);
    }
  }

  if (allLatLon.length === 0) {
    return null;
  }

  const meanLatRad =
    (allLatLon.reduce((acc, p) => acc + p[0], 0) / allLatLon.length) * (Math.PI / 180);
  const cosLat = Math.max(0.1, Math.cos(meanLatRad));

  const toXY = (lat, lon) => [lon * cosLat, lat];
  const rawXY = allLatLon.map(([lat, lon]) => toXY(lat, lon));

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [x, y] of rawXY) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }

  const spanX = Math.max(maxX - minX, 1e-5);
  const spanY = Math.max(maxY - minY, 1e-5);
  const innerW = width - pad * 2;
  const innerH = height - pad * 2;
  const scale = Math.min(innerW / spanX, innerH / spanY);
  const offsetX = pad + (innerW - spanX * scale) / 2;
  const offsetY = pad + (innerH - spanY * scale) / 2;

  const project = (lat, lon) => {
    const [x, y] = toXY(lat, lon);
    return {
      x: Math.round((offsetX + (x - minX) * scale) * 10) / 10,
      y: Math.round((offsetY + (maxY - y) * scale) * 10) / 10,
    };
  };

  const routePoints = Array.isArray(hole?.route)
    ? hole.route.map(([lat, lon]) => project(Number(lat), Number(lon)))
    : [];
  const greenPoints = Array.isArray(hole?.greens)
    ? hole.greens.map((g) => ({
        label: g.label,
        ...project(Number(g.lat), Number(g.lon)),
      }))
    : [];

  // 沿用下方清單的 1-based 桿次編號，沒有定位的桿次在圖上跳號而不重編
  const baseShots = [];
  (holeEvents ?? []).forEach((ev, listIndex) => {
    if (
      ev.has_location &&
      typeof ev.current_lat === "number" &&
      typeof ev.current_lon === "number"
    ) {
      const p = project(ev.current_lat, ev.current_lon);
      baseShots.push({
        event: ev,
        order: listIndex + 1,
        rawX: p.x,
        rawY: p.y,
        x: p.x,
        y: p.y,
        isOffset: false,
        clusterIndex: -1,
      });
    }
  });

  const clusters = clusterAndOffsetShotPoints(baseShots, width, height);

  return {
    width,
    height,
    routePoints,
    greenPoints,
    shotPoints: baseShots,
    clusters,
  };
}

/**
 * 共用的近距離桿次自動錯開演算法（維持 PR #21 核准的編號與無定位跳號規則）。
 */
function clusterAndOffsetShotPoints(baseShots, width, height) {
  const OVERLAP_THRESHOLD_PX = 24;
  const MARGIN_PX = 16;
  const visited = new Array(baseShots.length).fill(false);
  const clusters = [];

  for (let i = 0; i < baseShots.length; i += 1) {
    if (visited[i]) continue;
    const queue = [i];
    visited[i] = true;
    const members = [];
    while (queue.length > 0) {
      const cur = queue.shift();
      members.push(cur);
      for (let j = 0; j < baseShots.length; j += 1) {
        if (visited[j]) continue;
        const dx = baseShots[cur].rawX - baseShots[j].rawX;
        const dy = baseShots[cur].rawY - baseShots[j].rawY;
        if (Math.hypot(dx, dy) < OVERLAP_THRESHOLD_PX) {
          visited[j] = true;
          queue.push(j);
        }
      }
    }

    if (members.length <= 1) {
      continue;
    }

    members.sort((a, b) => a - b);
    const clusterIdx = clusters.length;
    const cx = members.reduce((acc, idx) => acc + baseShots[idx].rawX, 0) / members.length;
    const cy = members.reduce((acc, idx) => acc + baseShots[idx].rawY, 0) / members.length;
    const k = members.length;
    const radius = Math.max(18, (k * 27) / (2 * Math.PI));

    // 選擇讓圓心有足夠空間的中心點（避免貼邊擠壓）
    const safeCx = Math.min(width - MARGIN_PX - radius, Math.max(MARGIN_PX + radius, cx));
    const safeCy = Math.min(height - MARGIN_PX - radius, Math.max(MARGIN_PX + radius, cy));
    const startAngle = k === 2 ? -Math.PI : -Math.PI / 2;

    members.forEach((memberIdx, pos) => {
      const angle = startAngle + (2 * Math.PI * pos) / k;
      const nx = safeCx + Math.cos(angle) * radius;
      const ny = safeCy + Math.sin(angle) * radius;
      baseShots[memberIdx].x =
        Math.round(Math.min(width - MARGIN_PX, Math.max(MARGIN_PX, nx)) * 10) / 10;
      baseShots[memberIdx].y =
        Math.round(Math.min(height - MARGIN_PX, Math.max(MARGIN_PX, ny)) * 10) / 10;
      baseShots[memberIdx].isOffset = true;
      baseShots[memberIdx].clusterIndex = clusterIdx;
    });

    clusters.push({
      anchorX: Math.round(cx * 10) / 10,
      anchorY: Math.round(cy * 10) / 10,
      orders: members.map((m) => baseShots[m].order),
    });
  }

  return clusters;
}

/**
 * 依據單洞外框產生白話圖例清單：
 * - grass 一律顯示「樹林間草地」，不可寫成球道
 * - green2 註明「推測的第二果嶺」
 * - 任一圖形 certain === false 或 kind === "unsure" 時顯示「不確定（虛線）」
 */
export function buildHoleMapLegendItems(holeOutlines) {
  if (!Array.isArray(holeOutlines) || holeOutlines.length === 0) {
    return [];
  }
  const present = new Set();
  let hasUncertain = false;
  for (const shape of drawableOutlines(holeOutlines)) {
    if (!shape || typeof shape.kind !== "string") continue;
    if (shape.kind === "unsure" || shape.certain === false) {
      hasUncertain = true;
    }
    if (shape.kind !== "unsure") {
      present.add(shape.kind);
    }
  }

  const displayOrder = [
    "grass",
    "fairway",
    "green",
    "green2",
    "bunker",
    "water",
    "tee",
    "trees",
  ];
  const items = [];
  for (const kind of displayOrder) {
    if (!present.has(kind)) continue;
    const meta = OUTLINE_LEGEND_META[kind];
    if (meta) {
      items.push({
        key: kind,
        label: meta.label,
        fill: meta.fill,
        stroke: meta.stroke,
        dashed: false,
      });
    }
  }
  if (hasUncertain) {
    items.push({
      key: "unsure",
      label: "不確定（虛線）",
      fill: "none",
      stroke: "#ff5a4d",
      dashed: true,
    });
  }
  return items;
}

/**
 * 將單洞球道外框（outlines）、路線、果嶺與該洞有定位之擊球點，依「發球台在下、果嶺在上」
 * 建立 1:1 等比例平面投影至 SVG 畫布。
 * - 落點在圖框外時自動擴張邊界，確保每桿落點皆看得到。
 * - 沿用清單 1-based 桿次編號、無定位跳號與近距離自動錯開規則。
 */
export function computeHoleOutlineProjection(
  hole,
  holeOutlines,
  holeEvents = [],
  { width = 320, minHeight = 280, maxHeight = 460, pad = 26 } = {},
) {
  if (!Array.isArray(holeOutlines)) {
    return null;
  }
  // 先拿掉不畫的種類，取景範圍才不會被遠處的車道撐大
  const outlines = drawableOutlines(holeOutlines);
  if (outlines.length === 0) {
    return null;
  }

  const route = Array.isArray(hole?.route) ? hole.route : [];
  const greens = Array.isArray(hole?.greens) ? hole.greens : [];

  // 決定座標原點（發球台）與朝向（果嶺）
  let originLat = null;
  let originLon = null;
  let targetLat = null;
  let targetLon = null;

  if (route.length >= 2) {
    originLat = Number(route[0][0]);
    originLon = Number(route[0][1]);
    targetLat = Number(route[route.length - 1][0]);
    targetLon = Number(route[route.length - 1][1]);
  } else {
    const teeShape = outlines.find((o) => o.kind === "tee" && o.points?.length);
    const greenShape = outlines.find((o) => o.kind === "green" && o.points?.length);
    const firstPt = outlines[0]?.points?.[0];
    if (!firstPt) return null;
    const avgOf = (pts) => [
      pts.reduce((s, p) => s + Number(p[0]), 0) / pts.length,
      pts.reduce((s, p) => s + Number(p[1]), 0) / pts.length,
    ];
    [originLat, originLon] = teeShape ? avgOf(teeShape.points) : [Number(firstPt[0]), Number(firstPt[1])];
    if (greens.length > 0) {
      targetLat = Number(greens[0].lat);
      targetLon = Number(greens[0].lon);
    } else if (greenShape) {
      [targetLat, targetLon] = avgOf(greenShape.points);
    } else {
      targetLat = originLat + 0.001;
      targetLon = originLon;
    }
  }

  const cosLat = Math.max(0.1, Math.cos((originLat * Math.PI) / 180));
  const toLocalMeters = (lat, lon) => [
    (Number(lon) - originLon) * cosLat * METERS_PER_DEG_LAT,
    (Number(lat) - originLat) * METERS_PER_DEG_LAT,
  ];

  const [tx, ty] = toLocalMeters(targetLat, targetLon);
  const axisLen = Math.hypot(tx, ty);
  // +v 指向果嶺（圖上方），+u 指向右側（順時針 90 度）
  const vx = axisLen > 1e-6 ? tx / axisLen : 0;
  const vy = axisLen > 1e-6 ? ty / axisLen : 1;
  const ux = vy;
  const uy = -vx;

  const toUV = (lat, lon) => {
    const [mx, my] = toLocalMeters(lat, lon);
    return [mx * ux + my * uy, mx * vx + my * vy];
  };

  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  const extendBounds = (u, v) => {
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  };

  const transformedShapes = [];
  for (const shape of outlines) {
    if (!shape || !Array.isArray(shape.points) || shape.points.length < 2) continue;
    const uvPoints = shape.points.map(([lat, lon]) => {
      const [u, v] = toUV(lat, lon);
      extendBounds(u, v);
      return [u, v];
    });
    transformedShapes.push({
      kind: shape.kind,
      certain: Boolean(shape.certain),
      isLine: OUTLINE_LINE_KINDS.has(shape.kind),
      widthM: typeof shape.width === "number" && shape.width > 0 ? shape.width : 2.5,
      uvPoints,
    });
  }

  if (transformedShapes.length === 0) {
    return null;
  }

  const routeUV = route.map(([lat, lon]) => {
    const [u, v] = toUV(lat, lon);
    extendBounds(u, v);
    return [u, v];
  });

  const greensUV = greens.map((g) => {
    const [u, v] = toUV(g.lat, g.lon);
    extendBounds(u, v);
    return { label: g.label, u, v };
  });

  // 納入所有有定位的擊球點，確保落點超出球道圖外框時仍完整可見
  const plottableEvents = [];
  (holeEvents ?? []).forEach((ev, listIndex) => {
    if (
      ev.has_location &&
      typeof ev.current_lat === "number" &&
      typeof ev.current_lon === "number"
    ) {
      const [u, v] = toUV(ev.current_lat, ev.current_lon);
      extendBounds(u, v);
      plottableEvents.push({ event: ev, order: listIndex + 1, u, v });
    }
  });

  // 加上適度公尺留白，避免外框貼邊
  const marginM = 6;
  minU -= marginM;
  maxU += marginM;
  minV -= marginM;
  maxV += marginM;

  const spanU = Math.max(maxU - minU, 20);
  const spanV = Math.max(maxV - minV, 20);
  const innerW = width - pad * 2;
  const idealHeight = Math.round(pad * 2 + (spanV / spanU) * innerW);
  const height = Math.max(minHeight, Math.min(maxHeight, idealHeight));
  const innerH = height - pad * 2;

  // 長寬嚴格 1:1 等比例縮放
  const pxPerMeter = Math.min(innerW / spanU, innerH / spanV);
  const offsetX = pad + (innerW - spanU * pxPerMeter) / 2;
  const offsetY = pad + (innerH - spanV * pxPerMeter) / 2;

  const projectUV = (u, v) => ({
    x: Math.round((offsetX + (u - minU) * pxPerMeter) * 10) / 10,
    y: Math.round((offsetY + (maxV - v) * pxPerMeter) * 10) / 10,
  });

  const orderIndex = new Map(OUTLINE_DRAW_ORDER.map((k, idx) => [k, idx]));
  transformedShapes.sort(
    (a, b) => (orderIndex.get(a.kind) ?? 99) - (orderIndex.get(b.kind) ?? 99),
  );

  const shapes = transformedShapes.map((s) => {
    const pts = s.uvPoints.map(([u, v]) => projectUV(u, v));
    const pathD =
      pts.map((p, idx) => `${idx === 0 ? "M" : "L"}${p.x},${p.y}`).join(" ") +
      (s.isLine ? "" : " Z");
    return {
      kind: s.kind,
      certain: s.certain,
      isLine: s.isLine,
      points: pts,
      strokeWidthPx: Math.max(1.5, Math.round(s.widthM * pxPerMeter * 10) / 10),
      d: pathD,
    };
  });

  const routePoints = routeUV.map(([u, v]) => projectUV(u, v));
  const greenPoints = greensUV.map((g) => ({
    label: g.label,
    ...projectUV(g.u, g.v),
  }));

  const baseShots = plottableEvents.map(({ event, order, u, v }) => {
    const p = projectUV(u, v);
    return {
      event,
      order,
      rawX: p.x,
      rawY: p.y,
      x: p.x,
      y: p.y,
      isOffset: false,
      clusterIndex: -1,
    };
  });

  const clusters = clusterAndOffsetShotPoints(baseShots, width, height);
  const legendItems = buildHoleMapLegendItems(outlines);
  const hasUncertain = legendItems.some((item) => item.dashed);

  return {
    width,
    height,
    pxPerMeter,
    shapes,
    routePoints,
    greenPoints,
    shotPoints: baseShots,
    clusters,
    legendItems,
    hasUncertain,
  };
}
