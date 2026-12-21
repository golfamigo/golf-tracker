"""第 4 步「衛星地圖」後端與資料庫整合測試。

- 單元／ASGI 測試：權限隔離（拒絕未登入、硬體 API_KEY／Bearer、錯誤 Origin）、
  日期跨午夜計算（Asia/Taipei）、球面距離已知答案與整數進位規則、輸入型別與邊界驗證（400）。
- 資料庫整合測試（僅於 GitHub CI 臨時本機 PostGIS golf_ci_test 執行，CI 中不得跳過）：
  003 Append-Only 觸發器與 golf_app 權限、跨午夜歸日、同時間依 id 排序、utc_time 為空依 received_at 歸日不連線、
  移動與還原／隱藏與顯示各自獨立且重算碼數、404／409 防呆、並發寫入序列化、回應通過 web_api_contract v1.2 驗證。
"""

import asyncio
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import json
import math
import os
from pathlib import Path

import httpx
from jsonschema import Draft202012Validator as Validator
import psycopg
import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import SQLAlchemyError

from main import app, login_rate_limiter
from map_store import (
    EARTH_RADIUS_M,
    METERS_PER_YARD,
    MapValidationError,
    compute_segments,
    meters_to_display_yards,
    parse_adjustment_payload,
    parse_event_id,
    parse_map_date,
    spherical_distance_meters,
    spherical_distance_yards,
)
from security import COOKIE_NAME, create_session_token, hash_password
from test_step2 import (
    ALLOWED_ORIGIN,
    PHONE_ID,
    TEST_API_KEY,
    TEST_SESSION_SECRET,
    TEST_WEB_PASS,
    _db_tests_enabled,
    _login_cookie,
    _require_db_url,
    _reset_raw_events_via_admin,
    _sample_hw_event,
    _sample_phone_event,
)

REPO_ROOT = Path(__file__).resolve().parents[1]
WEB_CONTRACT = json.loads((REPO_ROOT / "shared" / "web_api_contract.json").read_text(encoding="utf-8"))


def _req(method: str, path: str, **kwargs) -> httpx.Response:
    async def run():
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="https://golf.fatelie.com") as client:
            return await client.request(method, path, **kwargs)

    return asyncio.run(run())


@pytest.fixture
def configured_step4_auth(monkeypatch):
    login_rate_limiter.reset()
    monkeypatch.setenv("API_KEY", TEST_API_KEY)
    monkeypatch.setenv("SESSION_SECRET", TEST_SESSION_SECRET)
    monkeypatch.setenv("WEB_PASSWORD_HASH", hash_password(TEST_WEB_PASS))
    monkeypatch.setenv("ALLOWED_ORIGIN", ALLOWED_ORIGIN)
    yield
    login_rate_limiter.reset()


def test_step4_auth_and_origin_enforcement(configured_step4_auth):
    cookie = create_session_token(TEST_SESSION_SECRET)
    hw_x_api = {"X-API-Key": TEST_API_KEY}
    hw_x_api_origin = {"X-API-Key": TEST_API_KEY, "Origin": ALLOWED_ORIGIN}
    hw_bearer = {"Authorization": f"Bearer {TEST_API_KEY}"}
    hw_bearer_origin = {"Authorization": f"Bearer {TEST_API_KEY}", "Origin": ALLOWED_ORIGIN}
    bad_origin_cookie = {"Origin": "https://evil.example", "Cookie": f"{COOKIE_NAME}={cookie}"}
    no_origin_cookie = {"Cookie": f"{COOKIE_NAME}={cookie}"}

    # 1. GET /api/v1/map/days 與 GET /api/v1/map/days/{date}：未登入與硬體金鑰均回 401
    for path in ("/api/v1/map/days", "/api/v1/map/days/2026-12-21"):
        for hdrs in ({}, hw_x_api, hw_x_api_origin, hw_bearer, hw_bearer_origin):
            r = _req("GET", path, headers=hdrs)
            assert r.status_code == 401
            assert r.headers.get("cache-control") == "no-store"

    # 2. POST /api/v1/events/{id}/adjustments：硬體金鑰（無論有無 Origin）一律 401
    for hdrs in (hw_x_api, hw_x_api_origin, hw_bearer, hw_bearer_origin):
        r = _req("POST", "/api/v1/events/1/adjustments", headers=hdrs, json={"action": "hide"})
        assert r.status_code == 401
        assert r.headers.get("cache-control") == "no-store"

    # 3. 寫入缺少或錯誤 Origin 回 403；正確 Origin 但未登入回 401
    for hdrs in (bad_origin_cookie, no_origin_cookie, {}):
        r = _req("POST", "/api/v1/events/1/adjustments", headers=hdrs, json={"action": "hide"})
        assert r.status_code == 403
        assert r.headers.get("cache-control") == "no-store"

    r_no_cookie = _req(
        "POST",
        "/api/v1/events/1/adjustments",
        headers={"Origin": ALLOWED_ORIGIN},
        json={"action": "hide"},
    )
    assert r_no_cookie.status_code == 401
    assert r_no_cookie.headers.get("cache-control") == "no-store"


def test_step4_input_validation_and_type_errors(configured_step4_auth):
    cookie = create_session_token(TEST_SESSION_SECRET)
    get_hdrs = {"Cookie": f"{COOKIE_NAME}={cookie}"}
    post_hdrs = {
        "Origin": ALLOWED_ORIGIN,
        "Cookie": f"{COOKIE_NAME}={cookie}",
        "Content-Type": "application/json",
    }

    # 多餘 query 參數回 400
    assert _req("GET", "/api/v1/map/days?extra=1", headers=get_hdrs).status_code == 400
    assert _req("GET", "/api/v1/map/days/2026-12-21?extra=1", headers=get_hdrs).status_code == 400

    # 錯誤日期格式、不存在的日曆日與極端邊界日期（0001-01-01、9999-12-31）一律回 400，不得回 500
    for bad_date in (
        "0000-01-01",
        "0001-01-01",
        "9999-12-31",
        "2026-02-30",
        "2026-13-01",
        "2026-12-32",
        "20261221",
        "abc",
        "2026-12-21%0A",
    ):
        r = _req("GET", f"/api/v1/map/days/{bad_date}", headers=get_hdrs)
        assert r.status_code == 400, f"expected 400 for {bad_date}, got {r.status_code}"

    for extreme_date in ("0001-01-01", "9999-12-31"):
        with pytest.raises(MapValidationError):
            parse_map_date(extreme_date)

    # 錯誤 event_id 回 400
    for bad_id in ("0", "-1", "abc", "1.5", "9007199254740992", "1%0A"):
        r = _req("POST", f"/api/v1/events/{bad_id}/adjustments", headers=post_hdrs, json={"action": "hide"})
        assert r.status_code == 400, f"expected 400 for event_id={bad_id}, got {r.status_code}"

    # 錯誤 payload 型別、缺欄、多欄、越界、非空座標配非 move 動作一律回 400
    bad_payloads = [
        [],
        "hide",
        {},
        {"action": None},
        {"action": 123},
        {"action": "delete"},
        {"action": "move"},
        {"action": "move", "lat": 25.0},
        {"action": "move", "lat": None, "lon": 121.0},
        {"action": "move", "lat": True, "lon": 121.0},
        {"action": "move", "lat": "25.0", "lon": 121.0},
        {"action": "move", "lat": 90.0001, "lon": 121.0},
        {"action": "move", "lat": -90.0001, "lon": 121.0},
        {"action": "move", "lat": 25.0, "lon": 180.0001},
        {"action": "move", "lat": 25.0, "lon": -180.0001},
        {"action": "move", "lat": 25.0, "lon": 121.0, "extra": 1},
        {"action": "reset", "lat": 25.0, "lon": 121.0},
        {"action": "hide", "lat": 25.0},
        {"action": "show", "lon": 121.0},
        {"action": "hide", "extra": True},
    ]
    for bad in bad_payloads:
        r = _req("POST", "/api/v1/events/1/adjustments", headers=post_hdrs, json=bad)
        assert r.status_code == 400, f"expected 400 for payload={bad!r}, got {r.status_code}"

    # JSON NaN / Infinity 必須被拒回 400
    for raw_bad in (
        b'{"action":"move","lat":NaN,"lon":121.0}',
        b'{"action":"move","lat":25.0,"lon":Infinity}',
        b'{"action":"move","lat":-Infinity,"lon":121.0}',
    ):
        r = _req("POST", "/api/v1/events/1/adjustments", headers=post_hdrs, content=raw_bad)
        assert r.status_code == 400

    # 直接單元驗證 parser 邊界
    assert parse_event_id("1") == 1
    assert parse_adjustment_payload("5", {"action": "reset", "lat": None, "lon": None}).action == "reset"
    with pytest.raises(MapValidationError):
        parse_event_id(True)


def test_step4_taipei_midnight_bucketing_and_known_distance_answers():
    # Asia/Taipei (UTC+8) 跨午夜區間：2026-12-21 00:00+08 = 2026-12-20T16:00:00Z
    norm, start_utc, end_utc = parse_map_date("2026-12-21")
    assert norm == "2026-12-21"
    assert start_utc == datetime(2026, 12, 20, 16, 0, 0, tzinfo=timezone.utc)
    assert end_utc == datetime(2026, 12, 21, 16, 0, 0, tzinfo=timezone.utc)

    # 球面距離已知答案檢查
    assert spherical_distance_meters(24.88032, 121.15704, 24.88032, 121.15704) == 0.0
    assert spherical_distance_yards(24.88032, 121.15704, 24.88032, 121.15704) == 0

    # 1 度緯度弧長 = (pi/180) * 6371008.8 = 111195.0802335... m -> 121604 碼
    one_deg_m = spherical_distance_meters(0.0, 0.0, 1.0, 0.0)
    assert abs(one_deg_m - (math.pi / 180.0) * EARTH_RADIUS_M) < 1e-6
    assert spherical_distance_yards(0.0, 0.0, 1.0, 0.0) == 121604

    # 赤道上 0.001 度經度 = 111.19508 m -> 121.604 碼 -> 122 碼
    assert spherical_distance_yards(0.0, 0.0, 0.0, 0.001) == 122

    # 高爾夫短推與開球距離（精準 2.5 碼採 half-up 進位至 3 碼，與 JS Math.round 一致）
    assert meters_to_display_yards(2.5 * METERS_PER_YARD) == 3
    assert meters_to_display_yards(1.5 * METERS_PER_YARD) == 2
    assert meters_to_display_yards(200.0 * METERS_PER_YARD) == 200

    # 已知高爾夫開球（約 250 公尺 = 273 碼）
    dlat_250m = math.degrees(250.0 / EARTH_RADIUS_M)
    assert spherical_distance_yards(24.88032, 121.15704, 24.88032 + dlat_250m, 121.15704) == 273

    # compute_segments 跳過隱藏與無定位點，保留罰桿與未綁定點
    events = [
        {
            "id": 1,
            "utc_time": "2026-12-21T00:00:00Z",
            "has_location": True,
            "is_hidden": False,
            "current_lat": 24.8800,
            "current_lon": 121.1570,
        },
        {
            "id": 2,
            "utc_time": "2026-12-21T00:01:00Z",
            "has_location": False,
            "is_hidden": False,
            "current_lat": None,
            "current_lon": None,
        },
        {
            "id": 3,
            "utc_time": "2026-12-21T00:02:00Z",
            "has_location": True,
            "is_hidden": True,
            "current_lat": 24.8810,
            "current_lon": 121.1570,
        },
        {
            "id": 4,
            "utc_time": "2026-12-21T00:03:00Z",
            "has_location": True,
            "is_hidden": False,
            "current_lat": 24.8800 + dlat_250m,
            "current_lon": 121.1570,
        },
    ]
    segs = compute_segments(events)
    assert len(segs) == 1
    assert segs[0]["from_event_id"] == 1
    assert segs[0]["to_event_id"] == 4
    assert segs[0]["distance_yards"] == 273


def _count_adjustment_rows() -> int:
    engine = create_engine(make_url(_require_db_url()).set(drivername="postgresql+psycopg"))
    try:
        with engine.connect() as conn:
            return int(conn.execute(text("SELECT COUNT(*) FROM event_adjustments")).scalar_one())
    finally:
        engine.dispose()


@pytest.mark.skipif(not _db_tests_enabled(), reason="DATABASE_URL missing (CI PostGIS only)")
def test_db_event_adjustments_append_only_and_permissions(configured_step4_auth):
    _reset_raw_events_via_admin()
    cookie = _login_cookie()
    auth_hdrs = {"Origin": ALLOWED_ORIGIN, "Cookie": f"{COOKIE_NAME}={cookie}"}

    # 先上傳一筆有座標事件
    r_up = _req(
        "POST",
        "/api/v1/events",
        headers=auth_hdrs,
        json={
            "device_id": PHONE_ID,
            "events": [
                _sample_phone_event(
                    1,
                    utc_time="2026-12-21T01:00:00Z",
                    lat=24.88032,
                    lon=121.15704,
                )
            ],
        },
    )
    assert r_up.status_code == 200

    r_move = _req(
        "POST",
        "/api/v1/events/1/adjustments",
        headers=auth_hdrs,
        json={"action": "move", "lat": 24.8805, "lon": 121.1572},
    )
    assert r_move.status_code == 200
    assert _count_adjustment_rows() == 1

    # 1. golf_app 權限僅有 INSERT,SELECT，三個阻擋觸發器皆存在
    app_engine = create_engine(make_url(_require_db_url()).set(drivername="postgresql+psycopg"))
    try:
        with app_engine.connect() as conn:
            grants = conn.execute(
                text(
                    "SELECT string_agg(privilege_type, ',' ORDER BY privilege_type) "
                    "FROM information_schema.role_table_grants "
                    "WHERE table_schema = 'public' AND table_name = 'event_adjustments' "
                    "AND grantee = 'golf_app'"
                )
            ).scalar_one()
            assert grants == "INSERT,SELECT"

            trig_count = int(
                conn.execute(
                    text(
                        "SELECT COUNT(*) FROM pg_trigger "
                        "WHERE tgrelid = 'public.event_adjustments'::regclass AND NOT tgisinternal"
                    )
                ).scalar_one()
            )
            assert trig_count == 3

        for stmt in (
            "UPDATE event_adjustments SET lat = 0.0",
            "DELETE FROM event_adjustments",
            "TRUNCATE TABLE event_adjustments",
        ):
            with pytest.raises(SQLAlchemyError):
                with app_engine.begin() as conn:
                    conn.execute(text(stmt))
    finally:
        app_engine.dispose()

    # 2. 連 superuser 也會被 Append-Only 觸發器阻擋
    admin_url = os.environ["ADMIN_DATABASE_URL"]
    for stmt in (
        "UPDATE event_adjustments SET action = 'hide'",
        "DELETE FROM event_adjustments",
        "TRUNCATE TABLE event_adjustments",
    ):
        with pytest.raises(psycopg.Error):
            with psycopg.connect(admin_url, autocommit=True) as conn:
                conn.execute(stmt)

    assert _count_adjustment_rows() == 1


@pytest.mark.skipif(not _db_tests_enabled(), reason="DATABASE_URL missing (CI PostGIS only)")
def test_db_map_days_midnight_ordering_adjustments_independence_and_concurrency(configured_step4_auth):
    _reset_raw_events_via_admin()
    cookie = _login_cookie()
    auth_hdrs = {"Origin": ALLOWED_ORIGIN, "Cookie": f"{COOKIE_NAME}={cookie}"}

    # 綁定兩張球桿與一張罰桿貼紙
    assert _req(
        "PUT",
        "/api/v1/tags/04111111111111",
        headers=auth_hdrs,
        json={"binding_type": "club", "club_code": "1W"},
    ).status_code == 200
    assert _req(
        "PUT",
        "/api/v1/tags/04222222222222",
        headers=auth_hdrs,
        json={"binding_type": "penalty"},
    ).status_code == 200

    dlat_200y = math.degrees((200.0 * METERS_PER_YARD) / EARTH_RADIUS_M)
    dlat_100y = math.degrees((100.0 * METERS_PER_YARD) / EARTH_RADIUS_M)

    # 上傳跨午夜與同時間測試資料：
    # - seq=1: 2026-12-20T15:59:59Z -> 台北 2026-12-20 23:59:59（歸入 2026-12-20）
    # - seq=2: 2026-12-20T16:00:00Z -> 台北 2026-12-21 00:00:00（歸入 2026-12-21，id=2）
    # - seq=3: 2026-12-20T16:00:00Z -> 與 seq=2 相同 utc_time，應依 id ASC 排在後面（id=3，罰桿）
    # - seq=4: 2026-12-20T16:05:00Z -> 無定位點（id=4，不連線，移動須回 409）
    # - seq=5: 2026-12-20T16:10:00Z -> 未綁定點（id=5，在 id=2 北方 300 碼）
    r_up = _req(
        "POST",
        "/api/v1/events",
        headers=auth_hdrs,
        json={
            "device_id": PHONE_ID,
            "events": [
                _sample_phone_event(
                    1,
                    utc_time="2026-12-20T15:59:59Z",
                    tag_uid="04111111111111",
                    lat=24.8800,
                    lon=121.1570,
                ),
                _sample_phone_event(
                    2,
                    utc_time="2026-12-20T16:00:00Z",
                    tag_uid="04111111111111",
                    lat=24.8800,
                    lon=121.1570,
                ),
                _sample_phone_event(
                    3,
                    utc_time="2026-12-20T16:00:00Z",
                    tag_uid="04222222222222",
                    lat=24.8800 + dlat_200y,
                    lon=121.1570,
                ),
                _sample_phone_event(
                    4,
                    utc_time="2026-12-20T16:05:00Z",
                    tag_uid="04111111111111",
                    lat=None,
                    lon=None,
                    accuracy_m=None,
                ),
                _sample_phone_event(
                    5,
                    utc_time="2026-12-20T16:10:00Z",
                    tag_uid="04333333333333",
                    lat=24.8800 + dlat_200y + dlat_100y,
                    lon=121.1570,
                ),
            ],
        },
    )
    assert r_up.status_code == 200

    # 硬體事件 utc_time 為空 -> 依 received_at 歸入今天（台北日期），僅列於 unknown_time_events 不連線
    r_hw = _req(
        "POST",
        "/api/v1/events",
        headers={"X-API-Key": TEST_API_KEY},
        json={
            "device_id": "hw-step4-01",
            "events": [_sample_hw_event(1, 0, utc_time=None, lat=24.8805, lon=121.1575)],
        },
    )
    assert r_hw.status_code == 200

    # 驗證 GET /api/v1/map/days 符合合約並正確切分 2026-12-20 與 2026-12-21
    r_days = _req("GET", "/api/v1/map/days", headers=auth_hdrs)
    assert r_days.status_code == 200
    assert r_days.headers.get("cache-control") == "no-store"
    days_body = r_days.json()
    Validator(WEB_CONTRACT["endpoints"]["map_days"]["response_200"], format_checker=Validator.FORMAT_CHECKER).validate(
        days_body
    )
    by_date = {d["date"]: d for d in days_body["days"]}
    assert by_date["2026-12-20"]["plottable_events"] == 1
    assert by_date["2026-12-21"]["plottable_events"] == 3
    assert by_date["2026-12-21"]["no_location_events"] == 1

    # 確認 unknown_time 事件依 received_at 歸入當天、不在定時清單內且不參與任何連線
    hw_today = next(d["date"] for d in days_body["days"] if d["unknown_time_events"] == 1)
    r_hw_day = _req("GET", f"/api/v1/map/days/{hw_today}", headers=auth_hdrs)
    assert r_hw_day.status_code == 200
    hw_day_body = r_hw_day.json()
    assert len(hw_day_body["unknown_time_events"]) == 1
    unknown_ev = hw_day_body["unknown_time_events"][0]
    assert unknown_ev["utc_time"] is None
    assert all(ev["id"] != unknown_ev["id"] for ev in hw_day_body["events"])
    assert all(
        seg["from_event_id"] != unknown_ev["id"] and seg["to_event_id"] != unknown_ev["id"]
        for seg in hw_day_body["segments"]
    )

    # 驗證 2026-12-21 排序與初始碼數（2->3 = 200 碼、3->5 = 100 碼）
    r_day = _req("GET", "/api/v1/map/days/2026-12-21", headers=auth_hdrs)
    assert r_day.status_code == 200
    day_body = r_day.json()
    Validator(
        WEB_CONTRACT["endpoints"]["map_day_detail"]["response_200"], format_checker=Validator.FORMAT_CHECKER
    ).validate(day_body)
    assert [ev["id"] for ev in day_body["events"]] == [2, 3, 4, 5]
    assert day_body["events"][0]["tag_name"] == "1 號木"
    assert day_body["events"][1]["tag_kind"] == "penalty"
    assert day_body["events"][2]["has_location"] is False
    assert day_body["events"][3]["tag_name"] is None
    assert [(s["from_event_id"], s["to_event_id"], s["distance_yards"]) for s in day_body["segments"]] == [
        (2, 3, 200),
        (3, 5, 100),
    ]

    # 不存在事件回 404；移動無定位事件 (id=4) 回 409
    assert (
        _req("POST", "/api/v1/events/99999/adjustments", headers=auth_hdrs, json={"action": "hide"}).status_code
        == 404
    )
    assert (
        _req(
            "POST",
            "/api/v1/events/4/adjustments",
            headers=auth_hdrs,
            json={"action": "move", "lat": 24.881, "lon": 121.157},
        ).status_code
        == 409
    )

    # 移動 id=3 -> 隱藏 id=3 -> 還原位置 id=3：確認位置與顯示完全獨立
    moved_lat = 24.8800 + math.degrees((150.0 * METERS_PER_YARD) / EARTH_RADIUS_M)
    r_move = _req(
        "POST",
        "/api/v1/events/3/adjustments",
        headers=auth_hdrs,
        json={"action": "move", "lat": moved_lat, "lon": 121.1570},
    )
    assert r_move.status_code == 200
    adj_res_validator = Validator(
        WEB_CONTRACT["endpoints"]["event_adjustment_create"]["response_200"],
        format_checker=Validator.FORMAT_CHECKER,
    )
    adj_res_validator.validate(r_move.json())
    assert r_move.json()["changed"] is True
    assert r_move.json()["event"]["is_moved"] is True
    assert r_move.json()["event"]["is_hidden"] is False
    assert abs(r_move.json()["event"]["original_lat"] - (24.8800 + dlat_200y)) < 1e-9
    assert abs(r_move.json()["event"]["current_lat"] - moved_lat) < 1e-9

    # 移動後碼數更新為 150 + 150
    r_day_moved = _req("GET", "/api/v1/map/days/2026-12-21", headers=auth_hdrs).json()
    assert [(s["from_event_id"], s["to_event_id"], s["distance_yards"]) for s in r_day_moved["segments"]] == [
        (2, 3, 150),
        (3, 5, 150),
    ]

    # 隱藏 id=3：保留已移動狀態，前後兩點 (2 -> 5) 重新連線為 300 碼
    r_hide = _req("POST", "/api/v1/events/3/adjustments", headers=auth_hdrs, json={"action": "hide"})
    assert r_hide.status_code == 200
    assert r_hide.json()["event"]["is_hidden"] is True
    assert r_hide.json()["event"]["is_moved"] is True

    # 重複隱藏不重複新增紀錄
    r_hide_dup = _req("POST", "/api/v1/events/3/adjustments", headers=auth_hdrs, json={"action": "hide"})
    assert r_hide_dup.status_code == 200
    assert r_hide_dup.json()["changed"] is False
    assert r_hide_dup.json()["adjustment_id"] is None

    r_day_hidden = _req("GET", "/api/v1/map/days/2026-12-21", headers=auth_hdrs).json()
    assert [(s["from_event_id"], s["to_event_id"], s["distance_yards"]) for s in r_day_hidden["segments"]] == [
        (2, 5, 300),
    ]

    # 還原位置 id=3：回到原始座標，但仍維持隱藏
    r_reset = _req("POST", "/api/v1/events/3/adjustments", headers=auth_hdrs, json={"action": "reset"})
    assert r_reset.status_code == 200
    assert r_reset.json()["event"]["is_moved"] is False
    assert r_reset.json()["event"]["is_hidden"] is True
    assert abs(r_reset.json()["event"]["current_lat"] - (24.8800 + dlat_200y)) < 1e-9

    # 恢復顯示 id=3：回到原本 200 + 100 碼
    r_show = _req("POST", "/api/v1/events/3/adjustments", headers=auth_hdrs, json={"action": "show"})
    assert r_show.status_code == 200
    assert r_show.json()["event"]["is_hidden"] is False
    assert r_show.json()["event"]["is_moved"] is False

    r_day_restored = _req("GET", "/api/v1/map/days/2026-12-21", headers=auth_hdrs).json()
    assert [(s["from_event_id"], s["to_event_id"], s["distance_yards"]) for s in r_day_restored["segments"]] == [
        (2, 3, 200),
        (3, 5, 100),
    ]

    # 確認 raw_events 原始座標完全未被改寫
    app_engine = create_engine(make_url(_require_db_url()).set(drivername="postgresql+psycopg"))
    try:
        with app_engine.connect() as conn:
            orig_lat = conn.execute(text("SELECT lat FROM raw_events WHERE id = 3")).scalar_one()
            assert abs(float(orig_lat) - (24.8800 + dlat_200y)) < 1e-9
    finally:
        app_engine.dispose()

    # 同一事件並發寫入序列化：多執行緒同時送出 move / hide / show 皆成功且無鎖死或錯誤
    def _send_concurrent(idx: int) -> int:
        if idx % 2 == 0:
            body = {"action": "move", "lat": 24.881 + idx * 0.00001, "lon": 121.157}
        else:
            body = {"action": "hide" if idx % 4 == 1 else "show"}
        resp = _req("POST", "/api/v1/events/2/adjustments", headers=auth_hdrs, json=body)
        return resp.status_code

    with ThreadPoolExecutor(max_workers=6) as pool:
        statuses = list(pool.map(_send_concurrent, range(12)))
    assert all(code == 200 for code in statuses)
