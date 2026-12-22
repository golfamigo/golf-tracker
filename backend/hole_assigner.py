"""第 5 步自動分洞核心（純 Python，無第三方數值套件依賴）。

唯讀移植自 osm-hole-test/assign.py 的方法 B（Hidden Markov Model Forward-Backward），
預設參數與 data/params2.json["B"] 一致，並補強孤立飄點（GPS 漂移）防護：
- 支援多座球場、9 洞或 18 洞、每洞 1 或 2 個果嶺。
- 僅接收未隱藏點位與拖曳後有效座標；已隱藏點位不參與分洞；無定位點不編造座標。
- 找不到附近已知球場時不硬分洞，全部標示為不確定（由上層標記「沒有這座球場的資料」）。
- 孤立飄點防護（enable_drift_guard=True）：
  1. 前後最近有把握定位點在同一洞 h（h > 0），中間單點卻被判為洞外（0）或別洞（j != h）→ 改標不確定（None）。
  2. 前後最近有把握定位點均為有效球洞（> 0），中間僅單點被判為洞外（0）→ 改標不確定（None）；
     多點會館／練習場連續群聚與開局前／結束後之洞外點不受影響。
  3. 連續 2 點被判為洞外（0），且前後最近有把握定位點在同一洞 h（h > 0）→ 改標不確定（None）。
  4. 無定位點在飄點防護完成後，才依前後最近定位點是否同洞決定是否歸入該洞；絕不編造座標。
"""

from __future__ import annotations

from dataclasses import dataclass
import math
from typing import Any, Mapping, Sequence

NO_HOLE = 0
UNCERTAIN_HOLE: int | None = None

WGS84_A = 6_378_137.0
WGS84_E2 = 0.00669437999014

COURSE_MATCH_RADIUS_M = 150.0
COURSE_COARSE_MARGIN_DEG = 0.1  # ~11 km coarse bbox pre-filter

DEFAULT_METHOD_B_PARAMS: dict[str, float] = {
    "free": 5.0,
    "scale": 6.0,
    "off_dist": 45.0,
    "pin_r": 20.0,
    "tee_r": 45.0,
    "back_free": 20.0,
    "leak": 0.003,
    "next": 1.0,
    "skip": 0.03,
    "out": 0.01,
    "sure": 0.8,
}


@dataclass(frozen=True)
class HoleGeometry:
    hole_number: int
    par: int
    route: tuple[tuple[float, float], ...]  # ((lat, lon), ...), len >= 2
    greens: tuple[tuple[float, float], ...] = ()  # 0, 1, or 2 (lat, lon) points
    confidence: str = "medium"


@dataclass(frozen=True)
class CourseGeometry:
    course_id: str
    name: str
    holes: tuple[HoleGeometry, ...]
    source: str = ""
    confidence: str = "medium"


@dataclass(frozen=True)
class ShotPoint:
    event_id: int
    lat: float | None
    lon: float | None
    is_hidden: bool = False


@dataclass(frozen=True)
class HoleAssignmentResult:
    event_id: int
    hole: int | None  # 1..18 = hole, 0 = NO_HOLE (not on any hole), None = uncertain
    confidence: float
    status: str  # "assigned" | "off_course" | "uncertain" | "hidden"
    inferred_without_location: bool = False
    drift_guarded: bool = False


@dataclass(frozen=True)
class CourseMatchResult:
    course: CourseGeometry | None
    matched_points: int
    located_points: int
    mean_distance_m: float | None


@dataclass(frozen=True)
class LocalTangentPlane:
    lat0: float
    lon0: float
    kx: float
    ky: float

    @classmethod
    def from_origin(cls, lat0: float, lon0: float) -> LocalTangentPlane:
        lat_rad = math.radians(lat0)
        sin_lat = math.sin(lat_rad)
        cos_lat = math.cos(lat_rad)
        denom = math.sqrt(1.0 - WGS84_E2 * sin_lat * sin_lat)
        kx = WGS84_A * math.pi / 180.0 * cos_lat / denom
        ky = WGS84_A * (1.0 - WGS84_E2) * math.pi / 180.0 / (denom * denom * denom)
        return cls(lat0=lat0, lon0=lon0, kx=kx, ky=ky)

    @classmethod
    def from_course(cls, course: CourseGeometry) -> LocalTangentPlane:
        lats: list[float] = []
        lons: list[float] = []
        for hole in course.holes:
            for lat, lon in hole.route:
                lats.append(lat)
                lons.append(lon)
            for lat, lon in hole.greens:
                lats.append(lat)
                lons.append(lon)
        if not lats:
            raise ValueError("course has no coordinates")
        # Circular mean for longitude handles antimeridian cleanly
        sin_sum = sum(math.sin(math.radians(lon)) for lon in lons)
        cos_sum = sum(math.cos(math.radians(lon)) for lon in lons)
        lon0 = math.degrees(math.atan2(sin_sum, cos_sum))
        lat0 = sum(lats) / len(lats)
        return cls.from_origin(lat0, lon0)

    def to_xy(self, lat: float, lon: float) -> tuple[float, float]:
        dlon = ((lon - self.lon0 + 180.0) % 360.0) - 180.0
        dlat = lat - self.lat0
        return (dlon * self.kx, dlat * self.ky)


def project_polyline_xy(
    points_xy: Sequence[tuple[float, float]],
    route_xy: Sequence[Sequence[float]],
) -> tuple[list[float], list[float]]:
    """計算各點到折線的最短距離（公尺）與沿折線累積距離（公尺）。"""
    n_pts = len(points_xy)
    best = [1e9] * n_pts
    along = [0.0] * n_pts
    if len(route_xy) == 0:
        return best, along
    if len(route_xy) == 1:
        ax, ay = float(route_xy[0][0]), float(route_xy[0][1])
        for k, (px, py) in enumerate(points_xy):
            best[k] = math.hypot(px - ax, py - ay)
            along[k] = 0.0
        return best, along

    s = 0.0
    for seg_a, seg_b in zip(route_xy, route_xy[1:]):
        ax, ay = float(seg_a[0]), float(seg_a[1])
        bx, by = float(seg_b[0]), float(seg_b[1])
        vx = bx - ax
        vy = by - ay
        l2 = vx * vx + vy * vy
        seg_len = math.hypot(vx, vy)
        if l2 == 0.0:
            for k, (px, py) in enumerate(points_xy):
                d = math.hypot(px - ax, py - ay)
                if d < best[k]:
                    best[k] = d
                    along[k] = s
            continue
        inv_l2 = 1.0 / l2
        for k, (px, py) in enumerate(points_xy):
            dx = px - ax
            dy = py - ay
            t = (dx * vx + dy * vy) * inv_l2
            if t < 0.0:
                t = 0.0
            elif t > 1.0:
                t = 1.0
            d = math.hypot(dx - t * vx, dy - t * vy)
            if d < best[k]:
                best[k] = d
                along[k] = s + t * seg_len
        s += seg_len
    return best, along


def project_hole_xy(
    points_xy: Sequence[tuple[float, float]],
    hole: int,
    routes_xy: Mapping[int, Sequence[Sequence[float]]],
    greens_xy: Mapping[int, Sequence[Sequence[float]]] | None = None,
) -> tuple[list[float], list[float]]:
    """有 1 或 2 個果嶺時，路線最後一段分別接到各果嶺取較近的一條；未提供果嶺時直接用原路線。"""
    route = routes_xy[hole]
    if not greens_xy or hole not in greens_xy or not greens_xy[hole]:
        return project_polyline_xy(points_xy, route)

    g_list = greens_xy[hole]
    prefix = list(route[:-1]) if len(route) >= 2 else list(route)
    best_d, best_along = project_polyline_xy(points_xy, [*prefix, g_list[0]])
    for green in g_list[1:]:
        cand_d, cand_along = project_polyline_xy(points_xy, [*prefix, green])
        for k in range(len(points_xy)):
            if cand_d[k] < best_d[k]:
                best_d[k] = cand_d[k]
                best_along[k] = cand_along[k]
    return best_d, best_along


def _apply_drift_guard(
    points: Sequence[Mapping[str, Any]],
    raw_out: Sequence[tuple[int | None, float]],
) -> tuple[list[tuple[int | None, float]], set[int]]:
    """孤立飄點防護：將夾在有效球洞之間的孤立洞外點／異常單點降為不確定（None）。"""
    out = list(raw_out)
    loc_idx = [i for i, p in enumerate(points) if p.get("xy") is not None]
    k_len = len(loc_idx)

    def nearest_non_none(pos: int, step: int) -> tuple[int | None, int | None]:
        cur = pos + step
        while 0 <= cur < k_len:
            val = raw_out[loc_idx[cur]][0]
            if val is not None:
                return cur, val
            cur += step
        return None, None

    guarded_indices: set[int] = set()

    # 規則 1：前後最近有把握定位點在同一洞 h (> 0)，中間單點卻判為別洞或洞外 → 不確定
    for pos, idx in enumerate(loc_idx):
        val = raw_out[idx][0]
        if val is None:
            continue
        _, left_val = nearest_non_none(pos, -1)
        _, right_val = nearest_non_none(pos, +1)
        if (
            left_val is not None
            and left_val > 0
            and right_val is not None
            and right_val > 0
            and left_val == right_val
            and val != left_val
        ):
            guarded_indices.add(idx)

    # 規則 2 & 3：夾在兩個有效球洞之間的單點 NO_HOLE，或夾在同一洞內的連續 2 點 NO_HOLE → 不確定
    pos = 0
    while pos < k_len:
        idx = loc_idx[pos]
        if raw_out[idx][0] != NO_HOLE:
            pos += 1
            continue
        end = pos
        while end < k_len and raw_out[loc_idx[end]][0] == NO_HOLE:
            end += 1
        run_len = end - pos
        _, left_val = nearest_non_none(pos, -1)
        _, right_val = nearest_non_none(end - 1, +1)
        if left_val is not None and left_val > 0 and right_val is not None and right_val > 0:
            if run_len == 1:
                guarded_indices.add(loc_idx[pos])
            elif run_len == 2 and left_val == right_val:
                guarded_indices.add(loc_idx[pos])
                guarded_indices.add(loc_idx[pos + 1])
        pos = end

    for idx in guarded_indices:
        out[idx] = (UNCERTAIN_HOLE, raw_out[idx][1])

    return out, guarded_indices


def _infer_no_location_points(
    points: Sequence[Mapping[str, Any]],
    out: list[tuple[int | None, float]],
) -> set[int]:
    """沒定位的點不編造位置；僅當前後最近定位點都確定在同一洞 (>0) 時歸入該洞。"""
    inferred_indices: set[int] = set()
    n_pts = len(points)
    for j, pt in enumerate(points):
        if pt.get("xy") is None:
            left_hole: int | None = None
            for m in range(j - 1, -1, -1):
                if points[m].get("xy") is not None:
                    left_hole = out[m][0]
                    break
            right_hole: int | None = None
            for m in range(j + 1, n_pts):
                if points[m].get("xy") is not None:
                    right_hole = out[m][0]
                    break
            if left_hole is not None and left_hole > 0 and left_hole == right_hole:
                out[j] = (left_hole, 0.0)
                inferred_indices.add(j)
            else:
                out[j] = (UNCERTAIN_HOLE, 0.0)
    return inferred_indices


def _run_method_b_xy(
    points: Sequence[Mapping[str, Any]],
    routes_xy: Mapping[int, Sequence[Sequence[float]]],
    params: Mapping[str, float] | None = None,
    greens_xy: Mapping[int, Sequence[Sequence[float]]] | None = None,
    *,
    enable_drift_guard: bool = True,
) -> tuple[list[tuple[int | None, float]], set[int], set[int]]:
    """純 Python 方法 B 核心，回傳 (每點 (洞號, 信心), 無定位推論索引集, 飄點防護索引集)。"""
    prm = DEFAULT_METHOD_B_PARAMS if params is None else {**DEFAULT_METHOD_B_PARAMS, **params}
    holes = sorted(routes_xy)
    n = len(holes)
    out: list[tuple[int | None, float]] = [(UNCERTAIN_HOLE, 0.0)] * len(points)
    if n == 0 or not points:
        return out, set(), set()

    loc_idx = [i for i, p in enumerate(points) if p.get("xy") is not None]
    k_len = len(loc_idx)
    if k_len == 0:
        return out, set(), set()

    pts_xy: list[tuple[float, float]] = [
        (float(points[i]["xy"][0]), float(points[i]["xy"][1])) for i in loc_idx
    ]

    # 計算每個定位點到各洞路線的最短距離 D[k][hi] 與沿路線距離 along[k][hi]
    dist_mat = [[0.0] * n for _ in range(k_len)]
    along_mat = [[0.0] * n for _ in range(k_len)]
    for hi, h in enumerate(holes):
        d_h, a_h = project_hole_xy(pts_xy, h, routes_xy, greens_xy)
        for k in range(k_len):
            dist_mat[k][hi] = d_h[k]
            along_mat[k][hi] = a_h[k]

    tee_r = float(prm["tee_r"])
    pin_r = float(prm["pin_r"])
    lk = float(prm["leak"])
    free = float(prm["free"])
    scale = float(prm["scale"])
    off_dist = float(prm["off_dist"])
    back_free = float(prm["back_free"])
    p_next = float(prm["next"])
    p_skip = float(prm["skip"])
    p_out = float(prm["out"])
    sure = float(prm["sure"])

    tee_pts = [(float(routes_xy[h][0][0]), float(routes_xy[h][0][1])) for h in holes]
    pin_pts_list: list[list[tuple[float, float]]] = []
    for h in holes:
        if greens_xy and h in greens_xy and greens_xy[h]:
            pin_pts_list.append([(float(g[0]), float(g[1])) for g in greens_xy[h]])
        else:
            pin_pts_list.append([(float(routes_xy[h][-1][0]), float(routes_xy[h][-1][1]))])

    tee = [[0.0] * n for _ in range(k_len)]
    pin = [[0.0] * n for _ in range(k_len)]
    for k, (px, py) in enumerate(pts_xy):
        tee_k = tee[k]
        pin_k = pin[k]
        for hi in range(n):
            tx, ty = tee_pts[hi]
            rt = math.hypot(px - tx, py - ty) / tee_r
            rt2 = rt * rt
            tee_k[hi] = 1.0 / (1.0 + rt2 * rt2)

            best_pin = 0.0
            for gx, gy in pin_pts_list[hi]:
                rp = math.hypot(px - gx, py - gy) / pin_r
                rp2 = rp * rp
                val = 1.0 / (1.0 + rp2 * rp2)
                if val > best_pin:
                    best_pin = val
            pin_k[hi] = best_pin

    # 狀態 0..n-1＝在 holes[i] 洞；n..2n-1＝洞外、上一洞是 holes[i]；2n＝洞外、還沒開始
    s_count = 2 * n + 1
    off_e = math.exp(-off_dist / scale)
    emit = [[off_e] * s_count for _ in range(k_len)]
    for k in range(k_len):
        ek = emit[k]
        dk = dist_mat[k]
        for hi in range(n):
            excess = dk[hi] - free
            ek[hi] = math.exp(-excess / scale) if excess > 0.0 else 1.0

    # 跨洞轉移權重：18 洞時 half_n = 9（與 assign.py step > 9 完全一致）；9 洞時 half_n = 4
    half_n = n // 2
    trans_w = [[0.0] * n for _ in range(n)]
    for i in range(n):
        for j in range(n):
            step = (j - i) % n
            if step == 0:
                trans_w[i][j] = 0.0
            elif step == 1:
                trans_w[i][j] = p_next
            elif step > half_n:
                trans_w[i][j] = p_skip * 1e-3
            else:
                trans_w[i][j] = p_skip * (0.5 ** (step - 2.0))

    start_holes = {1, 10, holes[0]}
    begin_w = [0.1 if h in start_holes else 0.01 for h in holes]
    init_w = [1.0 if h in start_holes else 0.1 for h in holes]

    trans: list[list[list[float]] | None] = [None] * k_len
    for k in range(1, k_len):
        tk = [[0.0] * s_count for _ in range(s_count)]
        pin_prev = pin[k - 1]
        tee_curr = tee[k]
        along_prev = along_mat[k - 1]
        along_curr = along_mat[k]
        for i in range(n):
            row_i = tk[i]
            row_out = tk[n + i]
            wi = trans_w[i]
            left_i = lk + pin_prev[i]
            for j in range(n):
                if i == j:
                    back = along_prev[i] - along_curr[i]
                    excess_b = back - back_free
                    stay = math.exp(-excess_b / 25.0) if excess_b > 0.0 else 1.0
                    row_i[i] = stay * (1.0 - 0.5 * pin_prev[i])
                    row_out[i] = 0.02
                else:
                    arr_j = lk + tee_curr[j]
                    w_ij = wi[j]
                    row_i[j] = w_ij * left_i * arr_j
                    row_out[j] = w_ij * arr_j
            row_i[n + i] = p_out * (0.2 + pin_prev[i])
            row_out[n + i] = 0.6
        row_start = tk[2 * n]
        for j in range(n):
            row_start[j] = begin_w[j] * (lk + tee_curr[j])
        row_start[2 * n] = 0.6
        trans[k] = tk

    # Forward pass
    fwd = [[0.0] * s_count for _ in range(k_len)]
    f0 = fwd[0]
    e0 = emit[0]
    for hi in range(n):
        f0[hi] = init_w[hi] * (lk + tee[0][hi]) * e0[hi]
    f0[2 * n] = 0.5 * e0[2 * n]
    s0 = sum(f0)
    if s0 > 0.0:
        inv_s0 = 1.0 / s0
        for s in range(s_count):
            f0[s] *= inv_s0
    else:
        inv_u = 1.0 / s_count
        for s in range(s_count):
            f0[s] = inv_u

    for k in range(1, k_len):
        f_prev = fwd[k - 1]
        tk = trans[k]
        assert tk is not None
        ek = emit[k]
        fk = fwd[k]
        total = 0.0
        for s_curr in range(s_count):
            acc = 0.0
            for s_prev in range(s_count):
                fp = f_prev[s_prev]
                if fp != 0.0:
                    acc += fp * tk[s_prev][s_curr]
            val = acc * ek[s_curr]
            fk[s_curr] = val
            total += val
        if total > 0.0:
            inv_t = 1.0 / total
            for s in range(s_count):
                fk[s] *= inv_t
        else:
            inv_u = 1.0 / s_count
            for s in range(s_count):
                fk[s] = inv_u

    # Backward pass
    beta = [1.0] * s_count
    for k in range(k_len - 1, -1, -1):
        fk = fwd[k]
        g = [fk[s] * beta[s] for s in range(s_count)]
        sg = sum(g)
        if sg > 0.0:
            inv_sg = 1.0 / sg
            g = [x * inv_sg for x in g]
        off_p = sum(g[n:])
        best_b = 0
        best_c = g[0]
        for hi in range(1, n):
            if g[hi] > best_c:
                best_c = g[hi]
                best_b = hi
        if off_p > best_c:
            best_c = off_p
            best_b = n
        hole_res = (holes[best_b] if best_b < n else NO_HOLE) if best_c >= sure else UNCERTAIN_HOLE
        out[loc_idx[k]] = (hole_res, round(best_c, 3))
        if k > 0:
            tk = trans[k]
            assert tk is not None
            ek = emit[k]
            eb = [ek[s] * beta[s] for s in range(s_count)]
            new_beta = [0.0] * s_count
            sb = 0.0
            for s_prev in range(s_count):
                row = tk[s_prev]
                acc = 0.0
                for s_curr in range(s_count):
                    rv = row[s_curr]
                    if rv != 0.0:
                        acc += rv * eb[s_curr]
                new_beta[s_prev] = acc
                sb += acc
            if sb > 0.0:
                inv_sb = 1.0 / sb
                beta = [x * inv_sb for x in new_beta]
            else:
                beta = [1.0] * s_count

    guarded: set[int] = set()
    if enable_drift_guard:
        out, guarded = _apply_drift_guard(points, out)

    inferred = _infer_no_location_points(points, out)
    return out, inferred, guarded


def assign_holes_xy(
    points: Sequence[Mapping[str, Any]],
    routes_xy: Mapping[int, Sequence[Sequence[float]]],
    params: Mapping[str, float] | None = None,
    greens_xy: Mapping[int, Sequence[Sequence[float]]] | None = None,
    *,
    enable_drift_guard: bool = True,
) -> list[tuple[int | None, float]]:
    """平面公尺座標版方法 B 分洞介面（與 assign.py method_b 介面相容）。

    - enable_drift_guard=False：與原版 assign.py method_b 逐點完全一致。
    - enable_drift_guard=True（預設）：啟用孤立飄點防護。
    """
    out, _, _ = _run_method_b_xy(
        points,
        routes_xy,
        params=params,
        greens_xy=greens_xy,
        enable_drift_guard=enable_drift_guard,
    )
    return out


def _course_to_planar(
    course: CourseGeometry,
) -> tuple[
    LocalTangentPlane,
    dict[int, list[tuple[float, float]]],
    dict[int, list[tuple[float, float]]],
    tuple[float, float, float, float],
]:
    plane = LocalTangentPlane.from_course(course)
    routes_xy: dict[int, list[tuple[float, float]]] = {}
    greens_xy: dict[int, list[tuple[float, float]]] = {}
    min_lat = 90.0
    max_lat = -90.0
    min_lon = 180.0
    max_lon = -180.0
    for hole in course.holes:
        r_xy: list[tuple[float, float]] = []
        for lat, lon in hole.route:
            if lat < min_lat:
                min_lat = lat
            if lat > max_lat:
                max_lat = lat
            if lon < min_lon:
                min_lon = lon
            if lon > max_lon:
                max_lon = lon
            r_xy.append(plane.to_xy(lat, lon))
        routes_xy[hole.hole_number] = r_xy
        if hole.greens:
            g_xy: list[tuple[float, float]] = []
            for lat, lon in hole.greens:
                if lat < min_lat:
                    min_lat = lat
                if lat > max_lat:
                    max_lat = lat
                if lon < min_lon:
                    min_lon = lon
                if lon > max_lon:
                    max_lon = lon
                g_xy.append(plane.to_xy(lat, lon))
            greens_xy[hole.hole_number] = g_xy
    return plane, routes_xy, greens_xy, (min_lat, max_lat, min_lon, max_lon)


def match_course(
    points: Sequence[ShotPoint],
    courses: Sequence[CourseGeometry],
    *,
    match_radius_m: float = COURSE_MATCH_RADIUS_M,
) -> CourseMatchResult:
    """依未隱藏且有座標之點位比對已知球場；不在任何已知球場附近時回傳 course=None。"""
    located = [
        (p.lat, p.lon)
        for p in points
        if not p.is_hidden and p.lat is not None and p.lon is not None
    ]
    k_len = len(located)
    if k_len == 0 or not courses:
        return CourseMatchResult(course=None, matched_points=0, located_points=k_len, mean_distance_m=None)

    min_required = 1 if k_len <= 2 else max(2, math.ceil(0.25 * k_len))

    best_course: CourseGeometry | None = None
    best_matched = 0
    best_mean_dist = float("inf")

    for course in sorted(courses, key=lambda c: c.course_id):
        if not course.holes:
            continue
        plane, routes_xy, greens_xy, (min_lat, max_lat, min_lon, max_lon) = _course_to_planar(course)
        # 快速粗篩：完全不在 ±0.1° 外框內的點直接略過
        near_pts_xy: list[tuple[float, float]] = []
        for lat, lon in located:
            if (min_lat - COURSE_COARSE_MARGIN_DEG) <= lat <= (max_lat + COURSE_COARSE_MARGIN_DEG):
                dlon = abs(((lon - plane.lon0 + 180.0) % 360.0) - 180.0)
                span_lon = max(abs(max_lon - plane.lon0), abs(plane.lon0 - min_lon)) + COURSE_COARSE_MARGIN_DEG
                if dlon <= span_lon:
                    near_pts_xy.append(plane.to_xy(lat, lon))
        if len(near_pts_xy) < min_required:
            continue

        min_dists = [float("inf")] * len(near_pts_xy)
        for hole_num in routes_xy:
            d_h, _ = project_hole_xy(near_pts_xy, hole_num, routes_xy, greens_xy or None)
            for idx, d in enumerate(d_h):
                if d < min_dists[idx]:
                    min_dists[idx] = d

        matched_dists = [d for d in min_dists if d <= match_radius_m]
        matched_count = len(matched_dists)
        if matched_count < min_required:
            continue
        mean_dist = sum(matched_dists) / matched_count
        if (
            matched_count > best_matched
            or (matched_count == best_matched and mean_dist < best_mean_dist)
        ):
            best_course = course
            best_matched = matched_count
            best_mean_dist = mean_dist

    if best_course is None:
        return CourseMatchResult(course=None, matched_points=0, located_points=k_len, mean_distance_m=None)
    return CourseMatchResult(
        course=best_course,
        matched_points=best_matched,
        located_points=k_len,
        mean_distance_m=round(best_mean_dist, 2),
    )


def assign_round_holes(
    points: Sequence[ShotPoint],
    course: CourseGeometry | None,
    *,
    params: Mapping[str, float] | None = None,
    enable_drift_guard: bool = True,
) -> list[HoleAssignmentResult]:
    """對單場球局（已依時間排序）執行自動分洞。

    - 已隱藏點位不參與分洞，直接回傳 status='hidden'。
    - 沒有匹配到已知球場（course is None）時不硬分洞，未隱藏點一律回傳 status='uncertain'。
    - 有定位點以拖曳後有效座標（lat, lon）投影至球場平面座標分洞；無定位點絕不編造座標。
    """
    results: list[HoleAssignmentResult | None] = [None] * len(points)
    visible_indices: list[int] = []
    for idx, pt in enumerate(points):
        if pt.is_hidden:
            results[idx] = HoleAssignmentResult(
                event_id=pt.event_id,
                hole=UNCERTAIN_HOLE,
                confidence=0.0,
                status="hidden",
            )
        else:
            visible_indices.append(idx)

    if course is None or not course.holes:
        for idx in visible_indices:
            pt = points[idx]
            results[idx] = HoleAssignmentResult(
                event_id=pt.event_id,
                hole=UNCERTAIN_HOLE,
                confidence=0.0,
                status="uncertain",
            )
        return [r for r in results if r is not None]

    plane, routes_xy, greens_xy, _ = _course_to_planar(course)
    xy_points: list[dict[str, Any]] = []
    for idx in visible_indices:
        pt = points[idx]
        if pt.lat is not None and pt.lon is not None:
            xy_points.append({"xy": plane.to_xy(pt.lat, pt.lon)})
        else:
            xy_points.append({"xy": None})

    raw_out, inferred_set, guarded_set = _run_method_b_xy(
        xy_points,
        routes_xy,
        params=params,
        greens_xy=greens_xy or None,
        enable_drift_guard=enable_drift_guard,
    )

    for v_pos, orig_idx in enumerate(visible_indices):
        pt = points[orig_idx]
        hole_val, conf = raw_out[v_pos]
        if hole_val is None:
            status = "uncertain"
        elif hole_val == NO_HOLE:
            status = "off_course"
        else:
            status = "assigned"
        results[orig_idx] = HoleAssignmentResult(
            event_id=pt.event_id,
            hole=hole_val,
            confidence=conf,
            status=status,
            inferred_without_location=(v_pos in inferred_set),
            drift_guarded=(v_pos in guarded_set),
        )

    return [r for r in results if r is not None]


def parse_course_geometry(data: Mapping[str, Any]) -> CourseGeometry:
    """將單座球場 JSON 物件解析並驗證為 CourseGeometry。"""
    course_id = str(data["course_id"]).strip()
    name = str(data["name"]).strip()
    if not course_id or not name:
        raise ValueError("course_id and name must be non-empty")
    raw_holes = data["holes"]
    if len(raw_holes) not in (9, 18):
        raise ValueError("course must contain 9 or 18 holes")

    holes: list[HoleGeometry] = []
    seen_nums: set[int] = set()
    for item in raw_holes:
        hole_num = int(item["hole"])
        par = int(item["par"])
        if hole_num < 1 or hole_num > 18 or hole_num in seen_nums:
            raise ValueError(f"invalid or duplicate hole number: {hole_num}")
        if par < 3 or par > 6:
            raise ValueError(f"invalid par {par} for hole {hole_num}")
        seen_nums.add(hole_num)
        raw_route = item["route"]
        if len(raw_route) < 2:
            raise ValueError(f"hole {hole_num} route must have at least 2 points")
        route = tuple((float(p[0]), float(p[1])) for p in raw_route)
        raw_greens = item.get("greens") or []
        if not (1 <= len(raw_greens) <= 2):
            raise ValueError(f"hole {hole_num} must have 1 or 2 greens")
        greens = tuple((float(g["lat"]), float(g["lon"])) for g in raw_greens)
        conf = str(item.get("confidence", data.get("confidence", "medium")))
        holes.append(
            HoleGeometry(
                hole_number=hole_num,
                par=par,
                route=route,
                greens=greens,
                confidence=conf,
            )
        )

    expected = {tuple(range(1, 10)), tuple(range(10, 19)), tuple(range(1, 19))}
    if tuple(sorted(seen_nums)) not in expected:
        raise ValueError("hole numbers must be 1..9, 10..18, or 1..18")

    holes.sort(key=lambda h: h.hole_number)
    return CourseGeometry(
        course_id=course_id,
        name=name,
        holes=tuple(holes),
        source=str(data.get("source", "")),
        confidence=str(data.get("confidence", "medium")),
    )
