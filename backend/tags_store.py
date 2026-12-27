"""第 3 步貼紙綁定驗證與 Append-Only 資料庫讀寫層。

規則：
- tag_bindings 只增不改、不刪、不清空，每張貼紙以 id 最大（最新）一筆為準。
- 寫入前以排序後的 pg_advisory_xact_lock 鎖定受影響之 tag_uid，避免競態與半套結果。
- 內容與目前狀態相同時不新增紀錄。
- 綁新貼紙與停用舊貼紙在同一交易執行，任一失敗整筆回滾。
"""

from dataclasses import dataclass
import json
from pathlib import Path
import re
from typing import Any
import unicodedata

from sqlalchemy import text
from sqlalchemy.engine import Connection

from validation import format_utc_time

CATALOG_PATH = Path(__file__).resolve().parent / "club_catalog.json"
CLUB_CATALOG: dict[str, Any] = json.loads(CATALOG_PATH.read_text(encoding="utf-8"))
VALID_CATEGORIES: frozenset[str] = frozenset(CLUB_CATALOG["categories"])
CLUBS_BY_CODE: dict[str, dict[str, Any]] = {
    item["code"]: item for item in CLUB_CATALOG["clubs"]
}
SORT_ORDER_BY_CODE: dict[str, int] = {
    item["code"]: int(item["sort_order"]) for item in CLUB_CATALOG["clubs"]
}

PENALTY_DISPLAY_NAME = "罰桿貼紙"
BUTTON_PENALTY_DISPLAY_NAME = "罰桿"


@dataclass(frozen=True)
class ButtonBinding:
    """手機按鍵記桿的內建綁定（不寫入 tag_bindings）。"""

    tag_name: str
    tag_kind: str  # "club" | "penalty"
    club_code: str | None
    club_category: str | None
    penalty_type: str | None = None
    penalty_strokes: int = 1


BUTTON_BINDINGS: dict[str, ButtonBinding] = {
    str(item["button_uid"]).upper(): ButtonBinding(
        str(item["name"]), "club", str(item["code"]), str(item["category"])
    )
    for item in CLUB_CATALOG["clubs"]
}
BUTTON_BINDINGS[str(CLUB_CATALOG["penalty_button_uid"]).upper()] = ButtonBinding(
    BUTTON_PENALTY_DISPLAY_NAME, "penalty", None, None
)


for _item in CLUB_CATALOG["penalty_types"]:
    BUTTON_BINDINGS[str(_item["button_uid"]).upper()] = ButtonBinding(
        str(_item["name"]), "penalty", None, None, str(_item["code"]), int(_item["strokes"])
    )


def button_binding(tag_uid: str) -> ButtonBinding | None:
    return BUTTON_BINDINGS.get(str(tag_uid).upper())


def penalty_info(tag_uid: str) -> tuple[str, int]:
    """(罰桿類型, 加幾桿)；實體貼紙與舊版罰桿按鍵歸為 other、加 1 桿。"""
    button = button_binding(tag_uid)
    if button is None or button.penalty_type is None:
        return "other", 1
    return button.penalty_type, button.penalty_strokes
MAX_CUSTOM_NAME_LEN = 20
MAX_DEACTIVATE_TARGETS = 20
MAX_TAG_REQUEST_BYTES = 16 * 1024

_TAG_UID_RE = re.compile(r"\A(?:[0-9a-fA-F]{2})+\Z")


class TagValidationError(ValueError):
    """Raised when a tag UID or tag binding request body is invalid (HTTP 400)."""


class TagBindingConflictError(Exception):
    """Raised when tag state does not allow the requested transition (HTTP 409)."""


@dataclass(frozen=True)
class ParsedTagSaveRequest:
    tag_uid: str
    binding_type: str  # "club" | "penalty" | "unbind"
    tag_kind: str | None  # "club" | "penalty" | None
    club_code: str | None
    display_name: str | None
    club_category: str | None
    deactivate_tag_uids: tuple[str, ...]


def _ensure_valid_utf8(value: str, field: str) -> None:
    try:
        value.encode("utf-8", errors="strict")
    except UnicodeEncodeError as exc:
        raise TagValidationError(f"{field} contains invalid unicode") from exc


def normalize_and_validate_tag_uid(raw_uid: Any, field: str = "tag_uid") -> str:
    if not isinstance(raw_uid, str):
        raise TagValidationError(f"{field} must be a string")
    _ensure_valid_utf8(raw_uid, field)
    if not _TAG_UID_RE.match(raw_uid):
        raise TagValidationError(f"{field} must be even-length hex without colons")
    return raw_uid.upper()


def validate_custom_club_name(raw_name: Any) -> str:
    if not isinstance(raw_name, str):
        raise TagValidationError("custom_name must be a string")
    _ensure_valid_utf8(raw_name, "custom_name")
    for ch in raw_name:
        code = ord(ch)
        cat = unicodedata.category(ch)
        if code < 0x20 or (0x7F <= code <= 0x9F) or cat in {"Cc", "Cf", "Zl", "Zp"}:
            raise TagValidationError("custom_name must not contain control characters")
    trimmed = raw_name.strip()
    if not (1 <= len(trimmed) <= MAX_CUSTOM_NAME_LEN):
        raise TagValidationError("custom_name must be 1 to 20 characters after trimming")
    return trimmed


def _parse_deactivate_targets(raw_targets: Any, self_uid: str) -> tuple[str, ...]:
    if raw_targets is None:
        return ()
    if not isinstance(raw_targets, list):
        raise TagValidationError("deactivate_tag_uids must be a list")
    if len(raw_targets) > MAX_DEACTIVATE_TARGETS:
        raise TagValidationError("deactivate_tag_uids exceeds limit")
    normalized: list[str] = []
    seen: set[str] = set()
    for item in raw_targets:
        uid = normalize_and_validate_tag_uid(item, "deactivate_tag_uids[]")
        if uid == self_uid:
            raise TagValidationError("deactivate_tag_uids cannot include target tag_uid")
        if uid in seen:
            raise TagValidationError("deactivate_tag_uids contains duplicate tag_uid")
        seen.add(uid)
        normalized.append(uid)
    return tuple(normalized)


def parse_tag_save_payload(raw_uid: Any, payload: Any) -> ParsedTagSaveRequest:
    tag_uid = normalize_and_validate_tag_uid(raw_uid)
    if not isinstance(payload, dict):
        raise TagValidationError("body must be a JSON object")

    binding_type = payload.get("binding_type")
    if not isinstance(binding_type, str) or binding_type not in {"club", "penalty", "unbind"}:
        raise TagValidationError("invalid binding_type")

    if binding_type == "unbind":
        if set(payload.keys()) != {"binding_type"}:
            raise TagValidationError("unexpected fields for unbind")
        return ParsedTagSaveRequest(
            tag_uid=tag_uid,
            binding_type="unbind",
            tag_kind=None,
            club_code=None,
            display_name=None,
            club_category=None,
            deactivate_tag_uids=(),
        )

    if binding_type == "penalty":
        allowed = {"binding_type", "deactivate_tag_uids"}
        if not set(payload.keys()).issubset(allowed):
            raise TagValidationError("unexpected fields for penalty")
        targets = _parse_deactivate_targets(payload.get("deactivate_tag_uids"), tag_uid)
        return ParsedTagSaveRequest(
            tag_uid=tag_uid,
            binding_type="penalty",
            tag_kind="penalty",
            club_code=None,
            display_name=PENALTY_DISPLAY_NAME,
            club_category=None,
            deactivate_tag_uids=targets,
        )

    # binding_type == "club"
    has_code = "club_code" in payload
    has_custom = "custom_name" in payload or "club_category" in payload
    if has_code and has_custom:
        raise TagValidationError("cannot specify both club_code and custom_name")

    if has_code:
        allowed = {"binding_type", "club_code", "deactivate_tag_uids"}
        if not set(payload.keys()).issubset(allowed):
            raise TagValidationError("unexpected fields for built-in club")
        raw_code = payload.get("club_code")
        if not isinstance(raw_code, str):
            raise TagValidationError("club_code must be a string")
        _ensure_valid_utf8(raw_code, "club_code")
        club = CLUBS_BY_CODE.get(raw_code)
        if club is None:
            raise TagValidationError("unknown club_code")
        targets = _parse_deactivate_targets(payload.get("deactivate_tag_uids"), tag_uid)
        return ParsedTagSaveRequest(
            tag_uid=tag_uid,
            binding_type="club",
            tag_kind="club",
            club_code=str(club["code"]),
            display_name=str(club["name"]),
            club_category=str(club["category"]),
            deactivate_tag_uids=targets,
        )

    allowed = {"binding_type", "custom_name", "club_category", "deactivate_tag_uids"}
    if not {"custom_name", "club_category"}.issubset(payload.keys()) or not set(
        payload.keys()
    ).issubset(allowed):
        raise TagValidationError("custom club requires custom_name and club_category")

    custom_name = validate_custom_club_name(payload.get("custom_name"))
    club_category = payload.get("club_category")
    if not isinstance(club_category, str) or club_category not in VALID_CATEGORIES:
        raise TagValidationError("invalid club_category")
    targets = _parse_deactivate_targets(payload.get("deactivate_tag_uids"), tag_uid)
    return ParsedTagSaveRequest(
        tag_uid=tag_uid,
        binding_type="club",
        tag_kind="club",
        club_code=None,
        display_name=custom_name,
        club_category=club_category,
        deactivate_tag_uids=targets,
    )


_LOCK_TAG_SQL = text("SELECT pg_advisory_xact_lock(hashtextextended(:tag_uid, 0))")

_LATEST_BINDING_FOR_UID_SQL = text(
    """
    SELECT
        id,
        tag_uid,
        action,
        tag_kind,
        club_code,
        display_name,
        club_category,
        created_at
    FROM tag_bindings
    WHERE tag_uid = :tag_uid
    ORDER BY id DESC
    LIMIT 1
    """
)

_EVENT_COUNT_FOR_UID_SQL = text(
    """
    SELECT COUNT(*)
    FROM raw_events
    WHERE UPPER(tag_uid) = :tag_uid
    """
)

_INSERT_BINDING_SQL = text(
    """
    INSERT INTO tag_bindings (
        tag_uid,
        action,
        tag_kind,
        club_code,
        display_name,
        club_category
    )
    VALUES (
        :tag_uid,
        :action,
        :tag_kind,
        :club_code,
        :display_name,
        :club_category
    )
    RETURNING
        id,
        tag_uid,
        action,
        tag_kind,
        club_code,
        display_name,
        club_category,
        created_at
    """
)

_LIST_TAGS_SQL = text(
    """
    WITH latest_bindings AS (
        SELECT DISTINCT ON (tag_uid)
            tag_uid,
            action,
            tag_kind,
            club_code,
            display_name,
            club_category,
            created_at
        FROM tag_bindings
        ORDER BY tag_uid, id DESC
    ),
    event_counts AS (
        SELECT
            UPPER(tag_uid) AS tag_uid,
            COUNT(*)::BIGINT AS event_count
        FROM raw_events
        GROUP BY UPPER(tag_uid)
    )
    SELECT
        COALESCE(lb.tag_uid, ec.tag_uid) AS tag_uid,
        lb.action AS action,
        lb.tag_kind AS tag_kind,
        lb.club_code AS club_code,
        lb.display_name AS display_name,
        lb.club_category AS club_category,
        lb.created_at AS created_at,
        COALESCE(ec.event_count, 0)::BIGINT AS event_count
    FROM latest_bindings lb
    FULL OUTER JOIN event_counts ec
        ON lb.tag_uid = ec.tag_uid
    WHERE (lb.action IN ('bind', 'deactivate'))
       OR COALESCE(ec.event_count, 0) > 0
    """
)


def _row_to_tag_item(
    *,
    tag_uid: str,
    action: str | None,
    tag_kind: str | None,
    club_code: str | None,
    display_name: str | None,
    club_category: str | None,
    created_at: Any,
    event_count: int,
) -> dict[str, Any]:
    if action == "bind":
        status = "active"
    elif action == "deactivate":
        status = "disabled"
    else:
        status = "unbound"
        tag_kind = None
        club_code = None
        display_name = None
        club_category = None

    return {
        "tag_uid": tag_uid.upper(),
        "status": status,
        "tag_kind": tag_kind,
        "club_code": club_code,
        "display_name": display_name,
        "club_category": club_category,
        "event_count": int(event_count),
        "updated_at": format_utc_time(created_at) if created_at is not None else None,
    }


def _tag_sort_key(item: dict[str, Any]) -> tuple[Any, ...]:
    status = item["status"]
    if status == "active":
        group = 0
        kind_rank = 1 if item["tag_kind"] == "penalty" else 0
        catalog_rank = (
            SORT_ORDER_BY_CODE.get(item["club_code"], 10_000)
            if item["club_code"] is not None
            else 5_000
        )
        return (group, kind_rank, catalog_rank, item["display_name"] or "", item["tag_uid"])
    if status == "unbound":
        return (1, -int(item["event_count"]), item["tag_uid"])
    return (2, item["display_name"] or "", item["tag_uid"])


def _lock_uids(conn: Connection, uids: list[str]) -> None:
    for uid in sorted(set(uids)):
        conn.execute(_LOCK_TAG_SQL, {"tag_uid": uid})


def list_tags_in_tx(conn: Connection) -> dict[str, Any]:
    rows = conn.execute(_LIST_TAGS_SQL).all()
    items = [
        _row_to_tag_item(
            tag_uid=str(row.tag_uid),
            action=row.action,
            tag_kind=row.tag_kind,
            club_code=row.club_code,
            display_name=row.display_name,
            club_category=row.club_category,
            created_at=row.created_at,
            event_count=int(row.event_count),
        )
        for row in rows
    ]
    # 按鍵記桿的保留識別碼不是實體貼紙，未手動綁定時不列在「我的球桿」
    items = [
        item
        for item in items
        if not (item["status"] == "unbound" and button_binding(item["tag_uid"]))
    ]
    items.sort(key=_tag_sort_key)
    return {"tags": items}


def save_tag_binding_in_tx(
    conn: Connection,
    req: ParsedTagSaveRequest,
) -> dict[str, Any]:
    _lock_uids(conn, [req.tag_uid, *req.deactivate_tag_uids])

    current_target = conn.execute(
        _LATEST_BINDING_FOR_UID_SQL, {"tag_uid": req.tag_uid}
    ).first()

    is_correcting_disabled = (
        req.binding_type in {"club", "penalty"}
        and current_target is not None
        and current_target.action == "deactivate"
    )
    if is_correcting_disabled and req.deactivate_tag_uids:
        raise TagBindingConflictError(
            "cannot deactivate other tags while correcting a disabled tag"
        )

    # 先驗證全部待停用舊貼紙目前皆為使用中（任一不符合即拋 409，整筆交易回滾）
    to_deactivate_rows: list[Any] = []
    for old_uid in req.deactivate_tag_uids:
        old_row = conn.execute(_LATEST_BINDING_FOR_UID_SQL, {"tag_uid": old_uid}).first()
        if old_row is None or old_row.action != "bind":
            raise TagBindingConflictError("deactivate target not active")
        to_deactivate_rows.append(old_row)

    target_changed = False
    if req.binding_type == "unbind":
        is_already_unbound = current_target is None or current_target.action == "unbind"
        if not is_already_unbound:
            current_target = conn.execute(
                _INSERT_BINDING_SQL,
                {
                    "tag_uid": req.tag_uid,
                    "action": "unbind",
                    "tag_kind": None,
                    "club_code": None,
                    "display_name": None,
                    "club_category": None,
                },
            ).one()
            target_changed = True
    else:
        # 更正已停用貼紙時只改名稱與分類，維持 deactivate 狀態；只有按「恢復」才重新啟用
        next_action = "deactivate" if is_correcting_disabled else "bind"
        is_identical = (
            current_target is not None
            and current_target.action == next_action
            and current_target.tag_kind == req.tag_kind
            and current_target.club_code == req.club_code
            and current_target.display_name == req.display_name
            and current_target.club_category == req.club_category
        )
        if not is_identical:
            current_target = conn.execute(
                _INSERT_BINDING_SQL,
                {
                    "tag_uid": req.tag_uid,
                    "action": next_action,
                    "tag_kind": req.tag_kind,
                    "club_code": req.club_code,
                    "display_name": req.display_name,
                    "club_category": req.club_category,
                },
            ).one()
            target_changed = True

    deactivated: list[str] = []
    for old_row in to_deactivate_rows:
        conn.execute(
            _INSERT_BINDING_SQL,
            {
                "tag_uid": str(old_row.tag_uid),
                "action": "deactivate",
                "tag_kind": old_row.tag_kind,
                "club_code": old_row.club_code,
                "display_name": old_row.display_name,
                "club_category": old_row.club_category,
            },
        )
        deactivated.append(str(old_row.tag_uid).upper())

    event_count = int(
        conn.execute(_EVENT_COUNT_FOR_UID_SQL, {"tag_uid": req.tag_uid}).scalar_one()
    )
    item = _row_to_tag_item(
        tag_uid=req.tag_uid,
        action=None if current_target is None else str(current_target.action),
        tag_kind=None if current_target is None else current_target.tag_kind,
        club_code=None if current_target is None else current_target.club_code,
        display_name=None if current_target is None else current_target.display_name,
        club_category=None if current_target is None else current_target.club_category,
        created_at=None if current_target is None else current_target.created_at,
        event_count=event_count,
    )
    return {
        "tag": item,
        "deactivated_tag_uids": deactivated,
        "changed": target_changed or bool(deactivated),
    }


def deactivate_tag_in_tx(conn: Connection, raw_uid: str) -> dict[str, Any]:
    tag_uid = normalize_and_validate_tag_uid(raw_uid)
    _lock_uids(conn, [tag_uid])

    current = conn.execute(_LATEST_BINDING_FOR_UID_SQL, {"tag_uid": tag_uid}).first()
    if current is None or current.action == "unbind":
        raise TagBindingConflictError("tag is not bound")

    changed = False
    if current.action == "bind":
        current = conn.execute(
            _INSERT_BINDING_SQL,
            {
                "tag_uid": tag_uid,
                "action": "deactivate",
                "tag_kind": current.tag_kind,
                "club_code": current.club_code,
                "display_name": current.display_name,
                "club_category": current.club_category,
            },
        ).one()
        changed = True

    event_count = int(
        conn.execute(_EVENT_COUNT_FOR_UID_SQL, {"tag_uid": tag_uid}).scalar_one()
    )
    item = _row_to_tag_item(
        tag_uid=tag_uid,
        action=str(current.action),
        tag_kind=current.tag_kind,
        club_code=current.club_code,
        display_name=current.display_name,
        club_category=current.club_category,
        created_at=current.created_at,
        event_count=event_count,
    )
    return {"tag": item, "changed": changed}


def reactivate_tag_in_tx(conn: Connection, raw_uid: str) -> dict[str, Any]:
    tag_uid = normalize_and_validate_tag_uid(raw_uid)
    _lock_uids(conn, [tag_uid])

    current = conn.execute(_LATEST_BINDING_FOR_UID_SQL, {"tag_uid": tag_uid}).first()
    if current is None or current.action == "unbind":
        raise TagBindingConflictError("tag is not bound")

    changed = False
    if current.action == "deactivate":
        current = conn.execute(
            _INSERT_BINDING_SQL,
            {
                "tag_uid": tag_uid,
                "action": "bind",
                "tag_kind": current.tag_kind,
                "club_code": current.club_code,
                "display_name": current.display_name,
                "club_category": current.club_category,
            },
        ).one()
        changed = True

    event_count = int(
        conn.execute(_EVENT_COUNT_FOR_UID_SQL, {"tag_uid": tag_uid}).scalar_one()
    )
    item = _row_to_tag_item(
        tag_uid=tag_uid,
        action=str(current.action),
        tag_kind=current.tag_kind,
        club_code=current.club_code,
        display_name=current.display_name,
        club_category=current.club_category,
        created_at=current.created_at,
        event_count=event_count,
    )
    return {"tag": item, "changed": changed}
