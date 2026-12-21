"""第 3 步「認得球桿」後端與資料庫整合測試。

- 單元／ASGI 測試：權限隔離（拒絕硬體 API_KEY、未登入、錯誤 Origin）、大小寫 UID 正規化、
  自訂名稱空白／過長／控制字元／HTML 安全處理、重建防護涵蓋 tag_bindings。
- 資料庫整合測試（僅於 GitHub CI 臨時本機 PostGIS golf_ci_test 執行，CI 中不得跳過）：
  依序套用 001 與 002、Append-Only 觸發器與 golf_app 權限、更正名稱同步新舊紀錄但不改 raw_events、
  綁新貼紙並停用舊貼紙之交易原子性、停用刷卡仍存並提醒／恢復後清除、同內容不重複新增、並發修改不產生半套結果。
"""

import asyncio
from concurrent.futures import ThreadPoolExecutor
import os
from unittest.mock import MagicMock

import httpx
import psycopg
import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import SQLAlchemyError

from main import app, login_rate_limiter
from security import COOKIE_NAME, create_session_token, hash_password
from tags_store import (
    TagValidationError,
    normalize_and_validate_tag_uid,
    parse_tag_save_payload,
    validate_custom_club_name,
)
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
    _sample_phone_event,
)


def _req(method: str, path: str, **kwargs) -> httpx.Response:
    async def run():
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="https://golf.fatelie.com") as client:
            return await client.request(method, path, **kwargs)

    return asyncio.run(run())


@pytest.fixture
def configured_step3_auth(monkeypatch):
    login_rate_limiter.reset()
    monkeypatch.setenv("API_KEY", TEST_API_KEY)
    monkeypatch.setenv("SESSION_SECRET", TEST_SESSION_SECRET)
    monkeypatch.setenv("WEB_PASSWORD_HASH", hash_password(TEST_WEB_PASS))
    monkeypatch.setenv("ALLOWED_ORIGIN", ALLOWED_ORIGIN)
    yield
    login_rate_limiter.reset()


def test_step3_auth_rejects_unauthenticated_bad_origin_and_hardware_api_key(configured_step3_auth):
    cookie = create_session_token(TEST_SESSION_SECRET)
    hw_x_api = {"X-API-Key": TEST_API_KEY, "Origin": ALLOWED_ORIGIN}
    hw_bearer = {"Authorization": f"Bearer {TEST_API_KEY}", "Origin": ALLOWED_ORIGIN}
    bad_origin_cookie = {
        "Origin": "https://evil.example",
        "Cookie": f"{COOKIE_NAME}={cookie}",
    }

    # 1. GET /api/v1/tags：未登入與硬體 API_KEY / Bearer 一律 401 且帶 Cache-Control: no-store
    for hdrs in ({}, hw_x_api, hw_bearer):
        r = _req("GET", "/api/v1/tags", headers=hdrs)
        assert r.status_code == 401
        assert r.headers.get("cache-control") == "no-store"

    # 2. PUT /api/v1/tags/{uid}：錯誤 Origin 回 403；未登入與硬體 API_KEY / Bearer 回 401
    r_bad_origin = _req(
        "PUT",
        "/api/v1/tags/04AABBCCDD",
        headers=bad_origin_cookie,
        json={"binding_type": "club", "club_code": "7I"},
    )
    assert r_bad_origin.status_code == 403
    assert r_bad_origin.headers.get("cache-control") == "no-store"

    for hdrs in ({"Origin": ALLOWED_ORIGIN}, hw_x_api, hw_bearer):
        r = _req(
            "PUT",
            "/api/v1/tags/04AABBCCDD",
            headers=hdrs,
            json={"binding_type": "club", "club_code": "7I"},
        )
        assert r.status_code == 401

    # 3. POST deactivate / reactivate：錯誤 Origin 回 403；未登入與硬體 API_KEY 回 401
    for action in ("deactivate", "reactivate"):
        r_origin = _req("POST", f"/api/v1/tags/04AABBCCDD/{action}", headers=bad_origin_cookie)
        assert r_origin.status_code == 403
        for hdrs in ({"Origin": ALLOWED_ORIGIN}, hw_x_api, hw_bearer):
            r = _req("POST", f"/api/v1/tags/04AABBCCDD/{action}", headers=hdrs)
            assert r.status_code == 401


def test_step3_validation_uid_case_custom_name_control_chars_and_html_safety(configured_step3_auth):
    # UID 大小寫視為同一張並正規化為大寫；結尾換行、奇數長度、冒號與代理字元全部拒絕
    assert normalize_and_validate_tag_uid("04aabbccdd") == "04AABBCCDD"
    assert normalize_and_validate_tag_uid("04AABBCCDD") == "04AABBCCDD"
    for bad_uid in ("04AABB\n", "04:AA:BB", "04AAB", "", "04\ud800AA"):
        with pytest.raises(TagValidationError):
            normalize_and_validate_tag_uid(bad_uid)

    # 自訂名稱：去頭尾空白、拒絕全空白／超過 20 字／控制字元；HTML 字串視為純文字安全保留
    assert validate_custom_club_name("  52度挖起桿  ") == "52度挖起桿"
    assert validate_custom_club_name("<b>7I</b>") == "<b>7I</b>"
    assert validate_custom_club_name("a" * 20) == "a" * 20

    for bad_name in ("", "   ", "a" * 21, "7I\nnext", "7I\tbad", "7I\x00", "7I\u2028", "7I\u200b"):
        with pytest.raises(TagValidationError):
            validate_custom_club_name(bad_name)

    # 內建與自訂不可混用、未知 club_code／分類／停用自己或重複停用目標均拒絕
    with pytest.raises(TagValidationError):
        parse_tag_save_payload("04aabb", {"binding_type": "club", "club_code": "UNKNOWN"})
    with pytest.raises(TagValidationError):
        parse_tag_save_payload(
            "04aabb",
            {"binding_type": "club", "club_code": "7I", "custom_name": "7 號鐵"},
        )
    with pytest.raises(TagValidationError):
        parse_tag_save_payload(
            "04aabb",
            {"binding_type": "club", "custom_name": "小雞腿", "club_category": "invalid"},
        )
    with pytest.raises(TagValidationError):
        parse_tag_save_payload(
            "04aabb",
            {"binding_type": "club", "club_code": "7I", "deactivate_tag_uids": ["04AABB"]},
        )
    with pytest.raises(TagValidationError):
        parse_tag_save_payload(
            "04aabb",
            {
                "binding_type": "club",
                "club_code": "7I",
                "deactivate_tag_uids": ["04ccdd", "04CCDD"],
            },
        )

    # ASGI 端點驗證異常輸入回 400（含結尾換行 UID、孤立代理字元、控制字元），絕不回 500
    cookie = create_session_token(TEST_SESSION_SECRET)
    auth_hdrs = {
        "Origin": ALLOWED_ORIGIN,
        "Cookie": f"{COOKIE_NAME}={cookie}",
        "Content-Type": "application/json",
    }
    r_nl = _req(
        "PUT",
        "/api/v1/tags/04AABB%0A",
        headers=auth_hdrs,
        json={"binding_type": "club", "club_code": "7I"},
    )
    assert r_nl.status_code == 400

    r_ctrl = _req(
        "PUT",
        "/api/v1/tags/04AABB",
        headers=auth_hdrs,
        json={"binding_type": "club", "custom_name": "bad\nname", "club_category": "iron"},
    )
    assert r_ctrl.status_code == 400

    r_surrogate = _req(
        "PUT",
        "/api/v1/tags/04AABB",
        headers=auth_hdrs,
        content=b'{"binding_type":"club","custom_name":"bad\\ud800name","club_category":"iron"}',
    )
    assert r_surrogate.status_code == 400

    # binding_type 為陣列、物件、數字等非字串型別 → 一律回 400，不得拋 TypeError 回 500
    for bad_payload in (
        {"binding_type": []},
        {"binding_type": {}},
        {"binding_type": 123},
        {"binding_type": None},
        {"binding_type": "club", "club_code": []},
        {"binding_type": "club", "custom_name": "小雞腿", "club_category": {}},
    ):
        r_bad_type = _req(
            "PUT",
            "/api/v1/tags/04AABB",
            headers=auth_hdrs,
            json=bad_payload,
        )
        assert r_bad_type.status_code == 400


def test_step3_reset_guard_also_protects_tag_bindings(monkeypatch):
    connect_mock = MagicMock(side_effect=AssertionError("Must not attempt DB connection"))
    monkeypatch.setattr("test_step2.psycopg.connect", connect_mock)
    monkeypatch.setenv("REQUIRE_DB_TESTS", "1")
    monkeypatch.setenv("ADMIN_DATABASE_URL", "postgresql://postgres:pw@127.0.0.1:5432/golf")
    with pytest.raises(RuntimeError):
        _reset_raw_events_via_admin()
    assert connect_mock.call_count == 0


def _count_tag_binding_rows() -> int:
    engine = create_engine(make_url(_require_db_url()).set(drivername="postgresql+psycopg"))
    try:
        with engine.connect() as conn:
            return int(conn.execute(text("SELECT COUNT(*) FROM tag_bindings")).scalar_one())
    finally:
        engine.dispose()


@pytest.mark.skipif(not _db_tests_enabled(), reason="DATABASE_URL missing (CI PostGIS only)")
def test_db_tag_bindings_append_only_blocks_update_delete_truncate(configured_step3_auth):
    _reset_raw_events_via_admin()
    cookie = _login_cookie()
    auth_hdrs = {"Origin": ALLOWED_ORIGIN, "Cookie": f"{COOKIE_NAME}={cookie}"}

    r_bind = _req(
        "PUT",
        "/api/v1/tags/04112233445566",
        headers=auth_hdrs,
        json={"binding_type": "club", "club_code": "7I"},
    )
    assert r_bind.status_code == 200
    assert _count_tag_binding_rows() == 1

    # 1. golf_app 系統目錄權限僅有 INSERT,SELECT，且嘗試 UPDATE/DELETE/TRUNCATE 均被拒
    app_engine = create_engine(make_url(_require_db_url()).set(drivername="postgresql+psycopg"))
    try:
        with app_engine.connect() as conn:
            grants = conn.execute(
                text(
                    "SELECT string_agg(privilege_type, ',' ORDER BY privilege_type) "
                    "FROM information_schema.role_table_grants "
                    "WHERE table_schema = 'public' AND table_name = 'tag_bindings' "
                    "AND grantee = 'golf_app'"
                )
            ).scalar_one()
            assert grants == "INSERT,SELECT"

        for stmt in (
            "UPDATE tag_bindings SET display_name = 'HACK'",
            "DELETE FROM tag_bindings",
            "TRUNCATE TABLE tag_bindings",
        ):
            with pytest.raises(SQLAlchemyError):
                with app_engine.begin() as conn:
                    conn.execute(text(stmt))
    finally:
        app_engine.dispose()

    # 2. 即使以 postgres 管理員執行，觸發器仍強制阻擋 UPDATE/DELETE/TRUNCATE
    admin_url = os.environ["ADMIN_DATABASE_URL"]
    with psycopg.connect(admin_url, autocommit=True) as admin_conn:
        for stmt in (
            "UPDATE tag_bindings SET display_name = 'HACK'",
            "DELETE FROM tag_bindings",
            "TRUNCATE TABLE tag_bindings",
        ):
            with pytest.raises(psycopg.Error):
                admin_conn.execute(stmt)

    assert _count_tag_binding_rows() == 1


@pytest.mark.skipif(not _db_tests_enabled(), reason="DATABASE_URL missing (CI PostGIS only)")
def test_db_step3_full_lifecycle_events_correction_atomic_replace_and_concurrency(
    configured_step3_auth,
    monkeypatch,
):
    _reset_raw_events_via_admin()
    cookie = _login_cookie()
    web_get_hdrs = {"Cookie": f"{COOKIE_NAME}={cookie}"}
    web_write_hdrs = {"Origin": ALLOWED_ORIGIN, "Cookie": f"{COOKIE_NAME}={cookie}"}
    hw_hdrs = {"X-API-Key": TEST_API_KEY}

    tag_old_lower = "04aabbccdd0001"
    tag_old_upper = "04AABBCCDD0001"
    tag_new = "04AABBCCDD0002"
    tag_penalty = "04AABBCCDD0003"
    tag_custom = "04AABBCCDD0004"

    # 1. 上傳事件（同一 UID 大小寫混用）→ 未綁定清單合併筆數、事件清單名稱為 null
    r_up1 = _req(
        "POST",
        "/api/v1/events",
        headers=web_write_hdrs,
        json={
            "device_id": PHONE_ID,
            "events": [
                _sample_phone_event(1, tag_uid=tag_old_lower, utc_time="2026-12-20T01:00:01Z"),
                _sample_phone_event(2, tag_uid=tag_old_upper, utc_time="2026-12-20T01:00:02Z"),
                _sample_phone_event(3, tag_uid=tag_penalty, utc_time="2026-12-20T01:00:03Z"),
            ],
        },
    )
    assert r_up1.status_code == 200

    r_tags0 = _req("GET", "/api/v1/tags", headers=web_get_hdrs)
    assert r_tags0.status_code == 200
    assert r_tags0.headers.get("cache-control") == "no-store"
    tags0 = {t["tag_uid"]: t for t in r_tags0.json()["tags"]}
    assert tags0[tag_old_upper]["status"] == "unbound"
    assert tags0[tag_old_upper]["event_count"] == 2
    assert tags0[tag_penalty]["status"] == "unbound"
    assert tags0[tag_penalty]["event_count"] == 1

    r_ev0 = _req("GET", "/api/v1/events", headers=web_get_hdrs)
    assert r_ev0.status_code == 200
    for item in r_ev0.json()["items"]:
        assert item["tag_name"] is None
        assert item["tag_kind"] is None
        assert item["club_category"] is None
        assert item["tag_disabled"] is None

    # 記錄 raw_events 快照以驗證後續更正與停用絕不改動 raw_events
    def dump_raw_events():
        eng = create_engine(make_url(_require_db_url()).set(drivername="postgresql+psycopg"))
        try:
            with eng.connect() as conn:
                return [
                    tuple(row)
                    for row in conn.execute(
                        text("SELECT id, device_id, boot_id, seq, tag_uid FROM raw_events ORDER BY id")
                    ).all()
                ]
        finally:
            eng.dispose()

    raw_snapshot_before = dump_raw_events()

    # 2. 綁定內建球桿（以小寫 UID 送入）、罰桿貼紙、以及含空白與 HTML 字串的自訂球桿
    r_bind_7i = _req(
        "PUT",
        f"/api/v1/tags/{tag_old_lower}",
        headers=web_write_hdrs,
        json={"binding_type": "club", "club_code": "7I"},
    )
    assert r_bind_7i.status_code == 200
    assert r_bind_7i.json()["tag"]["tag_uid"] == tag_old_upper
    assert r_bind_7i.json()["tag"]["display_name"] == "7 號鐵"
    assert r_bind_7i.json()["changed"] is True

    # 重複送相同內容 → 不新增紀錄
    rows_after_7i = _count_tag_binding_rows()
    r_bind_same = _req(
        "PUT",
        f"/api/v1/tags/{tag_old_upper}",
        headers=web_write_hdrs,
        json={"binding_type": "club", "club_code": "7I"},
    )
    assert r_bind_same.status_code == 200
    assert r_bind_same.json()["changed"] is False
    assert _count_tag_binding_rows() == rows_after_7i

    r_bind_pen = _req(
        "PUT",
        f"/api/v1/tags/{tag_penalty}",
        headers=web_write_hdrs,
        json={"binding_type": "penalty"},
    )
    assert r_bind_pen.status_code == 200
    assert r_bind_pen.json()["tag"]["display_name"] == "罰桿貼紙"
    assert r_bind_pen.json()["tag"]["tag_kind"] == "penalty"

    r_bind_custom = _req(
        "PUT",
        f"/api/v1/tags/{tag_custom}",
        headers=web_write_hdrs,
        json={"binding_type": "club", "custom_name": "  <b>52度</b>  ", "club_category": "wedge"},
    )
    assert r_bind_custom.status_code == 200
    assert r_bind_custom.json()["tag"]["display_name"] == "<b>52度</b>"
    assert r_bind_custom.json()["tag"]["club_category"] == "wedge"

    # 3. 更正名稱（7 號鐵 → 8 號鐵）→ 舊紀錄與新紀錄皆顯示新名稱，raw_events 內容不變
    r_correct = _req(
        "PUT",
        f"/api/v1/tags/{tag_old_upper}",
        headers=web_write_hdrs,
        json={"binding_type": "club", "club_code": "8I"},
    )
    assert r_correct.status_code == 200
    assert r_correct.json()["tag"]["display_name"] == "8 號鐵"
    assert dump_raw_events() == raw_snapshot_before

    r_up2 = _req(
        "POST",
        "/api/v1/events",
        headers=web_write_hdrs,
        json={
            "device_id": PHONE_ID,
            "events": [
                _sample_phone_event(4, tag_uid=tag_old_upper, utc_time="2026-12-20T01:00:04Z"),
            ],
        },
    )
    assert r_up2.status_code == 200

    ev_after_correct = _req("GET", "/api/v1/events", headers=web_get_hdrs).json()["items"]
    old_tag_events = [e for e in ev_after_correct if e["tag_uid"] == tag_old_upper]
    assert len(old_tag_events) == 3
    for e in old_tag_events:
        assert e["tag_name"] == "8 號鐵"
        assert e["tag_kind"] == "club"
        assert e["club_category"] == "iron"
        assert e["tag_disabled"] is False

    # 4. 綁新貼紙並停用舊貼紙：中途失敗時整筆回滾（新綁定與舊停用皆不生效）
    rows_before_atomic_fail = _count_tag_binding_rows()
    r_fail_target = _req(
        "PUT",
        f"/api/v1/tags/{tag_new}",
        headers=web_write_hdrs,
        json={
            "binding_type": "club",
            "club_code": "8I",
            "deactivate_tag_uids": [tag_old_upper, "04DEADBEEF99"],
        },
    )
    assert r_fail_target.status_code == 409
    assert _count_tag_binding_rows() == rows_before_atomic_fail

    # 正常綁新貼紙並在同一交易停用舊貼紙
    r_replace = _req(
        "PUT",
        f"/api/v1/tags/{tag_new}",
        headers=web_write_hdrs,
        json={
            "binding_type": "club",
            "club_code": "8I",
            "deactivate_tag_uids": [tag_old_upper],
        },
    )
    assert r_replace.status_code == 200
    assert r_replace.json()["deactivated_tag_uids"] == [tag_old_upper]

    # 新貼紙與已停用舊貼紙各刷一次 → 舊紀錄名稱不變、已停用貼紙刷到仍存檔並標示 tag_disabled=True、兩張可分辨
    r_up3 = _req(
        "POST",
        "/api/v1/events",
        headers=hw_hdrs,
        json={
            "device_id": "hw-step3-test",
            "events": [
                {
                    "boot_id": 1,
                    "seq": 0,
                    "uptime_ms": 1000,
                    "utc_time": "2026-12-20T01:00:05Z",
                    "tag_uid": tag_new,
                    "lat": None,
                    "lon": None,
                    "hdop": None,
                    "sats": 0,
                    "battery_mv": 3800,
                },
                {
                    "boot_id": 1,
                    "seq": 1,
                    "uptime_ms": 2000,
                    "utc_time": "2026-12-20T01:00:06Z",
                    "tag_uid": tag_old_upper,
                    "lat": None,
                    "lon": None,
                    "hdop": None,
                    "sats": 0,
                    "battery_mv": 3800,
                },
            ],
        },
    )
    assert r_up3.status_code == 200

    ev_after_replace = _req("GET", "/api/v1/events", headers=web_get_hdrs).json()["items"]
    by_uid = {e["tag_uid"]: [] for e in ev_after_replace}
    for e in ev_after_replace:
        by_uid[e["tag_uid"]].append(e)
    assert len(by_uid[tag_new]) == 1
    assert by_uid[tag_new][0]["tag_name"] == "8 號鐵"
    assert by_uid[tag_new][0]["tag_disabled"] is False
    assert len(by_uid[tag_old_upper]) == 4
    for e in by_uid[tag_old_upper]:
        assert e["tag_name"] == "8 號鐵"
        assert e["tag_disabled"] is True

    # 4b. 更正已停用貼紙的名稱（8 號鐵 → 9 號鐵）：只改名稱、維持已停用、新舊紀錄顯示新名稱、raw_events 不變
    raw_before_disabled_edit = dump_raw_events()
    r_disabled_with_deact = _req(
        "PUT",
        f"/api/v1/tags/{tag_old_upper}",
        headers=web_write_hdrs,
        json={"binding_type": "club", "club_code": "9I", "deactivate_tag_uids": [tag_new]},
    )
    assert r_disabled_with_deact.status_code == 409

    r_edit_disabled = _req(
        "PUT",
        f"/api/v1/tags/{tag_old_upper}",
        headers=web_write_hdrs,
        json={"binding_type": "club", "club_code": "9I"},
    )
    assert r_edit_disabled.status_code == 200
    assert r_edit_disabled.json()["tag"]["status"] == "disabled"
    assert r_edit_disabled.json()["tag"]["display_name"] == "9 號鐵"
    assert r_edit_disabled.json()["changed"] is True
    assert dump_raw_events() == raw_before_disabled_edit

    # 重複更正為相同內容不新增紀錄
    rows_after_disabled_edit = _count_tag_binding_rows()
    r_edit_disabled_same = _req(
        "PUT",
        f"/api/v1/tags/{tag_old_upper}",
        headers=web_write_hdrs,
        json={"binding_type": "club", "club_code": "9I"},
    )
    assert r_edit_disabled_same.status_code == 200
    assert r_edit_disabled_same.json()["tag"]["status"] == "disabled"
    assert r_edit_disabled_same.json()["changed"] is False
    assert _count_tag_binding_rows() == rows_after_disabled_edit

    ev_after_disabled_edit = _req("GET", "/api/v1/events", headers=web_get_hdrs).json()["items"]
    for e in ev_after_disabled_edit:
        if e["tag_uid"] == tag_old_upper:
            assert e["tag_name"] == "9 號鐵"
            assert e["tag_disabled"] is True

    # 5. 恢復舊貼紙 → 只有按恢復才變回 active（tag_disabled 變回 False，重複恢復不新增紀錄）
    r_react = _req("POST", f"/api/v1/tags/{tag_old_upper}/reactivate", headers=web_write_hdrs)
    assert r_react.status_code == 200
    assert r_react.json()["tag"]["status"] == "active"
    assert r_react.json()["tag"]["display_name"] == "9 號鐵"
    assert r_react.json()["changed"] is True

    rows_after_react = _count_tag_binding_rows()
    r_react_again = _req("POST", f"/api/v1/tags/{tag_old_upper}/reactivate", headers=web_write_hdrs)
    assert r_react_again.status_code == 200
    assert r_react_again.json()["changed"] is False
    assert _count_tag_binding_rows() == rows_after_react

    ev_after_react = _req("GET", "/api/v1/events", headers=web_get_hdrs).json()["items"]
    for e in ev_after_react:
        if e["tag_uid"] == tag_old_upper:
            assert e["tag_name"] == "9 號鐵"
            assert e["tag_disabled"] is False

    # 6. 兩台裝置同時修改同一張貼紙 → 以資料庫最後寫入為準，不得產生半套結果
    def put_concurrent(code: str):
        return _req(
            "PUT",
            f"/api/v1/tags/{tag_new}",
            headers=web_write_hdrs,
            json={"binding_type": "club", "club_code": code},
        )

    with ThreadPoolExecutor(max_workers=2) as pool:
        f1 = pool.submit(put_concurrent, "5I")
        f2 = pool.submit(put_concurrent, "9I")
        res1, res2 = f1.result(), f2.result()

    assert res1.status_code == 200
    assert res2.status_code == 200
    final_tags = {
        t["tag_uid"]: t for t in _req("GET", "/api/v1/tags", headers=web_get_hdrs).json()["tags"]
    }
    assert final_tags[tag_new]["status"] == "active"
    assert final_tags[tag_new]["club_code"] in {"5I", "9I"}
    if final_tags[tag_new]["club_code"] == "5I":
        assert final_tags[tag_new]["display_name"] == "5 號鐵"
    else:
        assert final_tags[tag_new]["display_name"] == "9 號鐵"
