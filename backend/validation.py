from dataclasses import dataclass
from datetime import datetime, timezone
import math
import re
from typing import Any

MAX_SAFE_INT = 9_007_199_254_740_991
MAX_BATCH_EVENTS = 100
MAX_REQUEST_BODY_BYTES = 1_048_576

# 嚴格比對整個字串（\A...\Z），拒絕任何尾隨換行或控制字元
PHONE_DEVICE_ID_RE = re.compile(
    r"\Aphone-[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\Z"
)
DEVICE_ID_RE = re.compile(r"\A[^\x00-\x1f\x7f]+\Z")
TAG_UID_RE = re.compile(r"\A(?:[0-9a-fA-F]{2})+\Z")
UTC_TIME_RE = re.compile(r"\A\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z\Z")

REQUIRED_EVENT_FIELDS = frozenset(
    {
        "boot_id",
        "seq",
        "uptime_ms",
        "utc_time",
        "tag_uid",
        "lat",
        "lon",
        "hdop",
        "sats",
        "battery_mv",
    }
)
ALLOWED_EVENT_FIELDS = REQUIRED_EVENT_FIELDS | {"accuracy_m"}


class ValidationError(ValueError):
    pass


@dataclass(frozen=True)
class ParsedEvent:
    boot_id: int
    seq: int
    uptime_ms: int | None
    utc_time: datetime | None
    tag_uid: str
    lat: float | None
    lon: float | None
    accuracy_m: float | None
    hdop: float | None
    sats: int | None
    battery_mv: int | None


def is_phone_device_id(device_id: str) -> bool:
    return isinstance(device_id, str) and bool(PHONE_DEVICE_ID_RE.match(device_id))


def classify_device_source(device_id: str) -> str:
    return "phone" if is_phone_device_id(device_id) else "hardware"


def _parse_int(value: Any, name: str, *, allow_null: bool) -> int | None:
    if value is None:
        if allow_null:
            return None
        raise ValidationError(f"{name} must be an integer")
    if isinstance(value, bool) or not isinstance(value, int):
        raise ValidationError(f"{name} must be an integer")
    if value < 0 or value > MAX_SAFE_INT:
        raise ValidationError(f"{name} out of range")
    return value


def _ensure_valid_utf8(value: str, name: str) -> str:
    try:
        value.encode("utf-8", errors="strict")
    except UnicodeEncodeError as exc:
        raise ValidationError(f"{name} contains invalid Unicode surrogate") from exc
    return value


def _parse_float(
    value: Any,
    name: str,
    *,
    min_val: float | None = None,
    max_val: float | None = None,
) -> float | None:
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValidationError(f"{name} must be a number or null")
    try:
        num = float(value)
    except OverflowError as exc:
        raise ValidationError(f"{name} out of float range") from exc
    if not math.isfinite(num):
        raise ValidationError(f"{name} must be finite")
    if min_val is not None and num < min_val:
        raise ValidationError(f"{name} below minimum")
    if max_val is not None and num > max_val:
        raise ValidationError(f"{name} above maximum")
    return num


def parse_utc_time(value: Any) -> datetime | None:
    if value is None:
        return None
    if not isinstance(value, str) or not UTC_TIME_RE.match(value):
        raise ValidationError("utc_time must be an ISO 8601 UTC string ending with Z")
    body = value[:-1]
    if "." in body:
        head, frac = body.split(".", 1)
        if len(frac) > 6:
            # 截斷至微秒前先檢查是否非零以免靜默失真；Python datetime 精度為微秒
            if any(ch != "0" for ch in frac[6:]):
                raise ValidationError("utc_time fractional seconds exceed microsecond precision")
            frac = frac[:6]
        else:
            frac = frac.ljust(6, "0")
        iso = f"{head}.{frac}+00:00"
    else:
        iso = f"{body}+00:00"
    try:
        dt = datetime.fromisoformat(iso)
    except ValueError as exc:
        raise ValidationError("utc_time is not a valid calendar date-time") from exc
    return dt.astimezone(timezone.utc)


def format_utc_time(value: datetime | None) -> str | None:
    if value is None:
        return None
    utc_dt = value.astimezone(timezone.utc)
    if utc_dt.microsecond:
        text = utc_dt.strftime("%Y-%m-%dT%H:%M:%S.%f").rstrip("0") + "Z"
        return text
    return utc_dt.strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_device_id(value: Any) -> str:
    if not isinstance(value, str) or not value or not DEVICE_ID_RE.match(value):
        raise ValidationError("device_id must be a non-empty single-line string")
    return _ensure_valid_utf8(value, "device_id")


def parse_tag_uid(value: Any) -> str:
    if not isinstance(value, str) or not TAG_UID_RE.match(value):
        raise ValidationError("tag_uid must be an even-length hex string without colons")
    return value.upper()


def parse_event_batch(payload: Any) -> tuple[str, list[ParsedEvent]]:
    if not isinstance(payload, dict):
        raise ValidationError("request body must be a JSON object")
    if set(payload.keys()) != {"device_id", "events"}:
        raise ValidationError("request body must contain only device_id and events")

    device_id = parse_device_id(payload["device_id"])
    raw_events = payload["events"]
    if not isinstance(raw_events, list) or len(raw_events) < 1 or len(raw_events) > MAX_BATCH_EVENTS:
        raise ValidationError("events must be an array of 1 to 100 items")

    phone = is_phone_device_id(device_id)
    parsed: list[ParsedEvent] = []

    for idx, item in enumerate(raw_events):
        if not isinstance(item, dict):
            raise ValidationError(f"events[{idx}] must be an object")
        keys = set(item.keys())
        if not REQUIRED_EVENT_FIELDS.issubset(keys):
            raise ValidationError(f"events[{idx}] missing required fields")
        if not keys.issubset(ALLOWED_EVENT_FIELDS):
            raise ValidationError(f"events[{idx}] contains disallowed fields")

        boot_id = _parse_int(item["boot_id"], "boot_id", allow_null=False)
        assert boot_id is not None
        if phone and boot_id != 0:
            raise ValidationError("phone events must have boot_id == 0")

        seq = _parse_int(item["seq"], "seq", allow_null=False)
        assert seq is not None

        uptime_ms = _parse_int(item["uptime_ms"], "uptime_ms", allow_null=phone)
        utc_time = parse_utc_time(item["utc_time"])
        if uptime_ms is None and utc_time is None:
            raise ValidationError("utc_time is required when uptime_ms is null")

        tag_uid = parse_tag_uid(item["tag_uid"])
        lat = _parse_float(item["lat"], "lat", min_val=-90.0, max_val=90.0)
        lon = _parse_float(item["lon"], "lon", min_val=-180.0, max_val=180.0)
        if (lat is None) != (lon is None):
            raise ValidationError("lat and lon must both be null or both be numbers")

        accuracy_m = _parse_float(item.get("accuracy_m", None), "accuracy_m", min_val=0.0)
        if lat is None and accuracy_m is not None:
            raise ValidationError("accuracy_m must be null when lat is null")

        hdop = _parse_float(item["hdop"], "hdop", min_val=0.0)
        sats = _parse_int(item["sats"], "sats", allow_null=True)
        battery_mv = _parse_int(item["battery_mv"], "battery_mv", allow_null=True)

        parsed.append(
            ParsedEvent(
                boot_id=boot_id,
                seq=seq,
                uptime_ms=uptime_ms,
                utc_time=utc_time,
                tag_uid=tag_uid,
                lat=lat,
                lon=lon,
                accuracy_m=accuracy_m,
                hdop=hdop,
                sats=sats,
                battery_mv=battery_mv,
            )
        )

    return device_id, parsed


def events_equivalent(left: ParsedEvent, right: ParsedEvent) -> bool:
    """依 api_contract.json v1.2 equivalence_rules 比對同鍵兩筆事件內容是否一致。"""
    return (
        left.tag_uid.upper() == right.tag_uid.upper()
        and left.utc_time == right.utc_time
        and left.uptime_ms == right.uptime_ms
        and left.lat == right.lat
        and left.lon == right.lon
        and left.accuracy_m == right.accuracy_m
        and left.hdop == right.hdop
        and left.sats == right.sats
        and left.battery_mv == right.battery_mv
    )
