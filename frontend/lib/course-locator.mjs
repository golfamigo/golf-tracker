/**
 * 依位置請伺服器載入球場（資料來自 OpenStreetMap）。
 * 走超過約 100 公尺才重新問伺服器；本機只記格子、球場名稱與來源標示。
 */

import { fetchWithTimeout } from "./uploader.mjs";

export const COURSE_CELLS_KEY = "golf-tracker-course-cells-v1";
export const LOCATE_TIMEOUT_MS = 35_000;
// 「查無」只記一下子：走進球場或資料剛載入後要能再問到
const KEEP_MS = { ready: 7 * 86_400_000, not_found: 10 * 60_000 };
const MAX_CELLS = 200;

export function cellKey(lat, lon) {
  return `${lat.toFixed(3)},${lon.toFixed(3)}`;
}

function readCells(storage) {
  try {
    const parsed = JSON.parse(storage?.getItem(COURSE_CELLS_KEY) ?? "{}");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function createCourseLocator({
  storage = null,
  fetchImpl = (...args) => globalThis.fetch(...args),
  now = Date.now,
  timeoutMs = LOCATE_TIMEOUT_MS,
} = {}) {
  const inFlight = new Map();
  const unavailable = { status: "unavailable", courses: [] };

  async function request(lat, lon) {
    try {
      const response = await fetchWithTimeout(
        fetchImpl,
        "/api/v1/courses/locate",
        {
          method: "POST",
          credentials: "include",
          cache: "no-store",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ lat, lon }),
        },
        { timeoutMs },
      );
      const body = await response.json().catch(() => null);
      if (!response.ok || !Array.isArray(body?.courses)) return unavailable;
      return { status: body.status, courses: body.courses };
    } catch {
      return unavailable;
    }
  }

  function remember(key, result) {
    if (!KEEP_MS[result.status]) return;
    const cells = Object.entries({ ...readCells(storage), [key]: { ...result, at: now() } });
    cells.sort((a, b) => b[1].at - a[1].at);
    try {
      storage?.setItem(COURSE_CELLS_KEY, JSON.stringify(Object.fromEntries(cells.slice(0, MAX_CELLS))));
    } catch {
      // 存不了只是下次再問一次
    }
  }

  return {
    ensure(lat, lon) {
      const key = cellKey(lat, lon);
      const saved = readCells(storage)[key];
      if (saved && now() - saved.at < (KEEP_MS[saved.status] ?? 0)) {
        return Promise.resolve({ status: saved.status, courses: saved.courses });
      }
      let pending = inFlight.get(key);
      if (!pending) {
        pending = request(lat, lon).then((result) => {
          inFlight.delete(key);
          remember(key, result);
          return result;
        });
        inFlight.set(key, pending);
      }
      return pending;
    },
  };
}
