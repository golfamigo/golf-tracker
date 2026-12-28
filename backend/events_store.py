from datetime import timezone
from typing import Any

from sqlalchemy import text
from sqlalchemy.engine import Connection

from tags_store import button_binding
from validation import (
    ParsedEvent,
    classify_device_source,
    events_equivalent,
    format_utc_time,
)


class EventConflictError(Exception):
    """Raised when an incoming event conflicts with an existing or same-batch key."""


def _row_to_parsed_event(row: Any) -> ParsedEvent:
    utc_val = row.utc_time
    if utc_val is not None:
        utc_val = utc_val.astimezone(timezone.utc)
    return ParsedEvent(
        boot_id=int(row.boot_id),
        seq=int(row.seq),
        uptime_ms=None if row.uptime_ms is None else int(row.uptime_ms),
        utc_time=utc_val,
        tag_uid=str(row.tag_uid).upper(),
        lat=None if row.lat is None else float(row.lat),
        lon=None if row.lon is None else float(row.lon),
        accuracy_m=None if row.accuracy_m is None else float(row.accuracy_m),
        hdop=None if row.hdop is None else float(row.hdop),
        sats=None if row.sats is None else int(row.sats),
        battery_mv=None if row.battery_mv is None else int(row.battery_mv),
    )


def deduplicate_batch(events: list[ParsedEvent]) -> list[ParsedEvent]:
    """同批重複鍵處理：內容相同只留一筆（維持首度出現順序），內容不同丟出 EventConflictError。"""
    seen: dict[tuple[int, int], ParsedEvent] = {}
    ordered: list[ParsedEvent] = []
    for event in events:
        key = (event.boot_id, event.seq)
        existing = seen.get(key)
        if existing is not None:
            if not events_equivalent(existing, event):
                raise EventConflictError("conflicting duplicate key in batch")
            continue
        seen[key] = event
        ordered.append(event)
    return ordered


_INSERT_EVENT_SQL = text(
    """
    INSERT INTO raw_events (
        device_id,
        boot_id,
        seq,
        uptime_ms,
        utc_time,
        tag_uid,
        lat,
        lon,
        accuracy_m,
        hdop,
        sats,
        battery_mv
    )
    VALUES (
        :device_id,
        :boot_id,
        :seq,
        :uptime_ms,
        :utc_time,
        :tag_uid,
        :lat,
        :lon,
        :accuracy_m,
        :hdop,
        :sats,
        :battery_mv
    )
    ON CONFLICT (device_id, boot_id, seq) DO NOTHING
    RETURNING id
    """
)

_SELECT_EXISTING_SQL = text(
    """
    SELECT
        boot_id,
        seq,
        uptime_ms,
        utc_time,
        tag_uid,
        lat,
        lon,
        accuracy_m,
        hdop,
        sats,
        battery_mv
    FROM raw_events
    WHERE device_id = :device_id AND boot_id = :boot_id AND seq = :seq
    """
)


def ingest_events_in_tx(
    conn: Connection,
    device_id: str,
    events: list[ParsedEvent],
) -> list[dict[str, int]]:
    """在既有交易內依陣列順序寫入整批事件；不自行 commit，交由外層控制提交後才 ACK。"""
    unique_events = deduplicate_batch(events)
    ack: list[dict[str, int]] = []

    for event in unique_events:
        inserted = conn.execute(
            _INSERT_EVENT_SQL,
            {
                "device_id": device_id,
                "boot_id": event.boot_id,
                "seq": event.seq,
                "uptime_ms": event.uptime_ms,
                "utc_time": event.utc_time,
                "tag_uid": event.tag_uid,
                "lat": event.lat,
                "lon": event.lon,
                "accuracy_m": event.accuracy_m,
                "hdop": event.hdop,
                "sats": event.sats,
                "battery_mv": event.battery_mv,
            },
        ).first()

        if inserted is None:
            existing_row = conn.execute(
                _SELECT_EXISTING_SQL,
                {
                    "device_id": device_id,
                    "boot_id": event.boot_id,
                    "seq": event.seq,
                },
            ).first()
            if existing_row is None:
                # 鍵值已被別人使用（RLS 下看不到那一列）
                raise EventConflictError("key already used")
            existing_event = _row_to_parsed_event(existing_row)
            if not events_equivalent(existing_event, event):
                raise EventConflictError("conflicting payload for existing key")

        ack.append({"boot_id": event.boot_id, "seq": event.seq})

    return ack


_COUNT_EVENTS_SQL = text("SELECT COUNT(*) FROM raw_events")


def count_events_in_tx(conn: Connection) -> int:
    return int(conn.execute(_COUNT_EVENTS_SQL).scalar_one())


_LIST_EVENTS_FIRST_SQL = text(
    """
    WITH latest_bindings AS (
        SELECT DISTINCT ON (tag_uid)
            tag_uid,
            action,
            tag_kind,
            display_name,
            club_category
        FROM tag_bindings
        ORDER BY tag_uid, id DESC
    )
    SELECT
        e.id,
        e.device_id,
        e.boot_id,
        e.seq,
        e.received_at,
        e.utc_time,
        e.uptime_ms,
        e.tag_uid,
        e.lat,
        e.lon,
        e.accuracy_m,
        e.hdop,
        e.sats,
        e.battery_mv,
        lb.action AS binding_action,
        lb.tag_kind AS tag_kind,
        lb.display_name AS tag_name,
        lb.club_category AS club_category
    FROM raw_events e
    LEFT JOIN latest_bindings lb
        ON lb.tag_uid = UPPER(e.tag_uid)
    ORDER BY e.id DESC
    LIMIT :limit_plus_one
    """
)

_LIST_EVENTS_BEFORE_SQL = text(
    """
    WITH latest_bindings AS (
        SELECT DISTINCT ON (tag_uid)
            tag_uid,
            action,
            tag_kind,
            display_name,
            club_category
        FROM tag_bindings
        ORDER BY tag_uid, id DESC
    )
    SELECT
        e.id,
        e.device_id,
        e.boot_id,
        e.seq,
        e.received_at,
        e.utc_time,
        e.uptime_ms,
        e.tag_uid,
        e.lat,
        e.lon,
        e.accuracy_m,
        e.hdop,
        e.sats,
        e.battery_mv,
        lb.action AS binding_action,
        lb.tag_kind AS tag_kind,
        lb.display_name AS tag_name,
        lb.club_category AS club_category
    FROM raw_events e
    LEFT JOIN latest_bindings lb
        ON lb.tag_uid = UPPER(e.tag_uid)
    WHERE e.id < :before_id
    ORDER BY e.id DESC
    LIMIT :limit_plus_one
    """
)


def list_events_in_tx(
    conn: Connection,
    *,
    limit: int = 50,
    before_id: int | None = None,
) -> dict[str, Any]:
    total = int(conn.execute(_COUNT_EVENTS_SQL).scalar_one())
    if before_id is None:
        rows = conn.execute(_LIST_EVENTS_FIRST_SQL, {"limit_plus_one": limit + 1}).all()
    else:
        rows = conn.execute(
            _LIST_EVENTS_BEFORE_SQL,
            {"before_id": before_id, "limit_plus_one": limit + 1},
        ).all()

    has_more = len(rows) > limit
    page_rows = rows[:limit]
    items: list[dict[str, Any]] = []
    for row in page_rows:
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

        items.append(
            {
                "id": int(row.id),
                "device_id": dev_id,
                "source": classify_device_source(dev_id),
                "boot_id": int(row.boot_id),
                "seq": int(row.seq),
                "received_at": format_utc_time(row.received_at),
                "utc_time": format_utc_time(row.utc_time),
                "uptime_ms": None if row.uptime_ms is None else int(row.uptime_ms),
                "tag_uid": str(row.tag_uid).upper(),
                "tag_name": tag_name,
                "tag_kind": tag_kind,
                "club_category": club_category,
                "tag_disabled": tag_disabled,
                "lat": None if row.lat is None else float(row.lat),
                "lon": None if row.lon is None else float(row.lon),
                "accuracy_m": None if row.accuracy_m is None else float(row.accuracy_m),
                "hdop": None if row.hdop is None else float(row.hdop),
                "sats": None if row.sats is None else int(row.sats),
                "battery_mv": None if row.battery_mv is None else int(row.battery_mv),
            }
        )

    next_before_id = items[-1]["id"] if has_more and items else None
    return {
        "items": items,
        "total": total,
        "next_before_id": next_before_id,
    }
