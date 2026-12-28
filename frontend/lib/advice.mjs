/**
 * 場上球桿建議（不建議推桿）。
 * 距離一律算到球場資料的果嶺中心，不使用旗桿位置。
 */

import { sphericalDistanceMeters, sphericalDistanceYards } from "./map-geometry.mjs";

export const MIN_SHOTS_FOR_ADVICE = 3;
export const ON_GREEN_YARDS = 15;
/** 離所有球洞路線超過此距離，視為不在這座球場。 */
export const OFF_COURSE_METERS = 250;
const SHORT_GAME_RATIO = 0.6;
const LONG_MARGIN_YARDS = 15;

function distanceToSegment(point, a, b) {
  const k = Math.cos((point[0] * Math.PI) / 180);
  const px = (point[1] - a[1]) * k;
  const py = point[0] - a[0];
  const vx = (b[1] - a[1]) * k;
  const vy = b[0] - a[0];
  const length2 = vx * vx + vy * vy;
  const t = length2 === 0 ? 0 : Math.max(0, Math.min(1, (px * vx + py * vy) / length2));
  return sphericalDistanceMeters(point[0], point[1], a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]));
}

/**
 * 路線離目前位置最近的球洞；沒有路線資料，或離所有球洞太遠（人不在這座球場）回傳 null。
 */
export function nearestHole(holes, lat, lon) {
  let best = null;
  let bestDistance = Infinity;
  for (const hole of holes ?? []) {
    const route = hole.route ?? [];
    for (let i = 0; i + 1 < route.length; i += 1) {
      const distance = distanceToSegment([lat, lon], route[i], route[i + 1]);
      if (distance < bestDistance) {
        best = hole.hole;
        bestDistance = distance;
      }
    }
  }
  return bestDistance <= OFF_COURSE_METERS ? best : null;
}

export function offCourseMessage(courseCount) {
  return courseCount > 1
    ? "目前位置不在這座球場，請改選球場。"
    : "目前位置不在這座球場，所以不算距離，也不建議球桿。";
}

export function greenDistances(hole, lat, lon) {
  return (hole?.greens ?? []).map((green) => ({
    label: green.label,
    yards: sphericalDistanceYards(lat, lon, green.lat, green.lon),
  }));
}

function inPolygon(lat, lon, points) {
  let inside = false;
  let previous = points[points.length - 1];
  for (const current of points) {
    const [y1, x1] = previous;
    const [y2, x2] = current;
    if (y1 > lat !== y2 > lat && lon < ((x2 - x1) * (lat - y1)) / (y2 - y1) + x1) {
      inside = !inside;
    }
    previous = current;
  }
  return inside;
}

export function isOnGreen(outlines, holeNumber, lat, lon) {
  return (outlines ?? []).some(
    (shape) =>
      shape.hole === holeNumber &&
      (shape.kind === "green" || shape.kind === "green2") &&
      shape.points.length >= 3 &&
      inPolygon(lat, lon, shape.points),
  );
}

export function sideTendency(club) {
  if (!club || club.side_count < MIN_SHOTS_FOR_ADVICE) return null;
  if (club.right_count * 2 >= club.side_count && club.right_count > club.left_count) return "常偏右";
  if (club.left_count * 2 >= club.side_count && club.left_count > club.right_count) return "常偏左";
  return null;
}

export function adviseClub({ yards, onGreen, clubs }) {
  if (onGreen || yards <= ON_GREEN_YARDS) return { kind: "green" };
  const usable = (clubs ?? [])
    .filter((c) => c.club_category !== "putter" && c.shot_count >= MIN_SHOTS_FOR_ADVICE)
    .sort((a, b) => b.median_yards - a.median_yards);
  if (usable.length === 0) return { kind: "no_data" };
  const longest = usable[0];
  const shortest = usable[usable.length - 1];
  if (yards > longest.median_yards + LONG_MARGIN_YARDS) return { kind: "long", club: longest };
  if (yards < shortest.median_yards * SHORT_GAME_RATIO) return { kind: "short", club: shortest };
  let index = 0;
  for (let i = 1; i < usable.length; i += 1) {
    if (Math.abs(usable[i].median_yards - yards) < Math.abs(usable[index].median_yards - yards)) {
      index = i;
    }
  }
  return {
    kind: "club",
    club: usable[index],
    longer: usable[index - 1] ?? null,
    shorter: usable[index + 1] ?? null,
  };
}
