"""從 OpenStreetMap（Overpass API）依位置載入球場。

資料依 ODbL 授權：只寫入 course_revisions（球場資料表），與球友的擊球紀錄分開存放，
頁面須標示「© OpenStreetMap 貢獻者」。

公用 Overpass 伺服器僅適合少量查詢（約每日一萬次以內，且不建議當商用 App 的後端）：
每座球場只抓一次存進資料庫、查詢座標取到約 1 公里、限制頻率與每日次數。
使用量變大時，以 OSM_OVERPASS_URL 改指向自架或付費的伺服器。
"""

from __future__ import annotations

import json
import math
import os
import re
import threading
import time
from datetime import datetime, timezone
from http.client import HTTPException
from typing import Any, Mapping, Sequence
from urllib.error import URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from hole_assigner import LocalTangentPlane
from import_courses import CourseImportError, validate_course_bundle
from map_store import spherical_distance_meters

DEFAULT_OVERPASS_URL = "https://overpass-api.de/api/interpreter"
DEFAULT_USER_AGENT = "golf-tracker/1.0"
ATTRIBUTION = "© OpenStreetMap 貢獻者（ODbL）"
DEFAULT_COURSE_NAME = "OpenStreetMap 球場"

QUERY_RADIUS_M = 2500
NEARBY_M = 800
# 離某座已存球場的球洞這麼近，視為就在那座球場上，不再對外查
ON_SITE_M = 250
# 兩個球洞過半的點相距在此之內視為同一洞；三分之一以上的洞相同就是同一座球場
SAME_HOLE_M = 40.0
SAMPLE_STEP_M = 30.0
MAX_CACHED_CELLS = 50
MAX_RESPONSE_BYTES = 8 * 1024 * 1024
FETCH_TIMEOUT_S = 25

FACILITY_SNAP_M = 80.0
GREEN_SNAP_M = 60.0
OUTLINE_SNAP_M = 80.0
OUTLINE_MAX_FROM_ROUTE_M = 400.0
MAX_ROUTE_POINTS = 100
MAX_OUTLINE_POINTS = 200
MAX_OUTLINES_PER_HOLE = 100
MAX_OUTLINES_PER_COURSE = 1500

OUTLINE_KINDS = {
    "fairway": "fairway",
    "green": "green",
    "tee": "tee",
    "bunker": "bunker",
    "water_hazard": "water",
    "lateral_water_hazard": "water",
}

Point = tuple[float, float]


class OsmUnavailable(RuntimeError):
    """OpenStreetMap 暫時查不到（網路、限流或回應異常）。訊息不含座標。"""


def query_point(lat: float, lon: float) -> Point:
    """對外查詢只帶約 1 公里精度的位置。"""
    return round(lat, 2), round(lon, 2)


def build_query(lat: float, lon: float) -> str:
    qlat, qlon = query_point(lat, lon)
    around = f"(around:{QUERY_RADIUS_M},{qlat},{qlon})"
    kinds = "hole|" + "|".join(OUTLINE_KINDS)
    return (
        "[out:json][timeout:20];("
        f'way["golf"~"^({kinds})$"]{around};'
        f'way["leisure"="golf_course"]{around};'
        f'relation["leisure"="golf_course"]{around};'
        ");out tags geom;"
    )


def fetch_overpass(query: str, *, opener=urlopen) -> dict[str, Any]:
    url = os.getenv("OSM_OVERPASS_URL", "").strip() or DEFAULT_OVERPASS_URL
    agent = os.getenv("OSM_USER_AGENT", "").strip() or DEFAULT_USER_AGENT
    request = Request(
        url,
        data=urlencode({"data": query}).encode("ascii"),
        headers={"User-Agent": agent, "Accept": "application/json"},
    )
    try:
        with opener(request, timeout=FETCH_TIMEOUT_S) as response:
            raw = response.read(MAX_RESPONSE_BYTES + 1)
        if len(raw) > MAX_RESPONSE_BYTES:
            raise OsmUnavailable("response too large")
        payload = json.loads(raw.decode("utf-8"))
    except (URLError, OSError, HTTPException, UnicodeDecodeError, ValueError) as exc:
        raise OsmUnavailable("overpass request failed") from exc
    # 逾時或記憶體不足時 Overpass 仍回 200，錯誤寫在 remark
    if not isinstance(payload, dict) or "error" in str(payload.get("remark", "")):
        raise OsmUnavailable("overpass returned an error")
    return payload


class QueryGate:
    """限制對外查詢：最短間隔、每日上限、同一格一天內只查一次。僅存於記憶體。"""

    def __init__(self, *, min_interval_s: float = 2.0, cache_ttl_s: float = 86_400.0, clock=time.time):
        self.min_interval_s = min_interval_s
        self.cache_ttl_s = cache_ttl_s
        self.clock = clock
        self.lock = threading.Lock()
        self.save_lock = threading.Lock()
        self._last = 0.0
        self._day = ""
        self._count = 0
        self._cells: dict[Point, tuple[float, list[dict[str, Any]]]] = {}

    def cached(self, lat: float, lon: float) -> list[dict[str, Any]] | None:
        """這一格查過的球場（可能是空清單）；沒查過或過期回傳 None。"""
        entry = self._cells.get(query_point(lat, lon))
        return entry[1] if entry is not None and entry[0] > self.clock() else None

    def remember(self, lat: float, lon: float, courses: list[dict[str, Any]]) -> None:
        key = query_point(lat, lon)
        self._cells.pop(key, None)
        while len(self._cells) >= MAX_CACHED_CELLS:
            self._cells.pop(next(iter(self._cells)))
        self._cells[key] = (self.clock() + self.cache_ttl_s, courses)

    def acquire(self) -> bool:
        """呼叫端須持有 lock。超過頻率或每日上限回傳 False。"""
        now = self.clock()
        day = datetime.fromtimestamp(now, timezone.utc).date().isoformat()
        if day != self._day:
            self._day, self._count = day, 0
        limit = int(os.getenv("OSM_DAILY_LIMIT", "500") or 500)
        if now - self._last < self.min_interval_s or self._count >= limit:
            return False
        self._last = now
        self._count += 1
        return True


# ---------------------------------------------------------------------------
# 解析
# ---------------------------------------------------------------------------

def _points(geometry: Any) -> list[Point]:
    out: list[Point] = []
    for node in geometry or []:
        if isinstance(node, Mapping) and "lat" in node and "lon" in node:
            out.append((float(node["lat"]), float(node["lon"])))
    return out


def _length_m(route: Sequence[Point]) -> float:
    return sum(spherical_distance_meters(*a, *b) for a, b in zip(route, route[1:]))


def _ring(points: list[Point]) -> list[Point] | None:
    """封閉多邊形去掉重複的收尾點；不封閉或不足三點回傳 None。"""
    if len(points) < 4 or points[0] != points[-1]:
        return None
    ring = points[:-1]
    return ring if len(set(ring)) >= 3 else None


def _centroid(ring: Sequence[Point]) -> Point:
    return (sum(p[0] for p in ring) / len(ring), sum(p[1] for p in ring) / len(ring))


def _thin(points: list[Point], limit: int) -> list[Point]:
    if len(points) <= limit:
        return points
    step = (len(points) - 1) / (limit - 1)
    return [points[round(i * step)] for i in range(limit)]


def _inside(point: Point, ring: Sequence[Point]) -> bool:
    lat, lon = point
    inside = False
    previous = ring[-1]
    for current in ring:
        y1, x1 = previous
        y2, x2 = current
        if (y1 > lat) != (y2 > lat) and lon < (x2 - x1) * (lat - y1) / (y2 - y1) + x1:
            inside = not inside
        previous = current
    return inside


def _distance_to_route_m(point: Point, route: Sequence[Point]) -> float:
    plane = LocalTangentPlane.from_origin(point[0], point[1])
    xy = [plane.to_xy(*p) for p in route]
    best = float("inf")
    for (ax, ay), (bx, by) in zip(xy, xy[1:]):
        dx, dy = bx - ax, by - ay
        length2 = dx * dx + dy * dy
        t = 0.0 if length2 == 0 else max(0.0, min(1.0, -(ax * dx + ay * dy) / length2))
        best = min(best, math.hypot(ax + t * dx, ay + t * dy))
    return best


def _nearest_green(point: Point, greens: Sequence[Point]) -> tuple[float, Point | None]:
    best, found = float("inf"), None
    for green in greens:
        d = spherical_distance_meters(*point, *green)
        if d < best:
            best, found = d, green
    return best, found


def _int_tag(value: Any, low: int, high: int) -> int | None:
    match = re.match(r"^\s*0*(\d{1,2})\s*$", str(value or ""))
    number = int(match.group(1)) if match else None
    return number if number is not None and low <= number <= high else None


def _facilities(elements: Sequence[Mapping[str, Any]]) -> list[dict[str, Any]]:
    out = []
    for el in elements:
        tags = el.get("tags") or {}
        if tags.get("leisure") != "golf_course":
            continue
        ring = _ring(_points(el.get("geometry"))) if el.get("type") == "way" else None
        if ring is None and isinstance(el.get("bounds"), Mapping):
            b = el["bounds"]
            ring = [
                (b["minlat"], b["minlon"]),
                (b["minlat"], b["maxlon"]),
                (b["maxlat"], b["maxlon"]),
                (b["maxlat"], b["minlon"]),
            ]
        if ring:
            name = str(tags.get("name") or tags.get("name:en") or "").strip()
            out.append({"ring": ring, "name": name})
    return out


def _holes(elements: Sequence[Mapping[str, Any]], greens: Sequence[Point]) -> list[dict[str, Any]]:
    holes = []
    for el in elements:
        tags = el.get("tags") or {}
        if el.get("type") != "way" or tags.get("golf") != "hole":
            continue
        ref = _int_tag(tags.get("ref"), 1, 27)
        route = _points(el.get("geometry"))
        if ref is None or len(route) < 2 or _length_m(route) < 30:
            continue
        # 慣例是發球台畫到果嶺；果嶺在起點那端時反轉
        start_d, _ = _nearest_green(route[0], greens)
        end_d, _ = _nearest_green(route[-1], greens)
        if start_d < end_d and start_d <= GREEN_SNAP_M:
            route.reverse()
        distance, green = _nearest_green(route[-1], greens)
        green_mapped = green is not None and distance <= GREEN_SNAP_M
        if not green_mapped:
            green = route[-1]
        par = _int_tag(tags.get("par"), 3, 6)
        estimated = par is None
        if estimated:
            meters = _length_m(route)
            par = 3 if meters < 230 else 4 if meters < 430 else 5
        holes.append(
            {
                "way": int(el["id"]),
                "ref": ref,
                "par": par,
                "par_estimated": estimated,
                "route": _thin(route, MAX_ROUTE_POINTS),
                "green": green,
                "green_mapped": green_mapped,
            }
        )
    holes.sort(key=lambda h: (h["ref"], h["way"]))
    return holes


def _samples(route: Sequence[Point]) -> list[Point]:
    """路線各點加上每一段的中點。"""
    middles = [((a[0] + b[0]) / 2, (a[1] + b[1]) / 2) for a, b in zip(route, route[1:])]
    return [*route, *middles]


def _group_holes(
    holes: Sequence[dict[str, Any]], facilities: Sequence[Mapping[str, Any]]
) -> dict[int, list[dict[str, Any]]]:
    """把球洞分到各球場外框；-1 是不屬於任何外框。

    路線有部分在框內就歸該框（取框內點數最多者）。整洞在框外但很近時，
    只有那座球場正缺這個洞號才歸過去，避免混進鄰場的同號球洞。
    """
    grouped: dict[int, list[dict[str, Any]]] = {}
    outside = []
    for hole in holes:
        samples = _samples(hole["route"])
        counts = [sum(_inside(p, f["ring"]) for p in samples) for f in facilities]
        if any(counts):
            grouped.setdefault(max(range(len(counts)), key=counts.__getitem__), []).append(hole)
        else:
            outside.append(hole)

    for hole in outside:
        samples = _samples(hole["route"])
        gaps = sorted(
            (min(_distance_to_route_m(p, [*f["ring"], f["ring"][0]]) for p in samples), index)
            for index, f in enumerate(facilities)
        )
        group = next(
            (
                index
                for gap, index in gaps
                if gap <= FACILITY_SNAP_M
                and all(other["ref"] != hole["ref"] for other in grouped.get(index, []))
            ),
            -1,
        )
        grouped.setdefault(group, []).append(hole)
    return grouped


def _chains(holes: Sequence[dict[str, Any]]) -> list[list[dict[str, Any]]]:
    """同一球場有重複洞號（27、36 洞）時，依「上一洞果嶺到下一洞發球台」最近者串成各組。"""
    by_ref: dict[int, list[dict[str, Any]]] = {}
    for hole in holes:
        by_ref.setdefault(hole["ref"], []).append(hole)
    chains = []
    while by_ref:
        ref = min(by_ref)
        chain = [by_ref[ref].pop(0)]
        if not by_ref[ref]:
            del by_ref[ref]
        while (ref := ref + 1) in by_ref:
            last = chain[-1]["route"][-1]
            options = by_ref[ref]
            pick = min(range(len(options)), key=lambda i: spherical_distance_meters(*last, *options[i]["route"][0]))
            chain.append(options.pop(pick))
            if not options:
                del by_ref[ref]
        chains.append(chain)
    return chains


def _playable(chain: list[dict[str, Any]]) -> list[tuple[int, list[tuple[int, dict[str, Any]]]]]:
    """回傳可匯入的 (洞數, [(洞號, 球洞)])；洞號不完整的部分捨棄。"""
    first = chain[0]["ref"]
    if first == 19:
        return _playable([{**h, "ref": h["ref"] - 18} for h in chain])
    if first == 1 and len(chain) >= 18:
        result = [(18, [(h["ref"], h) for h in chain[:18]])]
        return result + (_playable(chain[18:]) if len(chain) > 18 else [])
    if first in (1, 10) and len(chain) >= 9:
        return [(9, [(h["ref"], h) for h in chain[:9]])]
    return []


def _outlines(elements: Sequence[Mapping[str, Any]], courses: list[dict[str, Any]]) -> None:
    routes = [
        (course, number, hole["route"])
        for course in courses
        for number, hole in course["_holes"]
    ]
    for el in elements:
        kind = OUTLINE_KINDS.get((el.get("tags") or {}).get("golf"))
        if el.get("type") != "way" or kind is None:
            continue
        ring = _ring(_points(el.get("geometry")))
        if ring is None or not routes:
            continue
        center = _centroid(ring)
        distance, index = min(
            (_distance_to_route_m(center, route), i) for i, (_, _, route) in enumerate(routes)
        )
        course, number, route = routes[index]
        ring = _thin(ring, MAX_OUTLINE_POINTS)
        if distance > OUTLINE_SNAP_M or any(
            _distance_to_route_m(p, route) > OUTLINE_MAX_FROM_ROUTE_M for p in ring
        ):
            continue
        shapes = course.setdefault("outlines", [])
        if (
            len(shapes) >= MAX_OUTLINES_PER_COURSE
            or sum(1 for s in shapes if s["hole"] == number) >= MAX_OUTLINES_PER_HOLE
        ):
            continue
        shapes.append(
            {"hole": number, "kind": kind, "certain": True, "points": [list(p) for p in ring]}
        )


def parse_overpass(payload: Mapping[str, Any], *, fetched_on: str) -> list[dict[str, Any]]:
    """把 Overpass 回應轉成 course_schema 1.1 的球場清單（未驗證）。"""
    elements = [e for e in payload.get("elements") or [] if isinstance(e, Mapping)]
    greens = []
    for el in elements:
        if (el.get("tags") or {}).get("golf") == "green":
            ring = _ring(_points(el.get("geometry")))
            if ring:
                greens.append(_centroid(ring))

    facilities = _facilities(elements)
    grouped = _group_holes(_holes(elements, greens), facilities)

    courses: list[dict[str, Any]] = []
    for group, holes in sorted(grouped.items()):
        name = (facilities[group]["name"] if group >= 0 else "") or DEFAULT_COURSE_NAME
        playable = [p for chain in _chains(holes) for p in _playable(chain)]
        for index, (count, numbered) in enumerate(playable):
            suffix = f" #{index + 1}" if len(playable) > 1 else ""
            estimated = any(h["par_estimated"] or not h["green_mapped"] for _, h in numbered)
            courses.append(
                {
                    "course_id": f"osm-{min(h['way'] for _, h in numbered)}",
                    "name": name[: 80 - len(suffix)].strip() + suffix,
                    "hole_count": count,
                    "source": f"OpenStreetMap（ODbL），Overpass 擷取 {fetched_on}",
                    "attribution": ATTRIBUTION,
                    "confidence": "low" if estimated else "medium",
                    "_holes": numbered,
                }
            )

    _outlines(elements, courses)

    for course in courses:
        course["holes"] = [
            {
                "hole": number,
                "par": h["par"],
                "route": [list(p) for p in h["route"]],
                "greens": [{"label": "single", "lat": h["green"][0], "lon": h["green"][1]}],
                "confidence": "low" if h["par_estimated"] or not h["green_mapped"] else "medium",
                "source": f"OSM way {h['way']}",
                **({"notes": "OSM 未標標準桿，依球洞長度推估"} if h["par_estimated"] else {}),
            }
            for number, h in course.pop("_holes")
        ]
    return courses


def nearby_courses(
    courses: Sequence[Sequence[Any]], lat: float, lon: float, *, within_m: float = NEARBY_M
) -> list[dict[str, str]]:
    """courses 為 (course_id, name, 各洞路線[, 來源標示])；回傳 within_m 內者，近的在前。"""
    found = []
    for course_id, name, routes, *rest in courses:
        distance = min(
            (
                _distance_to_route_m((lat, lon), route)
                for route in routes
                # 先用緯度粗篩，避免全球球場逐一精算
                if len(route) >= 2 and abs(route[0][0] - lat) < 0.1
            ),
            default=float("inf"),
        )
        if distance <= within_m:
            found.append((distance, course_id, name, rest[0] if rest else ATTRIBUTION))
    return [{"course_id": cid, "name": name, "attribution": by} for _, cid, name, by in sorted(found)]


def _dense(route: Sequence[Point]) -> list[Point]:
    """沿路線每隔約 SAMPLE_STEP_M 取一點。"""
    points = [route[0]]
    for a, b in zip(route, route[1:]):
        steps = max(1, math.ceil(spherical_distance_meters(*a, *b) / SAMPLE_STEP_M))
        points.extend(
            (a[0] + (b[0] - a[0]) * i / steps, a[1] + (b[1] - a[1]) * i / steps)
            for i in range(1, steps + 1)
        )
    return points


def is_public_course(course_id: str, source: str) -> bool:
    """可給免登入帳號看的球場圖：只限本程式從 OpenStreetMap 載入的。"""
    return course_id.startswith("osm-") and source.startswith("OpenStreetMap（ODbL）")


def shadowed_public_ids(courses: Sequence[tuple[str, str, Sequence[Any]]]) -> set[str]:
    """courses 為 (course_id, 來源, 各洞路線)。同一座球場已有自建版本時，OSM 版不給擁有者用。"""
    private = [(cid, cid, routes) for cid, source, routes in courses if not is_public_course(cid, source)]
    if not private:
        return set()
    return {
        cid
        for cid, source, routes in courses
        if is_public_course(cid, source)
        and _already_stored({"holes": [{"route": r} for r in routes]}, private)
    }


def _already_stored(course: Mapping[str, Any], stored: Sequence[Sequence[Any]]) -> bool:
    """資料庫是否已有同一座球場：比球洞路線的位置，不看名稱。"""
    holes = [[(p[0], p[1]) for p in h["route"]] for h in course["holes"]]
    lat = holes[0][0][0]
    existing = [
        route
        for _, _, routes, *_ in stored
        for route in routes
        if len(route) >= 2 and abs(route[0][0] - lat) < 0.1
    ]
    matched = 0
    for hole in holes:
        samples = _dense(hole)
        matched += any(
            sum(_distance_to_route_m(p, other) <= SAME_HOLE_M for p in samples) * 2 > len(samples)
            for other in existing
        )
    return matched * 3 >= len(holes)


def _query_courses(
    lat: float, lon: float, gate: QueryGate, fetch, allow=None
) -> list[dict[str, Any]] | None:
    """向 OpenStreetMap 查這一格的完整球場；暫時查不到回傳 None。"""
    cached = gate.cached(lat, lon)
    if cached is not None:
        return cached
    # 超過個人額度的要求不可占用全站額度
    if allow is not None and not allow():
        return None
    if not gate.lock.acquire(blocking=False):
        return None
    try:
        if not gate.acquire():
            return None
        payload = fetch(build_query(lat, lon))
        today = datetime.now(timezone.utc).date().isoformat()
        valid: list[dict[str, Any]] = []
        for course in parse_overpass(payload, fetched_on=today):
            try:
                valid.extend(validate_course_bundle({"schema_version": "1.1", "courses": [course]}))
            except CourseImportError:
                continue
        gate.remember(lat, lon, valid)
        return valid
    except OsmUnavailable:
        return None
    finally:
        gate.lock.release()


def locate_course(
    lat: float,
    lon: float,
    *,
    load_routes,
    save_courses,
    gate: QueryGate,
    fetch=fetch_overpass,
    allow_query=None,
) -> dict[str, Any]:
    """先找資料庫已有的球場；不在任何一座上面才向 OpenStreetMap 查。

    只寫入目前位置附近、而且資料庫還沒有的球場（球場版本只能追加，存錯刪不掉）。
    回傳 status：ready（附近球場清單）、not_found（OSM 沒有完整球洞圖）、
    unavailable（暫時查不到，可稍後再試）。
    """
    stored = load_routes()
    courses = nearby_courses(stored, lat, lon)
    if nearby_courses(stored, lat, lon, within_m=ON_SITE_M):
        return {"status": "ready", "courses": courses}
    found = _query_courses(lat, lon, gate, fetch, allow_query)
    if found is None:
        return {"status": "ready" if courses else "unavailable", "courses": courses}
    with gate.save_lock:
        stored = load_routes()
        fresh = [
            course
            for course in found
            if nearby_courses(
                [(course["course_id"], course["name"], [h["route"] for h in course["holes"]])], lat, lon
            )
            and not _already_stored(course, stored)
        ]
        if fresh:
            save_courses(fresh)
            stored = load_routes()
    courses = nearby_courses(stored, lat, lon)
    return {"status": "ready" if courses else "not_found", "courses": courses}
