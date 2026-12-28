"""第 5 步自動分洞、球局切分、成績卡計算與 Append-Only 寫入層。

規格依據：
- docs/CR-STEP5-CONTRACTS.md
- shared/web_api_contract.json v1.3
- AGENTS.md 紅線 1（raw_events 與新表皆 Append-Only）與紅線 3（暫定球合併白名單）
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
import json
import re
from typing import Any, Sequence

from sqlalchemy import bindparam, text
from sqlalchemy.engine import Connection

from hole_assigner import (
    CourseGeometry,
    HoleAssignmentResult,
    ShotPoint,
    assign_round_holes,
    match_course,
    parse_course_geometry,
)
from map_store import (
    parse_event_id,
    spherical_distance_meters,
)
from local_time import tz, tz_name
from osm_courses import shadowed_public_ids
from tags_store import button_binding, penalty_info
from validation import MAX_SAFE_INT, classify_device_source, format_utc_time

SESSION_GAP_SECONDS = 10_800
MAX_SCORECARD_REQUEST_BYTES = 4096

CLUB_SWITCH_MAX_SECONDS = 120
CLUB_SWITCH_MAX_METERS = 15.0

PROVISIONAL_MAX_SECONDS = 900
PROVISIONAL_MAX_METERS = 15.0
PROVISIONAL_MAX_TEE_METERS = 80.0
PROVISIONAL_TEE_RATIO = 0.35
PROVISIONAL_ALLOWED_CATEGORIES = frozenset({"wood", "hybrid", "iron"})

UNKNOWN_COURSE_MESSAGE = "沒有這座球場的資料"

_ROUND_ID_RE = re.compile(r"\Ae([1-9][0-9]*)\Z")
_COURSE_ID_RE = re.compile(r"\A[a-z0-9][a-z0-9_-]{0,63}\Z")
_SUGGESTION_TYPES = frozenset({"club_switch", "provisional_merge"})
_SUGGESTION_ACTIONS = frozenset({"accept", "reject", "reset"})
_OVERRIDE_ACTIONS = frozenset({"set", "reset"})
_STROKE_ACTIONS = frozenset({"set", "reset"})


class ScorecardValidationError(ValueError):
    """Raised when path params, query params, or request payload are invalid (HTTP 400)."""


class ScorecardNotFoundError(LookupError):
    """Raised when the referenced round or event does not exist (HTTP 404)."""


class ScorecardConflictError(Exception):
    """Raised when an operation violates domain state constraints (HTTP 409)."""


@dataclass(frozen=True)
class LoadedCourse:
    course_id: str
    name: str
    hole_count: int
    source: str
    attribution: str
    confidence: str
    geometry: CourseGeometry
    raw_holes: dict[int, dict[str, Any]]
    route_lengths_m: dict[int, float]


@dataclass(frozen=True)
class ParsedHoleOverrideRequest:
    event_id: int
    action: str  # "set" | "reset"
    hole_number: int | None


@dataclass(frozen=True)
class ParsedHoleStrokesRequest:
    round_event_id: int
    hole_number: int
    action: str  # "set" | "reset"
    manual_delta: int | None


@dataclass(frozen=True)
class ParsedSuggestionResolveRequest:
    suggestion_type: str  # "club_switch" | "provisional_merge"
    target_event_id: int
    paired_event_id: int
    action: str  # "accept" | "reject" | "reset"


def parse_course_id(raw_course_id: Any) -> str:
    if not isinstance(raw_course_id, str):
        raise ScorecardValidationError("course_id must be a string")
    if not _COURSE_ID_RE.match(raw_course_id):
        raise ScorecardValidationError("invalid course_id")
    return raw_course_id


def parse_round_id(raw_round_id: Any) -> int:
    if not isinstance(raw_round_id, str):
        raise ScorecardValidationError("round_id must be a string")
    m = _ROUND_ID_RE.match(raw_round_id)
    if not m:
        raise ScorecardValidationError("round_id must match e<event_id>")
    event_id = int(m.group(1))
    if event_id < 1 or event_id > MAX_SAFE_INT:
        raise ScorecardValidationError("round_id out of range")
    return event_id


def _parse_int_in_range(value: Any, name: str, min_val: int, max_val: int) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        raise ScorecardValidationError(f"{name} must be an integer")
    if value < min_val or value > max_val:
        raise ScorecardValidationError(f"{name} out of range")
    return value


def parse_hole_number_path(raw_hole: Any) -> int:
    if isinstance(raw_hole, bool):
        raise ScorecardValidationError("hole_number must be an integer 1..18")
    if isinstance(raw_hole, int):
        num = raw_hole
    elif isinstance(raw_hole, str):
        if not (raw_hole.isascii() and raw_hole.isdigit()):
            raise ScorecardValidationError("hole_number must be an integer 1..18")
        num = int(raw_hole)
    else:
        raise ScorecardValidationError("hole_number must be an integer 1..18")
    if num < 1 or num > 18:
        raise ScorecardValidationError("hole_number must be 1..18")
    return num


def parse_hole_override_payload(raw_event_id: Any, payload: Any) -> ParsedHoleOverrideRequest:
    try:
        event_id = parse_event_id(raw_event_id)
    except ValueError as exc:
        raise ScorecardValidationError(str(exc)) from exc

    if not isinstance(payload, dict):
        raise ScorecardValidationError("request body must be a JSON object")
    action = payload.get("action")
    if not isinstance(action, str) or action not in _OVERRIDE_ACTIONS:
        raise ScorecardValidationError("invalid action")

    keys = set(payload.keys())
    if action == "set":
        if keys != {"action", "hole_number"}:
            raise ScorecardValidationError("set requires exact fields action, hole_number")
        hole_num = _parse_int_in_range(payload["hole_number"], "hole_number", 0, 18)
        return ParsedHoleOverrideRequest(event_id=event_id, action="set", hole_number=hole_num)

    if not keys.issubset({"action", "hole_number"}):
        raise ScorecardValidationError("unexpected fields in reset request")
    if payload.get("hole_number") is not None:
        raise ScorecardValidationError("hole_number must be null for reset")
    return ParsedHoleOverrideRequest(event_id=event_id, action="reset", hole_number=None)


def parse_hole_strokes_payload(
    raw_round_id: Any,
    raw_hole_number: Any,
    payload: Any,
) -> ParsedHoleStrokesRequest:
    round_event_id = parse_round_id(raw_round_id)
    hole_number = parse_hole_number_path(raw_hole_number)

    if not isinstance(payload, dict):
        raise ScorecardValidationError("request body must be a JSON object")
    action = payload.get("action")
    if not isinstance(action, str) or action not in _STROKE_ACTIONS:
        raise ScorecardValidationError("invalid action")

    keys = set(payload.keys())
    if action == "set":
        if keys != {"action", "manual_delta"}:
            raise ScorecardValidationError("set requires exact fields action, manual_delta")
        delta = _parse_int_in_range(payload["manual_delta"], "manual_delta", -10, 20)
        if delta == 0:
            raise ScorecardValidationError("manual_delta cannot be 0 for set")
        return ParsedHoleStrokesRequest(
            round_event_id=round_event_id,
            hole_number=hole_number,
            action="set",
            manual_delta=delta,
        )

    if not keys.issubset({"action", "manual_delta"}):
        raise ScorecardValidationError("unexpected fields in reset request")
    if payload.get("manual_delta") is not None:
        raise ScorecardValidationError("manual_delta must be null for reset")
    return ParsedHoleStrokesRequest(
        round_event_id=round_event_id,
        hole_number=hole_number,
        action="reset",
        manual_delta=None,
    )


def parse_suggestion_resolve_payload(payload: Any) -> ParsedSuggestionResolveRequest:
    if not isinstance(payload, dict):
        raise ScorecardValidationError("request body must be a JSON object")
    if set(payload.keys()) != {"suggestion_type", "target_event_id", "paired_event_id", "action"}:
        raise ScorecardValidationError("invalid suggestion resolve payload fields")

    s_type = payload["suggestion_type"]
    if not isinstance(s_type, str) or s_type not in _SUGGESTION_TYPES:
        raise ScorecardValidationError("invalid suggestion_type")
    action = payload["action"]
    if not isinstance(action, str) or action not in _SUGGESTION_ACTIONS:
        raise ScorecardValidationError("invalid action")

    target_id = _parse_int_in_range(payload["target_event_id"], "target_event_id", 1, MAX_SAFE_INT)
    paired_id = _parse_int_in_range(payload["paired_event_id"], "paired_event_id", 1, MAX_SAFE_INT)

    return ParsedSuggestionResolveRequest(
        suggestion_type=s_type,
        target_event_id=target_id,
        paired_event_id=paired_id,
        action=action,
    )


def _route_length_meters(route: Sequence[Sequence[float]]) -> float:
    total = 0.0
    for pt_a, pt_b in zip(route, route[1:]):
        total += spherical_distance_meters(
            float(pt_a[0]), float(pt_a[1]), float(pt_b[0]), float(pt_b[1])
        )
    return total


def build_loaded_course(course_dict: dict[str, Any]) -> LoadedCourse:
    geom = parse_course_geometry(course_dict)
    raw_holes: dict[int, dict[str, Any]] = {}
    route_lengths: dict[int, float] = {}
    for item in course_dict["holes"]:
        h_num = int(item["hole"])
        route = [[float(p[0]), float(p[1])] for p in item["route"]]
        greens = [
            {
                "label": str(g["label"]),
                "lat": float(g["lat"]),
                "lon": float(g["lon"]),
            }
            for g in item.get("greens", [])
        ]
        raw_holes[h_num] = {
            "par": int(item["par"]),
            "route": route,
            "greens": greens,
        }
        route_lengths[h_num] = _route_length_meters(route)

    return LoadedCourse(
        course_id=str(course_dict["course_id"]),
        name=str(course_dict["name"]),
        hole_count=int(course_dict["hole_count"]),
        source=str(course_dict["source"]),
        attribution=str(course_dict["attribution"]),
        confidence=str(course_dict["confidence"]),
        geometry=geom,
        raw_holes=raw_holes,
        route_lengths_m=route_lengths,
    )


def split_events_into_rounds(
    timed_events: Sequence[dict[str, Any]],
    *,
    gap_seconds: int = SESSION_GAP_SECONDS,
) -> list[list[dict[str, Any]]]:
    """依 (utc_time ASC, id ASC) 排序並以嚴格大於 gap_seconds 切分球局。"""
    if not timed_events:
        return []
    ordered = sorted(timed_events, key=lambda e: (e["_utc_dt"], e["id"]))
    rounds: list[list[dict[str, Any]]] = [[ordered[0]]]
    prev_dt: datetime = ordered[0]["_utc_dt"]
    for ev in ordered[1:]:
        curr_dt: datetime = ev["_utc_dt"]
        if (curr_dt - prev_dt).total_seconds() > gap_seconds:
            rounds.append([ev])
        else:
            rounds[-1].append(ev)
        prev_dt = curr_dt
    return rounds


def detect_repeated_holes(visible_events: Sequence[dict[str, Any]]) -> list[int]:
    """偵測同一場內重複擊球的球洞（排除單點誤分誤報）。

    規格：
    1. 僅取未隱藏、有時間且 effective_hole in 1..18 的事件，依時間順序。
    2. 連續相同洞號合併為造訪段落 (hole, count)。
    3. 僅將 count >= 2 的段落視為實質造訪。
    4. 若同一洞 h 存在兩次實質造訪 R[a]、R[b] (a < b)，且兩者間所有他洞段落滿足
       「至少 2 個不同他洞」或「他洞事件總數 >= 3 筆」，則列入 repeated_holes。
    """
    runs: list[tuple[int, int]] = []
    for ev in visible_events:
        h = ev["effective_hole"]
        if h is None or h < 1 or h > 18:
            continue
        if runs and runs[-1][0] == h:
            runs[-1] = (h, runs[-1][1] + 1)
        else:
            runs.append((h, 1))

    if len(runs) < 3:
        return []

    substantive_by_hole: dict[int, list[int]] = {}
    for idx, (h, cnt) in enumerate(runs):
        if cnt >= 2:
            substantive_by_hole.setdefault(h, []).append(idx)

    repeated: list[int] = []
    for h in sorted(substantive_by_hole):
        positions = substantive_by_hole[h]
        if len(positions) < 2:
            continue
        first_pos = positions[0]
        last_pos = positions[-1]
        other_holes: set[int] = set()
        other_events = 0
        for mid in range(first_pos + 1, last_pos):
            rh, cnt = runs[mid]
            if rh != h:
                other_holes.add(rh)
                other_events += cnt
        if len(other_holes) >= 2 or other_events >= 3:
            repeated.append(h)
    return repeated


def _compute_totals(holes: Sequence[dict[str, Any]]) -> dict[str, Any]:
    played = [h for h in holes if h["has_record"]]
    holes_played = len(played)
    pars = [h["par"] for h in holes if h["par"] is not None]
    course_par: int | None = sum(pars) if pars else None

    if holes_played == 0:
        played_par: int | None = 0 if course_par is not None else None
        return {
            "holes_played": 0,
            "strokes": None,
            "putts": None,
            "penalties": None,
            "course_par": course_par,
            "played_par": played_par,
            "to_par": None,
        }

    strokes = sum(int(h["strokes"]) for h in played)
    putts = sum(int(h["putts"]) for h in played)
    penalties = sum(int(h["penalty_strokes"]) for h in played)
    if course_par is not None and all(h["par"] is not None for h in played):
        played_par = sum(int(h["par"]) for h in played)
        to_par: int | None = strokes - played_par
    else:
        played_par = None
        to_par = None

    return {
        "holes_played": holes_played,
        "strokes": strokes,
        "putts": putts,
        "penalties": penalties,
        "course_par": course_par,
        "played_par": played_par,
        "to_par": to_par,
    }


def _suggestion_hole_number(target_ev: dict[str, Any], paired_ev: dict[str, Any]) -> int | None:
    if target_ev["is_hidden"]:
        h = paired_ev["effective_hole"]
        return h if (h is not None and 1 <= h <= 18) else None
    h = target_ev["effective_hole"]
    if h is not None and 1 <= h <= 18:
        return h
    h2 = paired_ev["effective_hole"]
    return h2 if (h2 is not None and 1 <= h2 <= 18) else None


def _pair_distance_m(ev_a: dict[str, Any], ev_b: dict[str, Any]) -> float:
    if (
        ev_a["current_lat"] is not None
        and ev_a["current_lon"] is not None
        and ev_b["current_lat"] is not None
        and ev_b["current_lon"] is not None
    ):
        return round(
            spherical_distance_meters(
                ev_a["current_lat"],
                ev_a["current_lon"],
                ev_b["current_lat"],
                ev_b["current_lon"],
            ),
            2,
        )
    return 0.0


def _club_label(ev: dict[str, Any]) -> str:
    return ev["tag_name"] or ev["club_code"] or ev["tag_uid"]


def _format_suggestion_reason(
    suggestion_type: str,
    target_ev: dict[str, Any],
    paired_ev: dict[str, Any],
    hole_number: int | None,
    distance_m: float,
    time_diff_seconds: int,
) -> str:
    if suggestion_type == "club_switch":
        return (
            f"相隔 {time_diff_seconds} 秒、距離 {distance_m:.1f} 公尺"
            f"（{_club_label(target_ev)} → {_club_label(paired_ev)}），"
            "可能是換桿，建議隱藏前一筆"
        )
    hole_prefix = f"第 {hole_number} 洞" if hole_number is not None else "該洞"
    return (
        f"{hole_prefix}開球處相隔 {time_diff_seconds} 秒、距離 {distance_m:.1f} 公尺"
        f"以同一支 {_club_label(target_ev)} 連刷且無罰桿介入，建議隱藏暫定球"
    )


def _are_different_clubs(ev_prev: dict[str, Any], ev_curr: dict[str, Any]) -> bool:
    if ev_prev["tag_uid"] == ev_curr["tag_uid"]:
        return False
    c1, c2 = ev_prev["club_code"], ev_curr["club_code"]
    if c1 and c2:
        return c1 != c2
    return ev_prev["tag_name"] != ev_curr["tag_name"]


def _are_same_club(ev_first: dict[str, Any], ev_second: dict[str, Any]) -> bool:
    if ev_first["tag_uid"] == ev_second["tag_uid"]:
        return True
    c1, c2 = ev_first["club_code"], ev_second["club_code"]
    return bool(c1 and c2 and c1 == c2)


def _sequential_holes(ordered: Sequence[dict[str, Any]]) -> dict[int, int]:
    """沒有球道圖時依記桿順序分洞：推桿之後的下一支非推桿球桿換下一洞。

    使用者手動指定洞號的紀錄會重設目前洞號；超過 18 洞不分配。
    """
    holes: dict[int, int] = {}
    current = 1
    putted = False
    for ev in ordered:
        if ev["is_hidden"] or ev["tag_kind"] not in ("club", "penalty"):
            continue
        putter = ev["tag_kind"] == "club" and ev["club_category"] == "putter"
        manual = ev["manual_hole"] if ev["is_hole_overridden"] else None
        if ev["is_hole_overridden"]:
            if manual is None or not 1 <= manual <= 18:
                continue
            current, putted = manual, putter
            continue
        if putted and ev["tag_kind"] == "club" and not putter:
            current += 1
            putted = False
        if current <= 18:
            holes[ev["id"]] = current
        putted = putted or putter
    return holes


def compute_round_scorecard(
    round_events: Sequence[dict[str, Any]],
    courses: Sequence[LoadedCourse],
    stroke_adjustments_by_hole: dict[int, int],
    latest_resolutions: dict[tuple[str, int, int], dict[str, Any]],
) -> dict[str, Any]:
    """純記憶體計算單場球局完整成績卡（可供 API、列表與測試共用）。"""
    ordered = sorted(round_events, key=lambda e: (e["_utc_dt"], e["id"]))
    canonical_event_id = ordered[0]["id"]
    round_id = f"e{canonical_event_id}"

    started_dt: datetime = ordered[0]["_utc_dt"]
    ended_dt: datetime = ordered[-1]["_utc_dt"]
    start_local_date = started_dt.astimezone(tz()).date().isoformat()
    end_local_date = ended_dt.astimezone(tz()).date().isoformat()
    spans_multiple_days = start_local_date != end_local_date

    # 1. 球場比對與自動分洞（委派給 hole_assigner.py，不改其判定結果）
    course_by_id = {c.course_id: c for c in courses}
    shot_points = [
        ShotPoint(
            event_id=ev["id"],
            lat=ev["current_lat"],
            lon=ev["current_lon"],
            is_hidden=ev["is_hidden"],
        )
        for ev in ordered
    ]
    match_res = match_course(shot_points, [c.geometry for c in courses])
    matched_course: LoadedCourse | None = (
        course_by_id[match_res.course.course_id] if match_res.course is not None else None
    )
    assignments: list[HoleAssignmentResult] = assign_round_holes(
        shot_points,
        matched_course.geometry if matched_course is not None else None,
    )

    sequential = _sequential_holes(ordered) if matched_course is None else {}

    # 2. 合併自動分洞結果與人工洞號覆寫（人工指定優先，隱藏點不歸洞）
    enriched_events: list[dict[str, Any]] = []
    event_by_id: dict[int, dict[str, Any]] = {}
    for ev, asgn in zip(ordered, assignments):
        if ev["is_hidden"]:
            auto_hole: int | None = None
            auto_status = "hidden"
            auto_conf = 0.0
            inferred_no_loc = False
            drift_guarded = False
        elif matched_course is None:
            auto_hole = sequential.get(ev["id"])
            auto_status = "unknown_course"
            auto_conf = 0.0
            inferred_no_loc = False
            drift_guarded = False
        else:
            auto_hole = asgn.hole
            auto_status = asgn.status
            auto_conf = float(asgn.confidence)
            inferred_no_loc = bool(asgn.inferred_without_location)
            drift_guarded = bool(asgn.drift_guarded)

        manual_hole: int | None = ev["manual_hole"]
        is_hole_overridden = bool(ev["is_hole_overridden"])

        if ev["is_hidden"]:
            effective_hole: int | None = None
        elif is_hole_overridden:
            effective_hole = manual_hole
        else:
            effective_hole = auto_hole

        counts_as_stroke = (
            not ev["is_hidden"]
            and effective_hole is not None
            and 1 <= effective_hole <= 18
            and ev["tag_kind"] in ("club", "penalty")
        )

        item = {
            "id": ev["id"],
            "device_id": ev["device_id"],
            "source": ev["source"],
            "boot_id": ev["boot_id"],
            "seq": ev["seq"],
            "received_at": ev["received_at"],
            "utc_time": ev["utc_time"],
            "tag_uid": ev["tag_uid"],
            "tag_name": ev["tag_name"],
            "tag_kind": ev["tag_kind"],
            "club_code": ev["club_code"],
            "club_category": ev["club_category"],
            "tag_disabled": ev["tag_disabled"],
            "original_lat": ev["original_lat"],
            "original_lon": ev["original_lon"],
            "current_lat": ev["current_lat"],
            "current_lon": ev["current_lon"],
            "has_location": ev["has_location"],
            "is_moved": ev["is_moved"],
            "is_hidden": ev["is_hidden"],
            "accuracy_m": ev["accuracy_m"],
            "hdop": ev["hdop"],
            "position_updated_at": ev["position_updated_at"],
            "visibility_updated_at": ev["visibility_updated_at"],
            "auto_hole": auto_hole,
            "auto_status": auto_status,
            "auto_confidence": auto_conf,
            "inferred_without_location": inferred_no_loc,
            "drift_guarded": drift_guarded,
            "manual_hole": manual_hole,
            "is_hole_overridden": is_hole_overridden,
            "effective_hole": effective_hole,
            "counts_as_stroke": counts_as_stroke,
            "hole_override_updated_at": ev["hole_override_updated_at"],
            "_utc_dt": ev["_utc_dt"],
        }
        enriched_events.append(item)
        event_by_id[item["id"]] = item

    # 3. 逐洞計算桿數、推桿、罰桿與手動加減桿
    visible_events = [e for e in enriched_events if not e["is_hidden"]]
    events_by_hole: dict[int, list[dict[str, Any]]] = {}
    for ev in visible_events:
        eh = ev["effective_hole"]
        if eh is not None and 1 <= eh <= 18:
            events_by_hole.setdefault(eh, []).append(ev)

    if matched_course is not None:
        hole_numbers_set = set(matched_course.raw_holes.keys())
        hole_numbers_set.update(events_by_hole.keys())
        hole_numbers = sorted(hole_numbers_set)
    else:
        hole_numbers = list(range(1, 19))

    holes_out: list[dict[str, Any]] = []
    invalid_stroke_holes: list[int] = []
    missing_holes: list[int] = []
    course_hole_set = set(matched_course.raw_holes.keys()) if matched_course is not None else set()

    for h_num in hole_numbers:
        h_events = events_by_hole.get(h_num, [])
        club_strokes = sum(1 for e in h_events if e["tag_kind"] == "club")
        putts_raw = sum(
            1 for e in h_events if e["tag_kind"] == "club" and e["club_category"] == "putter"
        )
        penalty_strokes = sum(
            penalty_info(e["tag_uid"])[1] for e in h_events if e["tag_kind"] == "penalty"
        )
        raw_strokes = club_strokes + penalty_strokes

        manual_delta = int(stroke_adjustments_by_hole.get(h_num, 0))
        has_manual_adjustment = manual_delta != 0

        raw_hole_geom = (
            matched_course.raw_holes.get(h_num) if matched_course is not None else None
        )
        par = raw_hole_geom["par"] if raw_hole_geom is not None else None
        route = raw_hole_geom["route"] if raw_hole_geom is not None else None
        greens = raw_hole_geom["greens"] if raw_hole_geom is not None else []

        total_calc = raw_strokes + manual_delta
        if raw_strokes == 0 and manual_delta == 0:
            has_record = False
            strokes: int | None = None
            putts: int | None = None
            to_par: int | None = None
        elif total_calc >= 1:
            has_record = True
            strokes = total_calc
            putts = putts_raw
            to_par = (strokes - par) if par is not None else None
        else:
            has_record = False
            strokes = None
            putts = None
            to_par = None
            invalid_stroke_holes.append(h_num)

        if matched_course is not None and h_num in course_hole_set and not has_record:
            missing_holes.append(h_num)

        holes_out.append(
            {
                "hole_number": h_num,
                "par": par,
                "route": route,
                "greens": greens,
                "has_record": has_record,
                "strokes": strokes,
                "club_strokes": club_strokes,
                "penalty_strokes": penalty_strokes,
                "putts": putts,
                "manual_delta": manual_delta,
                "has_manual_adjustment": has_manual_adjustment,
                "to_par": to_par,
                "event_ids": [e["id"] for e in h_events],
            }
        )

    front9_holes = [h for h in holes_out if 1 <= h["hole_number"] <= 9]
    back9_holes = [h for h in holes_out if 10 <= h["hole_number"] <= 18]
    summary = {
        "front9": _compute_totals(front9_holes),
        "back9": _compute_totals(back9_holes),
        "total": _compute_totals(holes_out),
    }

    # 4. 已處理建議（直接由持久化 suggestion_resolutions 產生，重算與補傳絕不消失）
    resolved_suggestions: list[dict[str, Any]] = []
    resolved_keys: set[tuple[str, int, int]] = set()
    for key, res_row in sorted(
        latest_resolutions.items(),
        key=lambda kv: (kv[1]["id"], kv[0]),
    ):
        s_type, target_id, paired_id = key
        if target_id not in event_by_id or paired_id not in event_by_id:
            continue
        latest_action = res_row["action"]
        if latest_action not in ("accept", "reject"):
            continue
        target_ev = event_by_id[target_id]
        paired_ev = event_by_id[paired_id]
        if latest_action == "accept" and target_ev["is_hidden"]:
            eff_status = "accepted"
        else:
            # 接受後若使用者於地圖頁還原顯示，視為使用者決定保留（rejected）且不再重提
            eff_status = "rejected"

        hole_num = _suggestion_hole_number(target_ev, paired_ev)
        dist_m = _pair_distance_m(target_ev, paired_ev)
        time_diff = int(round(abs((paired_ev["_utc_dt"] - target_ev["_utc_dt"]).total_seconds())))
        resolved_suggestions.append(
            {
                "suggestion_type": s_type,
                "target_event_id": target_id,
                "paired_event_id": paired_id,
                "hole_number": hole_num,
                "status": eff_status,
                "distance_m": dist_m,
                "time_diff_seconds": time_diff,
                "reason": _format_suggestion_reason(
                    s_type, target_ev, paired_ev, hole_num, dist_m, time_diff
                ),
                "updated_at": res_row["updated_at"],
            }
        )
        resolved_keys.add(key)

    # 5. 即時偵測待確認建議（僅針對不在 resolved_keys 中的候選）
    pending_suggestions: list[dict[str, Any]] = []
    first_visible_idx_by_hole: dict[int, int] = {}
    for idx, ev in enumerate(visible_events):
        eh = ev["effective_hole"]
        if eh is not None and 1 <= eh <= 18 and eh not in first_visible_idx_by_hole:
            first_visible_idx_by_hole[eh] = idx

    for idx in range(len(visible_events) - 1):
        ev_a = visible_events[idx]
        ev_b = visible_events[idx + 1]

        # 5a. 換桿建議（club_switch）
        if ev_a["tag_kind"] == "club" and ev_b["tag_kind"] == "club":
            dt_sec = (ev_b["_utc_dt"] - ev_a["_utc_dt"]).total_seconds()
            if (
                0.0 <= dt_sec <= CLUB_SWITCH_MAX_SECONDS
                and ev_a["current_lat"] is not None
                and ev_a["current_lon"] is not None
                and ev_b["current_lat"] is not None
                and ev_b["current_lon"] is not None
                and _are_different_clubs(ev_a, ev_b)
            ):
                eh_a, eh_b = ev_a["effective_hole"], ev_b["effective_hole"]
                same_hole_ok = (
                    not (eh_a is not None and eh_a > 0 and eh_b is not None and eh_b > 0)
                    or eh_a == eh_b
                )
                if same_hole_ok:
                    dist_m = spherical_distance_meters(
                        ev_a["current_lat"],
                        ev_a["current_lon"],
                        ev_b["current_lat"],
                        ev_b["current_lon"],
                    )
                    key = ("club_switch", ev_a["id"], ev_b["id"])
                    if dist_m <= CLUB_SWITCH_MAX_METERS and key not in resolved_keys:
                        hole_num = _suggestion_hole_number(ev_b, ev_a)
                        rounded_dist = round(dist_m, 2)
                        t_diff = int(round(dt_sec))
                        pending_suggestions.append(
                            {
                                "suggestion_type": "club_switch",
                                "target_event_id": ev_a["id"],
                                "paired_event_id": ev_b["id"],
                                "hole_number": hole_num,
                                "status": "pending",
                                "distance_m": rounded_dist,
                                "time_diff_seconds": t_diff,
                                "reason": _format_suggestion_reason(
                                    "club_switch", ev_a, ev_b, hole_num, rounded_dist, t_diff
                                ),
                                "updated_at": None,
                            }
                        )

        # 5b. 暫定球合併建議（provisional_merge，嚴守紅線 3）
        if matched_course is None:
            continue
        h = ev_a["effective_hole"]
        if (
            h is None
            or not (1 <= h <= 18)
            or ev_b["effective_hole"] != h
            or first_visible_idx_by_hole.get(h) != idx
            or h not in matched_course.raw_holes
        ):
            continue
        if idx > 0 and visible_events[idx - 1]["effective_hole"] is None:
            continue
        if (
            ev_a["current_lat"] is None
            or ev_a["current_lon"] is None
            or ev_b["current_lat"] is None
            or ev_b["current_lon"] is None
        ):
            continue
        if (
            ev_a["tag_kind"] != "club"
            or ev_b["tag_kind"] != "club"
            or ev_a["club_category"] not in PROVISIONAL_ALLOWED_CATEGORIES
            or ev_b["club_category"] not in PROVISIONAL_ALLOWED_CATEGORIES
            or not _are_same_club(ev_a, ev_b)
        ):
            continue

        dt_sec = (ev_b["_utc_dt"] - ev_a["_utc_dt"]).total_seconds()
        if not (0.0 <= dt_sec <= PROVISIONAL_MAX_SECONDS):
            continue
        dist_m = spherical_distance_meters(
            ev_a["current_lat"],
            ev_a["current_lon"],
            ev_b["current_lat"],
            ev_b["current_lon"],
        )
        if dist_m > PROVISIONAL_MAX_METERS:
            continue

        route = matched_course.raw_holes[h]["route"]
        if len(route) < 2:
            continue
        route_len_m = matched_course.route_lengths_m.get(h, 0.0)
        tee_threshold = min(PROVISIONAL_MAX_TEE_METERS, PROVISIONAL_TEE_RATIO * route_len_m)
        d_tee = spherical_distance_meters(
            ev_a["current_lat"],
            ev_a["current_lon"],
            route[0][0],
            route[0][1],
        )
        if d_tee > tee_threshold:
            continue

        # 依整場時間順序往後掃描至該洞下一筆球桿擊球，中間不得出現任何罰桿（含洞外／不確定）或未綁定
        has_clean_followup_club = False
        for j in range(idx + 2, len(visible_events)):
            ev_j = visible_events[j]
            eh_j = ev_j["effective_hole"]
            if eh_j is not None and eh_j != 0 and eh_j != h:
                break
            if ev_j["tag_kind"] == "penalty" or ev_j["tag_kind"] is None:
                has_clean_followup_club = False
                break
            if eh_j == h and ev_j["tag_kind"] == "club":
                has_clean_followup_club = True
                break

        key = ("provisional_merge", ev_b["id"], ev_a["id"])
        if has_clean_followup_club and key not in resolved_keys:
            rounded_dist = round(dist_m, 2)
            t_diff = int(round(dt_sec))
            pending_suggestions.append(
                {
                    "suggestion_type": "provisional_merge",
                    "target_event_id": ev_b["id"],
                    "paired_event_id": ev_a["id"],
                    "hole_number": h,
                    "status": "pending",
                    "distance_m": rounded_dist,
                    "time_diff_seconds": t_diff,
                    "reason": _format_suggestion_reason(
                        "provisional_merge", ev_b, ev_a, h, rounded_dist, t_diff
                    ),
                    "updated_at": None,
                }
            )

    # 6. 未綁定貼紙與暫定原因
    unbound_by_uid: dict[str, list[int]] = {}
    for ev in visible_events:
        if ev["tag_kind"] is None:
            unbound_by_uid.setdefault(ev["tag_uid"], []).append(ev["id"])
    unbound_tags = [
        {
            "tag_uid": uid,
            "event_count": len(ids),
            "event_ids": ids,
        }
        for uid, ids in sorted(unbound_by_uid.items())
    ]

    uncertain_event_ids = [ev["id"] for ev in visible_events if ev["effective_hole"] is None]
    repeated_holes = detect_repeated_holes(visible_events)

    provisional_reasons: list[dict[str, Any]] = []
    if matched_course is None:
        provisional_reasons.append(
            {
                "code": "unknown_course",
                "label": "沒有這座球場的資料，尚未自動分洞",
                "count": 1,
                "holes": [],
                "event_ids": [],
                "tag_uids": [],
            }
        )
    if repeated_holes:
        provisional_reasons.append(
            {
                "code": "repeated_holes",
                "label": f"同一場中有 {len(repeated_holes)} 洞重複擊球，桿數為多圈加總",
                "count": len(repeated_holes),
                "holes": repeated_holes,
                "event_ids": [],
                "tag_uids": [],
            }
        )
    if pending_suggestions:
        provisional_reasons.append(
            {
                "code": "pending_suggestions",
                "label": f"有 {len(pending_suggestions)} 筆換桿或暫定球建議待確認",
                "count": len(pending_suggestions),
                "holes": sorted(
                    {s["hole_number"] for s in pending_suggestions if s["hole_number"] is not None}
                ),
                "event_ids": sorted({s["target_event_id"] for s in pending_suggestions}),
                "tag_uids": [],
            }
        )
    if uncertain_event_ids:
        provisional_reasons.append(
            {
                "code": "uncertain_events",
                "label": f"有 {len(uncertain_event_ids)} 筆感應無法確定是哪一洞",
                "count": len(uncertain_event_ids),
                "holes": [],
                "event_ids": uncertain_event_ids,
                "tag_uids": [],
            }
        )
    if unbound_tags:
        all_unbound_ids = sorted(eid for item in unbound_tags for eid in item["event_ids"])
        provisional_reasons.append(
            {
                "code": "unbound_tags",
                "label": f"有 {len(unbound_tags)} 個未綁定貼紙（{len(all_unbound_ids)} 筆不計桿）",
                "count": len(unbound_tags),
                "holes": [],
                "event_ids": all_unbound_ids,
                "tag_uids": [item["tag_uid"] for item in unbound_tags],
            }
        )
    if invalid_stroke_holes:
        provisional_reasons.append(
            {
                "code": "invalid_hole_strokes",
                "label": f"有 {len(invalid_stroke_holes)} 洞手動調整後桿數不足 1 桿，暫不計入",
                "count": len(invalid_stroke_holes),
                "holes": invalid_stroke_holes,
                "event_ids": [],
                "tag_uids": [],
            }
        )
    if missing_holes:
        provisional_reasons.append(
            {
                "code": "missing_holes",
                "label": f"有 {len(missing_holes)} 洞沒有擊球紀錄",
                "count": len(missing_holes),
                "holes": missing_holes,
                "event_ids": [],
                "tag_uids": [],
            }
        )

    # 移除內部 _utc_dt 欄位
    public_events = [{k: v for k, v in e.items() if k != "_utc_dt"} for e in enriched_events]

    course_info = (
        {
            "course_id": matched_course.course_id,
            "name": matched_course.name,
            "hole_count": matched_course.hole_count,
            "source": matched_course.source,
            "attribution": matched_course.attribution,
            "confidence": matched_course.confidence,
        }
        if matched_course is not None
        else None
    )

    return {
        "round_id": round_id,
        "timezone": tz_name(),
        "session_gap_seconds": SESSION_GAP_SECONDS,
        "started_at": format_utc_time(started_dt),
        "ended_at": format_utc_time(ended_dt),
        "local_date": start_local_date,
        "spans_multiple_days": spans_multiple_days,
        "course": course_info,
        "course_status": "matched" if matched_course is not None else "unknown_course",
        "course_message": None if matched_course is not None else UNKNOWN_COURSE_MESSAGE,
        "is_provisional": len(provisional_reasons) > 0,
        "provisional_reasons": provisional_reasons,
        "summary": summary,
        "holes": holes_out,
        "events": public_events,
        "pending_suggestions": pending_suggestions,
        "resolved_suggestions": resolved_suggestions,
        "unbound_tags": unbound_tags,
    }


def scorecard_to_round_summary(scorecard: dict[str, Any]) -> dict[str, Any]:
    course = scorecard["course"]
    total = scorecard["summary"]["total"]
    events = scorecard["events"]
    visible_count = sum(1 for e in events if not e["is_hidden"])
    return {
        "round_id": scorecard["round_id"],
        "started_at": scorecard["started_at"],
        "ended_at": scorecard["ended_at"],
        "local_date": scorecard["local_date"],
        "spans_multiple_days": scorecard["spans_multiple_days"],
        "course_id": course["course_id"] if course is not None else None,
        "course_name": course["name"] if course is not None else None,
        "course_status": scorecard["course_status"],
        "course_message": scorecard["course_message"],
        "course_hole_count": course["hole_count"] if course is not None else None,
        "holes_played": total["holes_played"],
        "total_strokes": total["strokes"],
        "total_putts": total["putts"],
        "total_penalties": total["penalties"],
        "played_par": total["played_par"],
        "to_par": total["to_par"],
        "event_count": len(events),
        "visible_event_count": visible_count,
        "pending_count": len(scorecard["pending_suggestions"]),
        "is_provisional": scorecard["is_provisional"],
        "provisional_reasons": scorecard["provisional_reasons"],
    }


# ---------------------------------------------------------------------------
# SQL Queries
# ---------------------------------------------------------------------------

_ACTIVE_COURSES_SQL = text(
    """
    WITH latest_courses AS (
        SELECT DISTINCT ON (course_id)
            id,
            course_id,
            name,
            hole_count,
            source,
            attribution,
            confidence,
            course_json,
            is_active
        FROM course_revisions
        ORDER BY course_id, id DESC
    )
    SELECT
        course_id,
        name,
        hole_count,
        source,
        attribution,
        confidence,
        (course_json - 'outlines') AS course_json
    FROM latest_courses
    WHERE is_active = true
    ORDER BY course_id ASC
    """
)

_COURSE_MAPS_LIST_SQL = text(
    """
    WITH latest_courses AS (
        SELECT DISTINCT ON (course_id)
            id,
            course_id,
            name,
            hole_count,
            source,
            attribution,
            confidence,
            course_json,
            is_active
        FROM course_revisions
        ORDER BY course_id, id DESC
    )
    SELECT
        course_id,
        name,
        hole_count,
        source,
        attribution,
        confidence,
        (
            SELECT COUNT(DISTINCT (elem->>'hole')::INTEGER)
            FROM jsonb_array_elements(course_json->'outlines') AS elem
        )::INTEGER AS outline_hole_count
    FROM latest_courses
    WHERE is_active = true
      AND jsonb_typeof(course_json->'outlines') = 'array'
      AND jsonb_array_length(course_json->'outlines') > 0
    ORDER BY course_id ASC
    """
)

_COURSE_MAP_DETAIL_SQL = text(
    """
    SELECT
        course_id,
        name,
        hole_count,
        source,
        attribution,
        confidence,
        course_json,
        is_active
    FROM course_revisions
    WHERE course_id = :course_id
    ORDER BY id DESC
    LIMIT 1
    """
)

_UNKNOWN_TIME_COUNT_SQL = text(
    "SELECT COUNT(*)::BIGINT FROM raw_events WHERE utc_time IS NULL"
)

_ALL_TIMED_EVENT_STAMPS_SQL = text(
    """
    SELECT id, utc_time
    FROM raw_events
    WHERE utc_time IS NOT NULL
    ORDER BY utc_time ASC, id ASC
    """
)

_SCORECARD_EVENTS_BASE_CTES = """
    WITH latest_bindings AS (
        SELECT DISTINCT ON (tag_uid)
            tag_uid,
            action,
            tag_kind,
            club_code,
            display_name,
            club_category
        FROM tag_bindings
        ORDER BY tag_uid, id DESC
    ),
    latest_position AS (
        SELECT DISTINCT ON (event_id)
            event_id,
            action,
            lat,
            lon,
            created_at
        FROM event_adjustments
        WHERE action IN ('move', 'reset')
        ORDER BY event_id, id DESC
    ),
    latest_visibility AS (
        SELECT DISTINCT ON (event_id)
            event_id,
            action,
            created_at
        FROM event_adjustments
        WHERE action IN ('hide', 'show')
        ORDER BY event_id, id DESC
    ),
    latest_hole_override AS (
        SELECT DISTINCT ON (event_id)
            event_id,
            action,
            hole_number,
            created_at
        FROM event_hole_overrides
        ORDER BY event_id, id DESC
    )
    SELECT
        e.id,
        e.device_id,
        e.boot_id,
        e.seq,
        e.received_at,
        e.utc_time,
        e.tag_uid,
        e.lat AS original_lat,
        e.lon AS original_lon,
        e.accuracy_m,
        e.hdop,
        lb.action AS binding_action,
        lb.tag_kind AS tag_kind,
        lb.club_code AS club_code,
        lb.display_name AS tag_name,
        lb.club_category AS club_category,
        lp.action AS position_action,
        lp.lat AS moved_lat,
        lp.lon AS moved_lon,
        lp.created_at AS position_updated_at,
        lv.action AS visibility_action,
        lv.created_at AS visibility_updated_at,
        lo.action AS override_action,
        lo.hole_number AS override_hole,
        lo.created_at AS override_updated_at
    FROM raw_events e
    LEFT JOIN latest_bindings lb
        ON lb.tag_uid = UPPER(e.tag_uid)
    LEFT JOIN latest_position lp
        ON lp.event_id = e.id
    LEFT JOIN latest_visibility lv
        ON lv.event_id = e.id
    LEFT JOIN latest_hole_override lo
        ON lo.event_id = e.id
"""

_ALL_TIMED_EVENTS_FULL_SQL = text(
    _SCORECARD_EVENTS_BASE_CTES
    + """
    WHERE e.utc_time IS NOT NULL
    ORDER BY e.utc_time ASC, e.id ASC
    """
)

_EVENTS_BY_IDS_FULL_SQL = text(
    _SCORECARD_EVENTS_BASE_CTES
    + """
    WHERE e.id IN :event_ids
    ORDER BY e.utc_time ASC, e.id ASC
    """
).bindparams(bindparam("event_ids", expanding=True))

_ALL_STROKE_ADJUSTMENTS_SQL = text(
    """
    SELECT id, anchor_event_id, hole_number, action, manual_delta
    FROM hole_stroke_adjustments
    ORDER BY id ASC
    """
)

_STROKE_ADJUSTMENTS_BY_ANCHORS_SQL = text(
    """
    SELECT id, anchor_event_id, hole_number, action, manual_delta
    FROM hole_stroke_adjustments
    WHERE anchor_event_id IN :event_ids
    ORDER BY id ASC
    """
).bindparams(bindparam("event_ids", expanding=True))

_ALL_LATEST_RESOLUTIONS_SQL = text(
    """
    SELECT DISTINCT ON (suggestion_type, target_event_id, paired_event_id)
        id,
        suggestion_type,
        target_event_id,
        paired_event_id,
        action,
        created_at
    FROM suggestion_resolutions
    ORDER BY suggestion_type, target_event_id, paired_event_id, id DESC
    """
)

_LATEST_RESOLUTIONS_BY_EVENTS_SQL = text(
    """
    SELECT DISTINCT ON (suggestion_type, target_event_id, paired_event_id)
        id,
        suggestion_type,
        target_event_id,
        paired_event_id,
        action,
        created_at
    FROM suggestion_resolutions
    WHERE target_event_id IN :event_ids
      AND paired_event_id IN :event_ids
    ORDER BY suggestion_type, target_event_id, paired_event_id, id DESC
    """
).bindparams(bindparam("event_ids", expanding=True))

_LOCK_SQL = text("SELECT pg_advisory_xact_lock(hashtextextended(:lock_key, 0))")

_CHECK_RAW_EVENT_SQL = text("SELECT id, utc_time FROM raw_events WHERE id = :event_id")

_LATEST_HOLE_OVERRIDE_ONE_SQL = text(
    """
    SELECT id, action, hole_number, created_at
    FROM event_hole_overrides
    WHERE event_id = :event_id
    ORDER BY id DESC
    LIMIT 1
    """
)

_INSERT_HOLE_OVERRIDE_SQL = text(
    """
    INSERT INTO event_hole_overrides (event_id, action, hole_number)
    VALUES (:event_id, :action, :hole_number)
    RETURNING id, created_at
    """
)

_INSERT_STROKE_ADJ_SQL = text(
    """
    INSERT INTO hole_stroke_adjustments (anchor_event_id, hole_number, action, manual_delta)
    VALUES (:anchor_event_id, :hole_number, :action, :manual_delta)
    RETURNING id
    """
)

_LATEST_SUGGESTION_ONE_SQL = text(
    """
    SELECT id, action, created_at
    FROM suggestion_resolutions
    WHERE suggestion_type = :suggestion_type
      AND target_event_id = :target_event_id
      AND paired_event_id = :paired_event_id
    ORDER BY id DESC
    LIMIT 1
    """
)

_LATEST_VISIBILITY_ONE_SQL = text(
    """
    SELECT action
    FROM event_adjustments
    WHERE event_id = :event_id
      AND action IN ('hide', 'show')
    ORDER BY id DESC
    LIMIT 1
    """
)

_INSERT_SUGGESTION_RES_SQL = text(
    """
    INSERT INTO suggestion_resolutions (suggestion_type, target_event_id, paired_event_id, action)
    VALUES (:suggestion_type, :target_event_id, :paired_event_id, :action)
    RETURNING id
    """
)

_INSERT_EVENT_VISIBILITY_SQL = text(
    """
    INSERT INTO event_adjustments (event_id, action, lat, lon)
    VALUES (:event_id, :action, NULL, NULL)
    RETURNING id
    """
)


def _row_to_scorecard_input_event(row: Any) -> dict[str, Any]:
    dev_id = str(row.device_id)
    binding_action = getattr(row, "binding_action", None)
    if binding_action in {"bind", "deactivate"}:
        tag_name = row.tag_name
        tag_kind = row.tag_kind
        club_code = row.club_code
        club_category = row.club_category
        tag_disabled: bool | None = binding_action == "deactivate"
    elif (button := button_binding(row.tag_uid)) is not None:
        tag_name = button.tag_name
        tag_kind = button.tag_kind
        club_code = button.club_code
        club_category = button.club_category
        tag_disabled = False
    else:
        tag_name = None
        tag_kind = None
        club_code = None
        club_category = None
        tag_disabled = None

    original_lat = None if row.original_lat is None else float(row.original_lat)
    original_lon = None if row.original_lon is None else float(row.original_lon)
    has_location = original_lat is not None and original_lon is not None

    position_action = getattr(row, "position_action", None)
    if (
        has_location
        and position_action == "move"
        and row.moved_lat is not None
        and row.moved_lon is not None
    ):
        current_lat: float | None = float(row.moved_lat)
        current_lon: float | None = float(row.moved_lon)
        is_moved = True
    else:
        current_lat = original_lat
        current_lon = original_lon
        is_moved = False

    is_hidden = getattr(row, "visibility_action", None) == "hide"

    override_action = getattr(row, "override_action", None)
    if override_action == "set" and row.override_hole is not None:
        manual_hole: int | None = int(row.override_hole)
        is_hole_overridden = True
    else:
        manual_hole = None
        is_hole_overridden = False

    return {
        "id": int(row.id),
        "device_id": dev_id,
        "source": classify_device_source(dev_id),
        "boot_id": int(row.boot_id),
        "seq": int(row.seq),
        "received_at": format_utc_time(row.received_at),
        "utc_time": format_utc_time(row.utc_time),
        "_utc_dt": row.utc_time,
        "tag_uid": str(row.tag_uid).upper(),
        "tag_name": tag_name,
        "tag_kind": tag_kind,
        "club_code": club_code,
        "club_category": club_category,
        "tag_disabled": tag_disabled,
        "original_lat": original_lat,
        "original_lon": original_lon,
        "current_lat": current_lat,
        "current_lon": current_lon,
        "has_location": has_location,
        "is_moved": is_moved,
        "is_hidden": is_hidden,
        "accuracy_m": None if row.accuracy_m is None else float(row.accuracy_m),
        "hdop": None if row.hdop is None else float(row.hdop),
        "position_updated_at": format_utc_time(row.position_updated_at),
        "visibility_updated_at": format_utc_time(row.visibility_updated_at),
        "manual_hole": manual_hole,
        "is_hole_overridden": is_hole_overridden,
        "hole_override_updated_at": format_utc_time(row.override_updated_at),
    }


def _load_active_courses(conn: Connection) -> list[LoadedCourse]:
    rows = conn.execute(_ACTIVE_COURSES_SQL).all()
    courses: list[LoadedCourse] = []
    for row in rows:
        data = row.course_json
        if isinstance(data, str):
            data = json.loads(data)
        courses.append(build_loaded_course(data))
    hidden = shadowed_public_ids(
        [
            (str(row.course_id), str(row.source), [h["route"] for h in course.raw_holes.values()])
            for row, course in zip(rows, courses)
        ]
    )
    return [c for c in courses if c.course_id not in hidden]


def list_course_routes_in_tx(
    conn: Connection,
) -> list[tuple[str, str, list[list[tuple[float, float]]], str]]:
    """現行球場的 (course_id, 名稱, 各洞路線, 來源標示)。"""
    return [
        (c.course_id, c.name, [h["route"] for h in c.raw_holes.values()], c.attribution)
        for c in _load_active_courses(conn)
    ]


def _find_round_event_ids_containing(conn: Connection, target_event_id: int) -> list[int]:
    stamps = conn.execute(_ALL_TIMED_EVENT_STAMPS_SQL).all()
    if not stamps:
        raise ScorecardNotFoundError("round not found")

    current_ids: list[int] = [int(stamps[0].id)]
    found = current_ids[0] == target_event_id
    prev_dt: datetime = stamps[0].utc_time

    for row in stamps[1:]:
        eid = int(row.id)
        dt: datetime = row.utc_time
        if (dt - prev_dt).total_seconds() > SESSION_GAP_SECONDS:
            if found:
                return current_ids
            current_ids = [eid]
        else:
            current_ids.append(eid)
        if eid == target_event_id:
            found = True
        prev_dt = dt

    if found:
        return current_ids
    raise ScorecardNotFoundError("round not found")


def _extract_latest_stroke_deltas(
    adj_rows: Sequence[Any],
    round_event_ids: set[int],
) -> tuple[dict[int, int], dict[int, int]]:
    """依全域寫入序號 id ASC 掃描，對該場每一洞取最後一筆（Last-Write-Wins）。"""
    deltas: dict[int, int] = {}
    anchors: dict[int, int] = {}
    for row in adj_rows:
        anchor_id = int(row.anchor_event_id)
        if anchor_id not in round_event_ids:
            continue
        h_num = int(row.hole_number)
        if row.action == "set":
            deltas[h_num] = int(row.manual_delta)
        else:
            deltas[h_num] = 0
        anchors[h_num] = anchor_id
    return deltas, anchors


def _rows_to_resolution_map(res_rows: Sequence[Any]) -> dict[tuple[str, int, int], dict[str, Any]]:
    out: dict[tuple[str, int, int], dict[str, Any]] = {}
    for row in res_rows:
        key = (str(row.suggestion_type), int(row.target_event_id), int(row.paired_event_id))
        out[key] = {
            "id": int(row.id),
            "action": str(row.action),
            "updated_at": format_utc_time(row.created_at),
        }
    return out


# ---------------------------------------------------------------------------
# Public Transactional Operations (never call conn.commit())
# ---------------------------------------------------------------------------

def _all_scorecards(
    conn: Connection, courses: list[LoadedCourse], event_rows: Sequence[Any]
) -> list[tuple[datetime, int, dict[str, Any]]]:
    """逐場計算成績卡，回傳 (開始時間, 首筆事件 ID, 成績卡)。"""
    adj_rows = conn.execute(_ALL_STROKE_ADJUSTMENTS_SQL).all()
    res_rows = conn.execute(_ALL_LATEST_RESOLUTIONS_SQL).all()
    all_resolutions = _rows_to_resolution_map(res_rows)

    all_events = [_row_to_scorecard_input_event(r) for r in event_rows]
    grouped = split_events_into_rounds(all_events)

    # 先按 event_id 分組 stroke adjustments 與 suggestion resolutions，避免 O(R * A)
    adj_by_anchor: dict[int, list[Any]] = {}
    for row in adj_rows:
        adj_by_anchor.setdefault(int(row.anchor_event_id), []).append(row)

    res_by_target: dict[int, list[tuple[tuple[str, int, int], dict[str, Any]]]] = {}
    for key, val in all_resolutions.items():
        res_by_target.setdefault(key[1], []).append((key, val))

    scorecards: list[tuple[datetime, int, dict[str, Any]]] = []
    for r_events in grouped:
        id_set = {e["id"] for e in r_events}
        # 蒐集該場全部錨點紀錄並依全域 id ASC 排序（Last-Write-Wins）
        round_adj_rows: list[Any] = []
        for eid in id_set:
            if eid in adj_by_anchor:
                round_adj_rows.extend(adj_by_anchor[eid])
        round_adj_rows.sort(key=lambda r: int(r.id))
        deltas, _ = _extract_latest_stroke_deltas(round_adj_rows, id_set)

        round_res: dict[tuple[str, int, int], dict[str, Any]] = {}
        for eid in id_set:
            for key, val in res_by_target.get(eid, ()):
                if key[2] in id_set:
                    round_res[key] = val

        sc = compute_round_scorecard(r_events, courses, deltas, round_res)
        scorecards.append((r_events[0]["_utc_dt"], r_events[0]["id"], sc))
    return scorecards


def list_rounds_in_tx(conn: Connection) -> dict[str, Any]:
    courses = _load_active_courses(conn)
    unknown_time_count = int(conn.execute(_UNKNOWN_TIME_COUNT_SQL).scalar_one())
    event_rows = conn.execute(_ALL_TIMED_EVENTS_FULL_SQL).all()
    if not event_rows:
        return {
            "timezone": tz_name(),
            "session_gap_seconds": SESSION_GAP_SECONDS,
            "unknown_time_event_count": unknown_time_count,
            "rounds": [],
        }

    summaries = [
        (started, first_id, scorecard_to_round_summary(sc))
        for started, first_id, sc in _all_scorecards(conn, courses, event_rows)
    ]
    summaries.sort(key=lambda item: (item[0], item[1]), reverse=True)
    return {
        "timezone": tz_name(),
        "session_gap_seconds": SESSION_GAP_SECONDS,
        "unknown_time_event_count": unknown_time_count,
        "rounds": [item[2] for item in summaries],
    }


def list_scorecards_in_tx(conn: Connection) -> list[dict[str, Any]]:
    """全部球局的成績卡（球桿統計用），舊到新。"""
    courses = _load_active_courses(conn)
    event_rows = conn.execute(_ALL_TIMED_EVENTS_FULL_SQL).all()
    if not event_rows:
        return []
    cards = _all_scorecards(conn, courses, event_rows)
    cards.sort(key=lambda item: (item[0], item[1]))
    return [sc for _, _, sc in cards]


def get_round_scorecard_in_tx(conn: Connection, round_event_id: int) -> dict[str, Any]:
    round_ids = _find_round_event_ids_containing(conn, round_event_id)
    courses = _load_active_courses(conn)
    event_rows = conn.execute(_EVENTS_BY_IDS_FULL_SQL, {"event_ids": round_ids}).all()
    if not event_rows:
        raise ScorecardNotFoundError("round not found")

    adj_rows = conn.execute(_STROKE_ADJUSTMENTS_BY_ANCHORS_SQL, {"event_ids": round_ids}).all()
    res_rows = conn.execute(_LATEST_RESOLUTIONS_BY_EVENTS_SQL, {"event_ids": round_ids}).all()

    r_events = [_row_to_scorecard_input_event(r) for r in event_rows]
    id_set = set(round_ids)
    deltas, _ = _extract_latest_stroke_deltas(adj_rows, id_set)
    res_map = _rows_to_resolution_map(res_rows)

    return compute_round_scorecard(r_events, courses, deltas, res_map)


def create_hole_override_in_tx(
    conn: Connection,
    req: ParsedHoleOverrideRequest,
) -> dict[str, Any]:
    conn.execute(_LOCK_SQL, {"lock_key": f"event_hole_override:{req.event_id}"})

    raw_row = conn.execute(_CHECK_RAW_EVENT_SQL, {"event_id": req.event_id}).first()
    if raw_row is None:
        raise ScorecardNotFoundError("event not found")
    if raw_row.utc_time is None:
        raise ScorecardConflictError("event has no timestamp")

    latest = conn.execute(_LATEST_HOLE_OVERRIDE_ONE_SQL, {"event_id": req.event_id}).first()
    current_manual: int | None = (
        int(latest.hole_number)
        if latest is not None and latest.action == "set" and latest.hole_number is not None
        else None
    )
    existing_updated_at = format_utc_time(latest.created_at) if latest is not None else None

    if req.action == "set" and current_manual == req.hole_number:
        return {
            "event_id": req.event_id,
            "action": "set",
            "manual_hole": current_manual,
            "override_id": None,
            "changed": False,
            "updated_at": existing_updated_at,
        }
    if req.action == "reset" and current_manual is None:
        return {
            "event_id": req.event_id,
            "action": "reset",
            "manual_hole": None,
            "override_id": None,
            "changed": False,
            "updated_at": existing_updated_at,
        }

    inserted = conn.execute(
        _INSERT_HOLE_OVERRIDE_SQL,
        {
            "event_id": req.event_id,
            "action": req.action,
            "hole_number": req.hole_number if req.action == "set" else None,
        },
    ).one()

    return {
        "event_id": req.event_id,
        "action": req.action,
        "manual_hole": req.hole_number if req.action == "set" else None,
        "override_id": int(inserted.id),
        "changed": True,
        "updated_at": format_utc_time(inserted.created_at),
    }


def set_round_hole_strokes_in_tx(
    conn: Connection,
    req: ParsedHoleStrokesRequest,
) -> dict[str, Any]:
    round_ids = _find_round_event_ids_containing(conn, req.round_event_id)
    canonical_event_id = round_ids[0]
    conn.execute(
        _LOCK_SQL,
        {"lock_key": f"hole_stroke_adj:{canonical_event_id}:{req.hole_number}"},
    )

    # 鎖定後重讀本場最新事件與調整，確保並發下完全序列化
    round_ids = _find_round_event_ids_containing(conn, req.round_event_id)
    canonical_event_id = round_ids[0]
    courses = _load_active_courses(conn)
    event_rows = conn.execute(_EVENTS_BY_IDS_FULL_SQL, {"event_ids": round_ids}).all()
    if not event_rows:
        raise ScorecardNotFoundError("round not found")
    adj_rows = conn.execute(_STROKE_ADJUSTMENTS_BY_ANCHORS_SQL, {"event_ids": round_ids}).all()
    res_rows = conn.execute(_LATEST_RESOLUTIONS_BY_EVENTS_SQL, {"event_ids": round_ids}).all()

    r_events = [_row_to_scorecard_input_event(r) for r in event_rows]
    id_set = set(round_ids)
    deltas, anchors = _extract_latest_stroke_deltas(adj_rows, id_set)
    res_map = _rows_to_resolution_map(res_rows)

    sc = compute_round_scorecard(r_events, courses, deltas, res_map)
    if sc["course"] is not None:
        matched_hole_nums = {
            h["hole_number"] for h in sc["holes"] if h["par"] is not None
        }
        if req.hole_number not in matched_hole_nums:
            raise ScorecardConflictError("hole not in matched course")

    hole_obj = next((h for h in sc["holes"] if h["hole_number"] == req.hole_number), None)
    raw_strokes = (
        (hole_obj["club_strokes"] + hole_obj["penalty_strokes"]) if hole_obj is not None else 0
    )
    current_delta = int(deltas.get(req.hole_number, 0))
    target_delta = int(req.manual_delta) if req.action == "set" else 0

    if req.action == "set" and raw_strokes + target_delta < 1:
        raise ScorecardConflictError("resulting hole strokes must be at least 1")

    # 計算穩定錨點：優先該洞最早有效事件 ID，漏刷空洞則錨定該場規範首事件 ID
    hole_event_ids = hole_obj["event_ids"] if hole_obj is not None else []
    anchor_event_id = hole_event_ids[0] if hole_event_ids else canonical_event_id
    result_strokes = (raw_strokes + target_delta) if (raw_strokes + target_delta) >= 1 else None

    if target_delta == current_delta:
        existing_anchor = anchors.get(req.hole_number, anchor_event_id)
        return {
            "round_id": sc["round_id"],
            "anchor_event_id": existing_anchor,
            "hole_number": req.hole_number,
            "action": req.action,
            "manual_delta": current_delta,
            "strokes": result_strokes,
            "adjustment_id": None,
            "changed": False,
        }

    new_id = conn.execute(
        _INSERT_STROKE_ADJ_SQL,
        {
            "anchor_event_id": anchor_event_id,
            "hole_number": req.hole_number,
            "action": req.action,
            "manual_delta": target_delta,
        },
    ).scalar_one()

    return {
        "round_id": sc["round_id"],
        "anchor_event_id": anchor_event_id,
        "hole_number": req.hole_number,
        "action": req.action,
        "manual_delta": target_delta,
        "strokes": result_strokes,
        "adjustment_id": int(new_id),
        "changed": True,
    }


def resolve_suggestion_in_tx(
    conn: Connection,
    req: ParsedSuggestionResolveRequest,
) -> dict[str, Any]:
    if req.target_event_id == req.paired_event_id:
        raise ScorecardConflictError("invalid event pair")

    # 依固定字典序取得 advisory locks，防止與地圖調整並發死鎖
    lock_keys = sorted(
        [
            f"event_adjustment:{req.target_event_id}",
            f"suggestion_resolution:{req.suggestion_type}:{req.target_event_id}:{req.paired_event_id}",
        ]
    )
    for key in lock_keys:
        conn.execute(_LOCK_SQL, {"lock_key": key})

    target_row = conn.execute(_CHECK_RAW_EVENT_SQL, {"event_id": req.target_event_id}).first()
    paired_row = conn.execute(_CHECK_RAW_EVENT_SQL, {"event_id": req.paired_event_id}).first()
    if target_row is None or paired_row is None:
        raise ScorecardNotFoundError("event not found")
    if target_row.utc_time is None or paired_row.utc_time is None:
        raise ScorecardConflictError("events not in same round")

    # 確認兩筆事件屬於同一場球局
    try:
        target_round_ids = _find_round_event_ids_containing(conn, req.target_event_id)
    except ScorecardNotFoundError as exc:
        raise ScorecardConflictError("events not in same round") from exc
    if req.paired_event_id not in set(target_round_ids):
        raise ScorecardConflictError("events not in same round")

    latest_res = conn.execute(
        _LATEST_SUGGESTION_ONE_SQL,
        {
            "suggestion_type": req.suggestion_type,
            "target_event_id": req.target_event_id,
            "paired_event_id": req.paired_event_id,
        },
    ).first()
    latest_action: str | None = str(latest_res.action) if latest_res is not None else None

    vis_row = conn.execute(
        _LATEST_VISIBILITY_ONE_SQL, {"event_id": req.target_event_id}
    ).first()
    target_is_hidden = vis_row is not None and str(vis_row.action) == "hide"

    if latest_action == "accept" and target_is_hidden:
        effective_status = "accepted"
    elif latest_action in ("accept", "reject"):
        effective_status = "rejected"
    else:
        effective_status = "pending"

    if req.action == "accept":
        if effective_status == "accepted":
            return {
                "suggestion_type": req.suggestion_type,
                "target_event_id": req.target_event_id,
                "paired_event_id": req.paired_event_id,
                "status": "accepted",
                "action": "accept",
                "resolution_id": None,
                "event_adjustment_id": None,
                "changed": False,
            }
        res_id = int(
            conn.execute(
                _INSERT_SUGGESTION_RES_SQL,
                {
                    "suggestion_type": req.suggestion_type,
                    "target_event_id": req.target_event_id,
                    "paired_event_id": req.paired_event_id,
                    "action": "accept",
                },
            ).scalar_one()
        )
        adj_id: int | None = None
        if not target_is_hidden:
            adj_id = int(
                conn.execute(
                    _INSERT_EVENT_VISIBILITY_SQL,
                    {"event_id": req.target_event_id, "action": "hide"},
                ).scalar_one()
            )
        return {
            "suggestion_type": req.suggestion_type,
            "target_event_id": req.target_event_id,
            "paired_event_id": req.paired_event_id,
            "status": "accepted",
            "action": "accept",
            "resolution_id": res_id,
            "event_adjustment_id": adj_id,
            "changed": True,
        }

    if req.action == "reject":
        if latest_action == "reject":
            return {
                "suggestion_type": req.suggestion_type,
                "target_event_id": req.target_event_id,
                "paired_event_id": req.paired_event_id,
                "status": "rejected",
                "action": "reject",
                "resolution_id": None,
                "event_adjustment_id": None,
                "changed": False,
            }
        res_id = int(
            conn.execute(
                _INSERT_SUGGESTION_RES_SQL,
                {
                    "suggestion_type": req.suggestion_type,
                    "target_event_id": req.target_event_id,
                    "paired_event_id": req.paired_event_id,
                    "action": "reject",
                },
            ).scalar_one()
        )
        adj_id = None
        if effective_status == "accepted" and target_is_hidden:
            adj_id = int(
                conn.execute(
                    _INSERT_EVENT_VISIBILITY_SQL,
                    {"event_id": req.target_event_id, "action": "show"},
                ).scalar_one()
            )
        return {
            "suggestion_type": req.suggestion_type,
            "target_event_id": req.target_event_id,
            "paired_event_id": req.paired_event_id,
            "status": "rejected",
            "action": "reject",
            "resolution_id": res_id,
            "event_adjustment_id": adj_id,
            "changed": True,
        }

    # action == "reset"
    if latest_action is None or latest_action == "reset":
        return {
            "suggestion_type": req.suggestion_type,
            "target_event_id": req.target_event_id,
            "paired_event_id": req.paired_event_id,
            "status": "pending",
            "action": "reset",
            "resolution_id": None,
            "event_adjustment_id": None,
            "changed": False,
        }

    res_id = int(
        conn.execute(
            _INSERT_SUGGESTION_RES_SQL,
            {
                "suggestion_type": req.suggestion_type,
                "target_event_id": req.target_event_id,
                "paired_event_id": req.paired_event_id,
                "action": "reset",
            },
        ).scalar_one()
    )
    adj_id = None
    if effective_status == "accepted" and target_is_hidden:
        adj_id = int(
            conn.execute(
                _INSERT_EVENT_VISIBILITY_SQL,
                {"event_id": req.target_event_id, "action": "show"},
            ).scalar_one()
        )
    return {
        "suggestion_type": req.suggestion_type,
        "target_event_id": req.target_event_id,
        "paired_event_id": req.paired_event_id,
        "status": "pending",
        "action": "reset",
        "resolution_id": res_id,
        "event_adjustment_id": adj_id,
        "changed": True,
    }


def list_course_maps_in_tx(conn: Connection) -> dict[str, Any]:
    """回傳最新現行版具有球道圖外框（outlines）的球場清單（不傳輸外框幾何）。"""
    visible = {c.course_id for c in _load_active_courses(conn)}
    rows = [
        row for row in conn.execute(_COURSE_MAPS_LIST_SQL).all() if str(row.course_id) in visible
    ]
    courses = [
        {
            "course_id": str(row.course_id),
            "name": str(row.name),
            "hole_count": int(row.hole_count),
            "outline_hole_count": int(row.outline_hole_count),
            "source": str(row.source),
            "attribution": str(row.attribution),
            "confidence": str(row.confidence),
        }
        for row in rows
    ]
    return {"courses": courses}


def get_course_map_in_tx(conn: Connection, course_id: str) -> dict[str, Any]:
    """回傳單座現行球場的路線、果嶺與外框（若尚無外框則 has_outlines=False, outlines=[]）。"""
    row = conn.execute(_COURSE_MAP_DETAIL_SQL, {"course_id": course_id}).first()
    if row is None or not bool(row.is_active):
        raise ScorecardNotFoundError("course map not found")

    data = row.course_json
    if isinstance(data, str):
        data = json.loads(data)

    raw_holes = data.get("holes") or []
    holes_out = [
        {
            "hole": int(h["hole"]),
            "par": int(h["par"]),
            "route": [[float(pt[0]), float(pt[1])] for pt in h["route"]],
            "greens": [
                {
                    "label": str(g["label"]),
                    "lat": float(g["lat"]),
                    "lon": float(g["lon"]),
                }
                for g in h.get("greens", [])
            ],
        }
        for h in sorted(raw_holes, key=lambda x: int(x["hole"]))
    ]

    raw_outlines = data.get("outlines")
    outlines_out: list[dict[str, Any]] = []
    if isinstance(raw_outlines, list):
        for o in raw_outlines:
            item: dict[str, Any] = {
                "hole": int(o["hole"]),
                "kind": str(o["kind"]),
                "certain": bool(o["certain"]),
                "points": [[float(pt[0]), float(pt[1])] for pt in o["points"]],
            }
            if "est_error_m" in o and o["est_error_m"] is not None:
                item["est_error_m"] = float(o["est_error_m"])
            if "width" in o and o["width"] is not None:
                item["width"] = float(o["width"])
            outlines_out.append(item)

    return {
        "course_id": str(row.course_id),
        "name": str(row.name),
        "hole_count": int(row.hole_count),
        "source": str(row.source),
        "attribution": str(row.attribution),
        "confidence": str(row.confidence),
        "has_outlines": len(outlines_out) > 0,
        "holes": holes_out,
        "outlines": outlines_out,
    }
