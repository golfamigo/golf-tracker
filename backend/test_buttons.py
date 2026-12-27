"""手機按鍵記桿的保留識別碼：伺服器不需綁定即認得，並照常計桿。"""

from datetime import datetime, timezone
from types import SimpleNamespace

from scorecard_store import _row_to_scorecard_input_event, compute_round_scorecard
from tags_store import BUTTON_BINDINGS, CLUB_CATALOG, button_binding


def _row(event_id: int, tag_uid: str, **binding):
    stamp = datetime(2026, 12, 28, 1, event_id, tzinfo=timezone.utc)
    values = dict(
        id=event_id,
        device_id="phone-11111111-2222-4333-8444-555555555555",
        boot_id=0,
        seq=event_id,
        received_at=stamp,
        utc_time=stamp,
        tag_uid=tag_uid,
        original_lat=None,
        original_lon=None,
        accuracy_m=None,
        hdop=None,
        position_updated_at=None,
        visibility_updated_at=None,
        override_updated_at=None,
    )
    values.update(binding)
    return SimpleNamespace(**values)


def _uid(code: str) -> str:
    return next(c["button_uid"] for c in CLUB_CATALOG["clubs"] if c["code"] == code)


def test_button_ids_are_unique_and_cannot_be_physical_nfc_uids():
    assert len(BUTTON_BINDINGS) == len(CLUB_CATALOG["clubs"]) + 1
    assert all(len(uid) == 12 for uid in BUTTON_BINDINGS)
    assert button_binding("04AABBCCDDEE01") is None


def test_button_events_count_without_any_tag_binding():
    events = [
        _row_to_scorecard_input_event(_row(1, _uid("1W"))),
        _row_to_scorecard_input_event(_row(2, _uid("PT"))),
        _row_to_scorecard_input_event(
            _row(3, CLUB_CATALOG["penalty_button_uid"])
        ),
    ]
    assert [e["tag_kind"] for e in events] == ["club", "club", "penalty"]
    assert events[1]["club_category"] == "putter"
    for event in events:
        event["manual_hole"] = 1
        event["is_hole_overridden"] = True

    card = compute_round_scorecard(events, [], {}, {})
    hole = next(h for h in card["holes"] if h["hole_number"] == 1)
    assert (hole["strokes"], hole["putts"], hole["penalty_strokes"]) == (3, 1, 1)


def test_explicit_binding_still_wins():
    event = _row_to_scorecard_input_event(
        _row(
            1,
            _uid("1W"),
            binding_action="bind",
            tag_name="自訂",
            tag_kind="club",
            club_code=None,
            club_category="iron",
        )
    )
    assert (event["tag_name"], event["club_category"]) == ("自訂", "iron")
