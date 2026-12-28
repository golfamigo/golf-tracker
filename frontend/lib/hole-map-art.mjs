/** 逐洞圖的繪圖輔助：邊緣圓滑、落點間距離與標籤擺放。純函式，不碰瀏覽器。 */

import { MAX_DISTANCE_ACCURACY_M } from "./location.mjs";

const r1 = (n) => Math.round(n * 10) / 10;

function toward(from, to, distance) {
  const length = Math.hypot(to.x - from.x, to.y - from.y);
  if (length === 0) return { x: from.x, y: from.y };
  const step = Math.min(distance, length / 2) / length;
  return { x: r1(from.x + (to.x - from.x) * step), y: r1(from.y + (to.y - from.y) * step) };
}

/** 把折線的轉角改成曲線。每個轉角最多切掉半段邊長，形狀不會超出原本範圍。 */
export function roundedPath(points, { closed = true, radius = 18 } = {}) {
  if (!Array.isArray(points) || points.length < 2) return "";
  const n = points.length;
  const corner = (i) => {
    const cur = points[i];
    return {
      cur,
      a: toward(cur, points[(i - 1 + n) % n], radius),
      b: toward(cur, points[(i + 1) % n], radius),
    };
  };
  const curve = ({ a, cur, b }) => `L${a.x},${a.y} Q${cur.x},${cur.y} ${b.x},${b.y}`;

  if (closed && n > 2) {
    const corners = points.map((_, i) => corner(i));
    const start = corners[n - 1].b;
    return `M${start.x},${start.y} ${corners.map(curve).join(" ")} Z`;
  }
  const inner = [];
  for (let i = 1; i < n - 1; i += 1) inner.push(curve(corner(i)));
  return [`M${points[0].x},${points[0].y}`, ...inner, `L${points[n - 1].x},${points[n - 1].y}`].join(" ");
}

const YARDS_PER_METER = 1.0936133;
// 與分析頁一致：定位誤差太大的落點不拿來算距離
const tooRough = (event) => (event.accuracy_m ?? 0) > MAX_DISTANCE_ACCURACY_M;

function metersBetween(a, b) {
  const rad = Math.PI / 180;
  const x = (b.current_lon - a.current_lon) * rad * Math.cos(((a.current_lat + b.current_lat) / 2) * rad);
  const y = (b.current_lat - a.current_lat) * rad;
  return Math.hypot(x, y) * 6_371_000;
}

const textWidth = (text) => [...text].reduce((sum, ch) => sum + (ch.charCodeAt(0) > 255 ? 10 : 5.8), 0);

/**
 * 相鄰兩個球桿落點之間的距離標籤。罰桿不算一段；中間有沒定位的桿也不連（那段距離不是一桿打出的）。
 * 太短的段落，或找不到不壓到落點與其他標籤的位置時，就不標。
 *
 * @param {any[]} shots 投影後的落點（含 order、rawX、rawY、x、y、event）
 * @param {(yards: number) => string} format
 */
export function placeDistanceLabels(shots, format, { width, height }) {
  const ordered = [...shots].sort((a, b) => a.order - b.order);
  const boxes = ordered.map((s) => ({ x: s.x - 12, y: s.y - 12, w: 24, h: 24 }));
  const overlaps = (p, q) => p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h;
  const labels = [];

  for (let i = 1; i < ordered.length; i += 1) {
    const from = ordered[i - 1];
    const to = ordered[i];
    if (to.order !== from.order + 1) continue;
    if (from.event.tag_kind === "penalty" || to.event.tag_kind === "penalty") continue;
    if (tooRough(from.event) || tooRough(to.event)) continue;
    const dx = to.rawX - from.rawX;
    const dy = to.rawY - from.rawY;
    const length = Math.hypot(dx, dy);
    if (length < 34) continue;

    const yards = Math.round(metersBetween(from.event, to.event) * YARDS_PER_METER);
    const text = format(yards);
    const w = r1(textWidth(text) + 10);
    const h = 15;
    let nx = -dy / length;
    let ny = dx / length;
    if (nx < 0) {
      nx = -nx;
      ny = -ny;
    }
    const offset = 6 + Math.abs(nx) * (w / 2) + Math.abs(ny) * (h / 2);

    search: for (const side of [1, -1]) {
      for (const at of [0.5, 0.35, 0.65]) {
        const cx = from.rawX + dx * at + nx * offset * side;
        const cy = from.rawY + dy * at + ny * offset * side;
        const box = { x: r1(cx - w / 2), y: r1(cy - h / 2), w, h };
        const inside = box.x >= 2 && box.y >= 2 && box.x + w <= width - 2 && box.y + h <= height - 2;
        if (inside && !boxes.some((other) => overlaps(box, other))) {
          boxes.push(box);
          labels.push({ key: to.event.id, order: to.order, yards, text, cx: r1(cx), cy: r1(cy), ...box });
          break search;
        }
      }
    }
  }
  return labels;
}
