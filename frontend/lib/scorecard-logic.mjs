/**
 * 第 5 步「成績」純邏輯、白話文案、未計入紀錄分類、加減桿目標計算與單洞示意圖投影。
 */

export const OSM_ATTRIBUTION = "© OpenStreetMap 貢獻者";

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

export function formatTaipeiDateRange(startedAt, endedAt, localDate, spansMultipleDays) {
  const fmtTime = (iso) => {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) {
      return iso;
    }
    return new Intl.DateTimeFormat("zh-TW", {
      timeZone: "Asia/Taipei",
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
    return "罰桿貼紙";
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
 * 離線或虛構球場（0°, 0°）下也能清晰繪出球道線、發球台、左右果嶺與每一桿。
 */
export function computeHoleSvgProjection(hole, holeEvents, width = 320, height = 220, pad = 26) {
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
  const shotPoints = (holeEvents ?? [])
    .filter(
      (ev) =>
        ev.has_location &&
        typeof ev.current_lat === "number" &&
        typeof ev.current_lon === "number",
    )
    .map((ev, index) => ({
      event: ev,
      order: index + 1,
      ...project(ev.current_lat, ev.current_lon),
    }));

  return {
    width,
    height,
    routePoints,
    greenPoints,
    shotPoints,
  };
}
