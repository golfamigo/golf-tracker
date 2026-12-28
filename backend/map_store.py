"""第 4 步衛星地圖點位查詢、球面碼數計算與 Append-Only 調整寫入層。

規則：
- event_adjustments 只增不改、不刪、不清空，參考 raw_events(id)。
- 位置以最新一筆 move / reset 為準；顯示以最新一筆 hide / show 為準；兩者互不影響。
- 寫入前以 pg_advisory_xact_lock 鎖定同一 event_id，避免並發競態。
- 日期以 Asia/Taipei 計算：utc_time 非空者依 utc_time 歸日並依 (utc_time ASC, id ASC) 排序；
  utc_time 為空者依 received_at 歸日，僅列在 unknown_time_events，不連線。
- 碼數採球面 Haversine 距離（地球平均半徑 6371008.8 公尺，1 碼 = 0.9144 公尺），
  以 floor(yards + 0.5) 四捨五入為整數，與前端保持一致。
"""

from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
import math
import re
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import text
from sqlalchemy.engine import Connection

from tags_store import button_binding
from validation import MAX_SAFE_INT, classify_device_source, format_utc_time

TAIPEI_TZ_NAME = "Asia/Taipei"
TAIPEI_TZ = ZoneInfo(TAIPEI_TZ_NAME)

EARTH_RADIUS_M = 6_371_008.8
METERS_PER_YARD = 0.9144

MAX_ADJUSTMENT_REQUEST_BYTES = 4096

_DATE_RE = re.compile(r"\A(\d{4})-(\d{2})-(\d{2})\Z")
_VALID_ACTIONS = frozenset({"move", "reset", "hide", "show"})


class MapValidationError(ValueError):
    """Raised when path params, query params, or adjustment payload are invalid (HTTP 400)."""


class EventNotFoundError(LookupError):
    """Raised when the referenced raw event does not exist (HTTP 404)."""


class EventAdjustmentConflictError(Exception):
    """Raised when an adjustment violates event state constraints (HTTP 409)."""


@dataclass(frozen=True)
class ParsedAdjustmentRequest:
    event_id: int
    action: str  # "move" | "reset" | "hide" | "show"
    lat: float | None
    lon: float | None


def parse_map_date(raw_date: Any) -> tuple[str, datetime, datetime]:
    """驗證 YYYY-MM-DD 日曆日期，回傳 (標準字串, 台北 00:00 對應 UTC, 次日 00:00 對應 UTC)。"""
    if not isinstance(raw_date, str):
        raise MapValidationError("date must be a string")
    m = _DATE_RE.match(raw_date)
    if not m:
        raise MapValidationError("date must be YYYY-MM-DD")
    year, month, day = int(m.group(1)), int(m.group(2)), int(m.group(3))
    try:
        parsed = date(year, month, day)
        start_local = datetime(parsed.year, parsed.month, parsed.day, 0, 0, 0, tzinfo=TAIPEI_TZ)
        end_local = start_local + timedelta(days=1)
        start_utc = start_local.astimezone(timezone.utc)
        end_utc = end_local.astimezone(timezone.utc)
    except (ValueError, OverflowError) as exc:
        raise MapValidationError("date out of supported range") from exc
    return (
        parsed.isoformat(),
        start_utc,
        end_utc,
    )


def parse_event_id(raw_event_id: Any) -> int:
    if isinstance(raw_event_id, bool):
        raise MapValidationError("event_id must be a positive integer")
    if isinstance(raw_event_id, int):
        event_id = raw_event_id
    elif isinstance(raw_event_id, str):
        if not (raw_event_id.isascii() and raw_event_id.isdigit()):
            raise MapValidationError("event_id must be a positive integer")
        event_id = int(raw_event_id)
    else:
        raise MapValidationError("event_id must be a positive integer")

    if event_id < 1 or event_id > MAX_SAFE_INT:
        raise MapValidationError("event_id out of range")
    return event_id


def _parse_coord(value: Any, name: str, min_val: float, max_val: float) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise MapValidationError(f"{name} must be a finite number")
    try:
        num = float(value)
    except OverflowError as exc:
        raise MapValidationError(f"{name} out of range") from exc
    if not math.isfinite(num) or num < min_val or num > max_val:
        raise MapValidationError(f"{name} out of range")
    return num


def parse_adjustment_payload(raw_event_id: Any, payload: Any) -> ParsedAdjustmentRequest:
    event_id = parse_event_id(raw_event_id)
    if not isinstance(payload, dict):
        raise MapValidationError("request body must be a JSON object")

    action = payload.get("action")
    if not isinstance(action, str) or action not in _VALID_ACTIONS:
        raise MapValidationError("invalid action")

    keys = set(payload.keys())
    if action == "move":
        if keys != {"action", "lat", "lon"}:
            raise MapValidationError("move requires exact fields action, lat, lon")
        lat = _parse_coord(payload["lat"], "lat", -90.0, 90.0)
        lon = _parse_coord(payload["lon"], "lon", -180.0, 180.0)
        return ParsedAdjustmentRequest(event_id=event_id, action="move", lat=lat, lon=lon)

    if not keys.issubset({"action", "lat", "lon"}):
        raise MapValidationError("unexpected fields in adjustment request")
    if payload.get("lat") is not None or payload.get("lon") is not None:
        raise MapValidationError("lat and lon must be null for non-move actions")
    return ParsedAdjustmentRequest(event_id=event_id, action=action, lat=None, lon=None)


def spherical_distance_meters(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    """使用 WGS84 平均半徑之球面 Haversine 距離（公尺）。"""
    phi1 = math.radians(lat1)
    phi2 = math.radians(lat2)
    dphi = math.radians(lat2 - lat1)
    dlambda = math.radians(lon2 - lon1)
    sin_dphi = math.sin(dphi / 2.0)
    sin_dlambda = math.sin(dlambda / 2.0)
    a = sin_dphi * sin_dphi + math.cos(phi1) * math.cos(phi2) * sin_dlambda * sin_dlambda
    a = min(1.0, max(0.0, a))
    c = 2.0 * math.atan2(math.sqrt(a), math.sqrt(1.0 - a))
    return EARTH_RADIUS_M * c


def meters_to_display_yards(meters: float) -> int:
    """1 碼 = 0.9144 公尺，採 floor(yards + 0.5) 與 JS Math.round 完全一致。"""
    if meters <= 0.0:
        return 0
    return int(math.floor((meters / METERS_PER_YARD) + 0.5))


def spherical_distance_yards(lat1: float, lon1: float, lat2: float, lon2: float) -> int:
    return meters_to_display_yards(spherical_distance_meters(lat1, lon1, lat2, lon2))


def compute_segments(timed_events: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """依序連接所有未隱藏且有座標之定時事件（含罰桿與未綁定、跨洞照連）。"""
    visible = [
        ev
        for ev in timed_events
        if ev["utc_time"] is not None
        and ev["has_location"]
        and not ev["is_hidden"]
        and ev["current_lat"] is not None
        and ev["current_lon"] is not None
    ]
    segments: list[dict[str, Any]] = []
    for prev, curr in zip(visible, visible[1:]):
        dist_m = spherical_distance_meters(
            prev["current_lat"],
            prev["current_lon"],
            curr["current_lat"],
            curr["current_lon"],
        )
        segments.append(
            {
                "from_event_id": prev["id"],
                "to_event_id": curr["id"],
                "distance_yards": meters_to_display_yards(dist_m),
                "distance_m": round(dist_m, 2),
            }
        )
    return segments


_LIST_MAP_DAYS_SQL = text(
    """
    WITH latest_visibility AS (
        SELECT DISTINCT ON (event_id)
            event_id,
            action
        FROM event_adjustments
        WHERE action IN ('hide', 'show')
        ORDER BY event_id, id DESC
    ),
    classified AS (
        SELECT
            to_char(
                COALESCE(e.utc_time, e.received_at) AT TIME ZONE 'Asia/Taipei',
                'YYYY-MM-DD'
            ) AS day_date,
            (e.utc_time IS NULL) AS is_unknown_time,
            (e.lat IS NOT NULL AND e.lon IS NOT NULL) AS has_location,
            (COALESCE(lv.action, 'show') = 'hide') AS is_hidden
        FROM raw_events e
        LEFT JOIN latest_visibility lv
            ON lv.event_id = e.id
    )
    SELECT
        day_date,
        COUNT(*)::BIGINT AS total_events,
        COUNT(*) FILTER (
            WHERE NOT is_unknown_time AND has_location AND NOT is_hidden
        )::BIGINT AS plottable_events,
        COUNT(*) FILTER (WHERE is_hidden)::BIGINT AS hidden_events,
        COUNT(*) FILTER (
            WHERE NOT is_unknown_time AND NOT has_location
        )::BIGINT AS no_location_events,
        COUNT(*) FILTER (WHERE is_unknown_time)::BIGINT AS unknown_time_events
    FROM classified
    GROUP BY day_date
    ORDER BY day_date DESC
    """
)

_MAP_EVENT_SELECT_CTES = """
    WITH latest_bindings AS (
        SELECT DISTINCT ON (tag_uid)
            tag_uid,
            action,
            tag_kind,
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
        lb.display_name AS tag_name,
        lb.club_category AS club_category,
        lp.action AS position_action,
        lp.lat AS moved_lat,
        lp.lon AS moved_lon,
        lp.created_at AS position_updated_at,
        lv.action AS visibility_action,
        lv.created_at AS visibility_updated_at
    FROM raw_events e
    LEFT JOIN latest_bindings lb
        ON lb.tag_uid = UPPER(e.tag_uid)
    LEFT JOIN latest_position lp
        ON lp.event_id = e.id
    LEFT JOIN latest_visibility lv
        ON lv.event_id = e.id
"""

_DAY_TIMED_EVENTS_SQL = text(
    _MAP_EVENT_SELECT_CTES
    + """
    WHERE e.utc_time IS NOT NULL
      AND e.utc_time >= :start_utc
      AND e.utc_time < :end_utc
    ORDER BY e.utc_time ASC, e.id ASC
    """
)

_DAY_UNKNOWN_TIME_EVENTS_SQL = text(
    _MAP_EVENT_SELECT_CTES
    + """
    WHERE e.utc_time IS NULL
      AND e.received_at >= :start_utc
      AND e.received_at < :end_utc
    ORDER BY e.received_at ASC, e.id ASC
    """
)

_SINGLE_MAP_EVENT_SQL = text(
    _MAP_EVENT_SELECT_CTES
    + """
    WHERE e.id = :event_id
    """
)

_LOCK_EVENT_SQL = text("SELECT pg_advisory_xact_lock(hashtextextended(:lock_key, 0))")

_INSERT_ADJUSTMENT_SQL = text(
    """
    INSERT INTO event_adjustments (event_id, action, lat, lon)
    VALUES (:event_id, :action, :lat, :lon)
    RETURNING id
    """
)


def _row_to_map_event(row: Any) -> dict[str, Any]:
    dev_id = str(row.device_id)
    binding_action = getattr(row, "binding_action", None)
    if binding_action in {"bind", "deactivate"}:
        tag_name = row.tag_name
        tag_kind = row.tag_kind
        club_category = row.club_category
        tag_disabled: bool | None = binding_action == "deactivate"
    elif (button := button_binding(row.tag_uid)) is not None:
        tag_name = button.tag_name
        tag_kind = button.tag_kind
        club_category = button.club_category
        tag_disabled = False
    else:
        tag_name = None
        tag_kind = None
        club_category = None
        tag_disabled = None

    original_lat = None if row.original_lat is None else float(row.original_lat)
    original_lon = None if row.original_lon is None else float(row.original_lon)
    has_location = original_lat is not None and original_lon is not None

    position_action = getattr(row, "position_action", None)
    if has_location and position_action == "move" and row.moved_lat is not None and row.moved_lon is not None:
        current_lat: float | None = float(row.moved_lat)
        current_lon: float | None = float(row.moved_lon)
        is_moved = True
    else:
        current_lat = original_lat
        current_lon = original_lon
        is_moved = False

    visibility_action = getattr(row, "visibility_action", None)
    is_hidden = visibility_action == "hide"

    return {
        "id": int(row.id),
        "device_id": dev_id,
        "source": classify_device_source(dev_id),
        "boot_id": int(row.boot_id),
        "seq": int(row.seq),
        "received_at": format_utc_time(row.received_at),
        "utc_time": format_utc_time(row.utc_time),
        "tag_uid": str(row.tag_uid).upper(),
        "tag_name": tag_name,
        "tag_kind": tag_kind,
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
    }


def list_map_days_in_tx(conn: Connection) -> dict[str, Any]:
    rows = conn.execute(_LIST_MAP_DAYS_SQL).all()
    days = [
        {
            "date": str(row.day_date),
            "total_events": int(row.total_events),
            "plottable_events": int(row.plottable_events),
            "hidden_events": int(row.hidden_events),
            "no_location_events": int(row.no_location_events),
            "unknown_time_events": int(row.unknown_time_events),
        }
        for row in rows
    ]
    return {
        "timezone": TAIPEI_TZ_NAME,
        "days": days,
    }


def get_map_day_in_tx(conn: Connection, raw_date: str) -> dict[str, Any]:
    normalized_date, start_utc, end_utc = parse_map_date(raw_date)
    params = {"start_utc": start_utc, "end_utc": end_utc}

    timed_rows = conn.execute(_DAY_TIMED_EVENTS_SQL, params).all()
    unknown_rows = conn.execute(_DAY_UNKNOWN_TIME_EVENTS_SQL, params).all()

    events = [_row_to_map_event(row) for row in timed_rows]
    unknown_time_events = [_row_to_map_event(row) for row in unknown_rows]
    segments = compute_segments(events)

    return {
        "date": normalized_date,
        "timezone": TAIPEI_TZ_NAME,
        "events": events,
        "unknown_time_events": unknown_time_events,
        "segments": segments,
    }


def create_event_adjustment_in_tx(
    conn: Connection,
    req: ParsedAdjustmentRequest,
) -> dict[str, Any]:
    """在既有交易內序列化同一事件的調整寫入；不自行 commit。"""
    conn.execute(_LOCK_EVENT_SQL, {"lock_key": f"event_adjustment:{req.event_id}"})

    current_row = conn.execute(_SINGLE_MAP_EVENT_SQL, {"event_id": req.event_id}).first()
    if current_row is None:
        raise EventNotFoundError("event not found")

    current = _row_to_map_event(current_row)

    if req.action == "move":
        if not current["has_location"]:
            raise EventAdjustmentConflictError("event has no original location")
        if (
            current["is_moved"]
            and current["current_lat"] == req.lat
            and current["current_lon"] == req.lon
        ):
            return {
                "event": current,
                "adjustment_id": None,
                "action": "move",
                "changed": False,
            }
    elif req.action == "reset":
        if not current["is_moved"]:
            return {
                "event": current,
                "adjustment_id": None,
                "action": "reset",
                "changed": False,
            }
    elif req.action == "hide":
        if current["is_hidden"]:
            return {
                "event": current,
                "adjustment_id": None,
                "action": "hide",
                "changed": False,
            }
    elif req.action == "show":
        if not current["is_hidden"]:
            return {
                "event": current,
                "adjustment_id": None,
                "action": "show",
                "changed": False,
            }

    inserted_id = int(
        conn.execute(
            _INSERT_ADJUSTMENT_SQL,
            {
                "event_id": req.event_id,
                "action": req.action,
                "lat": req.lat,
                "lon": req.lon,
            },
        ).scalar_one()
    )
    updated_row = conn.execute(_SINGLE_MAP_EVENT_SQL, {"event_id": req.event_id}).one()
    return {
        "event": _row_to_map_event(updated_row),
        "adjustment_id": inserted_id,
        "action": req.action,
        "changed": True,
    }
