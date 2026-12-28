/** 成績分享卡：整理內容與畫到 canvas。不含影片合成。 */

export const CARD_WIDTH = 1080;
export const CARD_HEIGHT = 1350;

function formatToPar(value) {
  if (value === null || value === undefined) return "";
  if (value === 0) return "E";
  return value > 0 ? `+${value}` : String(value);
}

/** 每一洞的落點折線（經緯度），只取有定位且未隱藏的紀錄。 */
export function roundPaths(scorecard) {
  const byId = new Map(scorecard.events.map((e) => [e.id, e]));
  return scorecard.holes
    .map((hole) =>
      hole.event_ids
        .map((id) => byId.get(id))
        .filter((e) => e && e.current_lat !== null && e.current_lon !== null)
        .map((e) => [e.current_lat, e.current_lon]),
    )
    .filter((points) => points.length > 0);
}

/** 把多條經緯度折線等比例放進指定框內，北方在上。 */
export function fitPaths(paths, box) {
  const all = paths.flat();
  if (all.length === 0) return [];
  const k = Math.cos((all[0][0] * Math.PI) / 180);
  const xs = all.map((p) => p[1] * k);
  const ys = all.map((p) => p[0]);
  const minX = Math.min(...xs);
  const maxY = Math.max(...ys);
  const spanX = Math.max(...xs) - minX;
  const spanY = maxY - Math.min(...ys);
  const scale = Math.min(box.width / (spanX || 1e-9), box.height / (spanY || 1e-9));
  const usedScale = spanX === 0 && spanY === 0 ? 0 : scale;
  const offsetX = box.x + (box.width - spanX * usedScale) / 2;
  const offsetY = box.y + (box.height - spanY * usedScale) / 2;
  return paths.map((points) =>
    points.map(([lat, lon]) => [
      offsetX + (lon * k - minX) * usedScale,
      offsetY + (maxY - lat) * usedScale,
    ]),
  );
}

const fill = (source, values) =>
  source.replace(/\{(\w+)\}/g, (whole, key) => (values && key in values ? String(values[key]) : whole));

export function buildShareModel(scorecard, analysis, t = fill) {
  const total = scorecard.summary.total;
  const facts = [];
  if (analysis?.fairway.total) facts.push(t("球道 {v}", { v: `${analysis.fairway.hit}/${analysis.fairway.total}` }));
  if (analysis?.gir.total) facts.push(t("上果嶺 {v}", { v: `${analysis.gir.hit}/${analysis.gir.total}` }));
  if (total.putts !== null) facts.push(t("推桿 {v}", { v: total.putts }));
  return {
    title: scorecard.course?.name ?? t("高爾夫球局"),
    date: scorecard.local_date,
    dateLine: t("{date}・{n} 洞", { date: scorecard.local_date, n: total.holes_played }),
    strokes: total.strokes === null ? "-" : String(total.strokes),
    toPar: formatToPar(total.to_par),
    holesPlayed: total.holes_played,
    holes: scorecard.holes
      .filter((h) => h.strokes !== null)
      .map((h) => ({
        number: h.hole_number,
        label: t("第{n}洞", { n: h.hole_number }),
        par: h.par,
        strokes: h.strokes,
      })),
    facts,
    paths: roundPaths(scorecard),
  };
}

export function drawShareCard(ctx, model) {
  ctx.fillStyle = "#052e1c";
  ctx.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
  ctx.fillStyle = "#ecfdf5";
  ctx.font = "bold 56px sans-serif";
  ctx.fillText(model.title, 64, 108, CARD_WIDTH - 128);
  ctx.fillStyle = "#a7f3d0";
  ctx.font = "36px sans-serif";
  ctx.fillText(model.dateLine, 64, 164);

  ctx.fillStyle = "#ffffff";
  ctx.font = "bold 180px sans-serif";
  ctx.fillText(model.strokes, 64, 350);
  const strokesWidth = ctx.measureText(model.strokes).width;
  ctx.fillStyle = "#fbbf24";
  ctx.font = "bold 72px sans-serif";
  ctx.fillText(model.toPar, 64 + strokesWidth + 32, 350);
  ctx.fillStyle = "#d1fae5";
  ctx.font = "40px sans-serif";
  ctx.fillText(model.facts.join("　"), 64, 424, CARD_WIDTH - 128);

  // 逐洞桿數：每列 9 洞
  const cell = (CARD_WIDTH - 128) / 9;
  model.holes.forEach((hole, index) => {
    const x = 64 + (index % 9) * cell + cell / 2;
    const y = 490 + Math.floor(index / 9) * 116;
    ctx.textAlign = "center";
    ctx.fillStyle = "#6ee7b7";
    ctx.font = "26px sans-serif";
    ctx.fillText(hole.label, x, y);
    ctx.fillStyle =
      hole.par === null || hole.strokes === hole.par
        ? "#ffffff"
        : hole.strokes < hole.par
          ? "#fbbf24"
          : "#fda4af";
    ctx.font = "bold 54px sans-serif";
    ctx.fillText(String(hole.strokes), x, y + 58);
  });
  ctx.textAlign = "left";

  const box = { x: 100, y: 750, width: CARD_WIDTH - 200, height: CARD_HEIGHT - 830 };
  ctx.lineWidth = 6;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  for (const points of fitPaths(model.paths, box)) {
    ctx.strokeStyle = "#fbbf24";
    ctx.beginPath();
    points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    ctx.stroke();
    ctx.fillStyle = "#ffffff";
    for (const [x, y] of points) {
      ctx.beginPath();
      ctx.arc(x, y, 7, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}
