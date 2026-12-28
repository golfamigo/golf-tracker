"""球桿距離與賽後分析（純計算，不讀寫資料庫）。

輸入是 compute_round_scorecard 的結果（已套用隱藏、移動、人工改洞），
球道／果嶺判定另需球道圖外框。GPS 只有數公尺精度，推桿距離一律不統計。
"""

from __future__ import annotations

from statistics import median
from typing import Any, Mapping, Sequence

from hole_assigner import LocalTangentPlane
from map_store import meters_to_display_yards, spherical_distance_meters
from tags_store import penalty_info

# 定位誤差超過這個值不拿來算距離（要與 frontend/lib/location.mjs 一致）
MAX_ACCURACY_M = 15.0
MIN_SIDE_DISTANCE_YD = 50
SIDE_MARGIN_YD = 10
AIM_AHEAD_M = 30.0
# 雙果嶺：落點離某個果嶺中心在此距離內，就以那個果嶺為目標
REACHED_GREEN_YD = 40
FAIRWAY_KINDS = frozenset({"fairway"})
GREEN_KINDS = frozenset({"green", "green2"})


def hole_events(scorecard: Mapping[str, Any]) -> list[tuple[dict[str, Any], list[dict[str, Any]]]]:
    by_id = {e["id"]: e for e in scorecard["events"]}
    return [
        (hole, [by_id[i] for i in hole["event_ids"] if i in by_id])
        for hole in scorecard["holes"]
    ]


def located(event: Mapping[str, Any]) -> bool:
    accuracy = event.get("accuracy_m")
    return (
        event.get("current_lat") is not None
        and event.get("current_lon") is not None
        and (accuracy is None or accuracy <= MAX_ACCURACY_M)
    )


def _turn_point(
    route: list[tuple[float, float]], start: tuple[float, float]
) -> tuple[float, float] | None:
    """路線上位於擊球點前方的下一個轉折點（不含起點與終點）。"""
    # 擊球點投影到路線上的累積距離
    best_d, best_along, travelled = float("inf"), 0.0, 0.0
    cumulative = [0.0]
    for (ax, ay), (bx, by) in zip(route, route[1:]):
        vx, vy = bx - ax, by - ay
        length2 = vx * vx + vy * vy
        t = 0.0 if length2 == 0 else max(0.0, min(1.0, ((start[0] - ax) * vx + (start[1] - ay) * vy) / length2))
        d = ((start[0] - ax - t * vx) ** 2 + (start[1] - ay - t * vy) ** 2) ** 0.5
        length = length2**0.5
        if d < best_d:
            best_d, best_along = d, travelled + t * length
        travelled += length
        cumulative.append(travelled)

    for index in range(1, len(route) - 1):
        if cumulative[index] > best_along + AIM_AHEAD_M:
            return route[index]
    return None


def _aim_points(
    hole: Mapping[str, Any],
    plane: LocalTangentPlane,
    start: tuple[float, float],
    landing: tuple[float, float],
) -> list[tuple[float, float]]:
    """可能的瞄準點。雙果嶺且球沒打到果嶺附近時，兩個果嶺都算。"""
    route = [plane.to_xy(lat, lon) for lat, lon in (hole.get("route") or [])]
    greens = [plane.to_xy(g["lat"], g["lon"]) for g in (hole.get("greens") or [])]
    if len(greens) > 1:
        def gap(green: tuple[float, float]) -> float:
            return ((green[0] - landing[0]) ** 2 + (green[1] - landing[1]) ** 2) ** 0.5

        nearest = min(greens, key=gap)
        if meters_to_display_yards(gap(nearest)) <= REACHED_GREEN_YD:
            return [nearest]
    if len(route) >= 2:
        turn = _turn_point(route, start)
        if turn is not None:
            return [turn]
    if greens:
        return greens
    return [route[-1]] if len(route) >= 2 else []


def side_offset_yards(
    hole: Mapping[str, Any], start: tuple[float, float], end: tuple[float, float]
) -> int | None:
    """落點相對瞄準線的橫向偏移（碼）；正值偏右，負值偏左。"""
    if not hole.get("route") and not hole.get("greens"):
        return None
    plane = LocalTangentPlane.from_origin(start[0], start[1])
    origin = plane.to_xy(*start)
    lx, ly = plane.to_xy(*end)
    offsets = []
    for aim in _aim_points(hole, plane, origin, (lx, ly)):
        ax, ay = aim[0] - origin[0], aim[1] - origin[1]
        length = (ax * ax + ay * ay) ** 0.5
        if length < 1.0:
            continue
        # 以 x 向東、y 向北：叉積為負代表落在瞄準線右側
        offsets.append(-(ax * (ly - origin[1]) - ay * (lx - origin[0])) / length)
    if not offsets:
        return None
    # 落在兩條瞄準線中間，不算偏
    if len(offsets) > 1 and min(offsets) <= 0 <= max(offsets):
        return 0
    right_m = min(offsets, key=abs)
    yards = meters_to_display_yards(abs(right_m))
    return yards if right_m >= 0 else -yards


def club_shots(scorecard: Mapping[str, Any]) -> list[dict[str, Any]]:
    """可用來統計距離的擊球：同洞下一筆也有定位、下一筆不是罰桿、非推桿。"""
    switched = {
        s["target_event_id"]
        for s in scorecard.get("pending_suggestions", [])
        if s["suggestion_type"] in ("club_switch", "provisional_merge")
    }
    shots: list[dict[str, Any]] = []
    for hole, events in hole_events(scorecard):
        for current, following in zip(events, events[1:]):
            if (
                current["tag_kind"] != "club"
                or current["club_category"] == "putter"
                or following["tag_kind"] != "club"
                or current["id"] in switched
                or not located(current)
                or not located(following)
            ):
                continue
            start = (current["current_lat"], current["current_lon"])
            end = (following["current_lat"], following["current_lon"])
            yards = meters_to_display_yards(spherical_distance_meters(*start, *end))
            if yards <= 0:
                continue
            shots.append(
                {
                    "event_id": current["id"],
                    "hole_number": hole["hole_number"],
                    "club_code": current["club_code"],
                    "club_name": current["tag_name"] or current["club_code"],
                    "club_category": current["club_category"],
                    "yards": yards,
                    "side_yards": side_offset_yards(hole, start, end)
                    if yards >= MIN_SIDE_DISTANCE_YD
                    else None,
                }
            )
    return shots


def summarize_clubs(scorecards: Sequence[Mapping[str, Any]]) -> dict[str, Any]:
    grouped: dict[str, list[dict[str, Any]]] = {}
    rounds_used = 0
    for scorecard in scorecards:
        shots = club_shots(scorecard)
        rounds_used += 1 if shots else 0
        for shot in shots:
            grouped.setdefault(shot["club_name"], []).append(shot)

    clubs = []
    for name, shots in grouped.items():
        distances = [s["yards"] for s in shots]
        sides = [s["side_yards"] for s in shots if s["side_yards"] is not None]
        clubs.append(
            {
                "club_name": name,
                "club_code": shots[-1]["club_code"],
                "club_category": shots[-1]["club_category"],
                "shot_count": len(shots),
                "median_yards": round(median(distances)),
                "min_yards": min(distances),
                "max_yards": max(distances),
                "side_count": len(sides),
                "left_count": sum(1 for s in sides if s < -SIDE_MARGIN_YD),
                "right_count": sum(1 for s in sides if s > SIDE_MARGIN_YD),
                "median_side_yards": round(median(sides)) if sides else None,
            }
        )
    clubs.sort(key=lambda c: (-c["median_yards"], c["club_name"]))
    return {"clubs": clubs, "rounds_used": rounds_used}


def point_in_polygon(lat: float, lon: float, points: Sequence[Sequence[float]]) -> bool:
    inside = False
    previous = points[-1]
    for current in points:
        y1, x1 = previous
        y2, x2 = current
        if (y1 > lat) != (y2 > lat) and lon < (x2 - x1) * (lat - y1) / (y2 - y1) + x1:
            inside = not inside
        previous = current
    return inside


def _shapes(outlines: Sequence[Mapping[str, Any]], hole: int, kinds: frozenset[str]):
    return [o["points"] for o in outlines if o["hole"] == hole and o["kind"] in kinds]


def _inside_any(event: Mapping[str, Any], shapes) -> bool:
    return any(
        point_in_polygon(event["current_lat"], event["current_lon"], s) for s in shapes
    )


def _fairway_result(hole, events, outlines) -> dict[str, Any] | None:
    """四、五桿洞的開球是否在球道；資料不足回傳 None。"""
    if hole["par"] is None or hole["par"] < 4 or len(events) < 2:
        return None
    tee_shot, landing = events[0], events[1]
    shapes = _shapes(outlines, hole["hole_number"], FAIRWAY_KINDS)
    if tee_shot["tag_kind"] != "club" or not shapes:
        return None
    if landing["tag_kind"] == "penalty":
        return {"hit": False, "side": None}
    if not located(tee_shot) or not located(landing):
        return None
    if _inside_any(landing, shapes):
        return {"hit": True, "side": None}
    offset = side_offset_yards(
        hole,
        (tee_shot["current_lat"], tee_shot["current_lon"]),
        (landing["current_lat"], landing["current_lon"]),
    )
    side = None if offset is None or offset == 0 else ("right" if offset > 0 else "left")
    return {"hit": False, "side": side}


def _green_in_regulation(hole, events, outlines) -> bool | None:
    """標準桿減 2 桿內上果嶺；有手動加減桿或缺定位時不判定。"""
    if hole["par"] is None or not events or hole.get("has_manual_adjustment"):
        return None
    allowed = hole["par"] - 2
    used = 0
    for event in events:
        if event["tag_kind"] == "club" and event["club_category"] == "putter":
            return used <= allowed
        used += penalty_info(event["tag_uid"])[1] if event["tag_kind"] == "penalty" else 1
    # 沒有推桿紀錄：看用完 allowed 桿之後球在哪裡；紀錄不足就不判定
    if len(events) <= allowed:
        return None
    if any(e["tag_kind"] == "penalty" for e in events[: allowed + 1]):
        return False
    lie = events[allowed]
    shapes = _shapes(outlines, hole["hole_number"], GREEN_KINDS)
    if not shapes or not located(lie):
        return None
    return _inside_any(lie, shapes)


def analyze_round(
    scorecard: Mapping[str, Any], outlines: Sequence[Mapping[str, Any]]
) -> dict[str, Any]:
    holes_out = []
    penalty_types = {"water": 0, "ob": 0, "lost": 0, "hazard": 0, "other": 0}
    for hole, events in hole_events(scorecard):
        if hole["strokes"] is None:
            continue
        for event in events:
            if event["tag_kind"] == "penalty":
                penalty_types[penalty_info(event["tag_uid"])[0]] += 1
        holes_out.append(
            {
                "hole_number": hole["hole_number"],
                "par": hole["par"],
                "strokes": hole["strokes"],
                "to_par": hole["to_par"],
                "putts": hole["putts"],
                "penalties": hole["penalty_strokes"],
                "fairway": _fairway_result(hole, events, outlines),
                "gir": _green_in_regulation(hole, events, outlines),
            }
        )

    fairways = [h["fairway"] for h in holes_out if h["fairway"] is not None]
    girs = [h["gir"] for h in holes_out if h["gir"] is not None]
    over = sorted(
        (h for h in holes_out if h["to_par"] is not None and h["to_par"] > 0),
        key=lambda h: (-h["to_par"], h["hole_number"]),
    )
    return {
        "round_id": scorecard["round_id"],
        "holes": holes_out,
        "fairway": {
            "hit": sum(1 for f in fairways if f["hit"]),
            "total": len(fairways),
            "miss_left": sum(1 for f in fairways if f["side"] == "left"),
            "miss_right": sum(1 for f in fairways if f["side"] == "right"),
        },
        "gir": {"hit": sum(1 for g in girs if g), "total": len(girs)},
        "putts": sum(h["putts"] or 0 for h in holes_out),
        "three_putt_holes": [h["hole_number"] for h in holes_out if (h["putts"] or 0) >= 3],
        "penalties": sum(h["penalties"] for h in holes_out),
        "penalty_types": penalty_types,
        "worst_holes": [
            {"hole_number": h["hole_number"], "to_par": h["to_par"]} for h in over[:3]
        ],
        "shots": club_shots(scorecard),
    }
