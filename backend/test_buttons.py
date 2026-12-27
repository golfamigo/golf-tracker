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
    assert len(BUTTON_BINDINGS) == len(CLUB_CATALOG["clubs"]) + len(CLUB_CATALOG["penalty_types"]) + 1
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


def _manual(event_id: int, uid: str):
    event = _row_to_scorecard_input_event(_row(event_id, uid))
    event["manual_hole"] = None
    event["is_hole_overridden"] = False
    return event


def _type_uid(name: str) -> str:
    return next(t["button_uid"] for t in CLUB_CATALOG["penalty_types"] if t["name"] == name)


def test_penalty_types_add_their_strokes_without_a_course_map():
    events = [
        _manual(1, _uid("1W")),
        _manual(2, _type_uid("OB +2")),
        _manual(3, _uid("7I")),
        _manual(4, _uid("PT")),
        _manual(5, _uid("PT")),
        # 推桿之後的下一支球桿換洞
        _manual(6, _uid("1W")),
        _manual(7, _type_uid("下水")),
        _manual(8, _uid("PT")),
    ]
    assert events[1]["tag_name"] == "OB +2"

    card = compute_round_scorecard(events, [], {}, {})
    first, second = card["holes"][0], card["holes"][1]
    assert (first["strokes"], first["putts"], first["penalty_strokes"]) == (6, 2, 2)
    assert (second["strokes"], second["putts"], second["penalty_strokes"]) == (3, 1, 1)
    assert card["summary"]["total"]["strokes"] == 9
    assert card["course_status"] == "unknown_course"
    assert card["summary"]["total"]["to_par"] is None
