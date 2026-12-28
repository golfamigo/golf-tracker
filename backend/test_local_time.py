"""日期依使用者時區分組。"""

from datetime import datetime, timezone

from local_time import DEFAULT_TZ_NAME, reset_tz, tz, tz_name, use_tz, valid_tz_name


def test_unknown_or_hostile_names_fall_back():
    for value in (None, "", "Mars/Olympus", "../../etc/passwd", "/etc/localtime", "localtime", "right/UTC", "A" * 80):
        assert valid_tz_name(value) == DEFAULT_TZ_NAME


def test_old_browser_names_map_to_current_ones():
    assert valid_tz_name("Asia/Calcutta") == "Asia/Kolkata"
    assert valid_tz_name("Asia/Saigon") == "Asia/Ho_Chi_Minh"
    assert valid_tz_name("UTC") == "UTC"
    assert valid_tz_name("GMT") == "UTC"


def test_selected_zone_changes_the_calendar_date():
    moment = datetime(2026, 12, 20, 20, 0, tzinfo=timezone.utc)
    assert moment.astimezone(tz()).date().isoformat() == "2026-12-21"

    token = use_tz("America/New_York")
    try:
        assert tz_name() == "America/New_York"
        assert moment.astimezone(tz()).date().isoformat() == "2026-12-20"
    finally:
        reset_tz(token)
    assert tz_name() == DEFAULT_TZ_NAME
