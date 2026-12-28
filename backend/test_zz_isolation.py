"""免登入帳號的資料隔離（PostgreSQL RLS，需 PostGIS 測試庫）。

檔名排在最後：本檔套用 005 之後，未指定帳號的連線仍視為擁有者，其他測試不受影響。
"""

import json
import os
from pathlib import Path

import psycopg
import pytest
from sqlalchemy import create_engine
from sqlalchemy.engine import make_url

from import_courses import import_courses_in_tx, load_and_validate_course_file
import main
from osm_courses import ATTRIBUTION, QueryGate
from security import COOKIE_NAME, LoginRateLimiter, create_session_token, session_claims
from test_step2 import (
    ALLOWED_ORIGIN,
    TEST_SESSION_SECRET,
    _db_tests_enabled,
    _login_cookie,
    _require_db_url,
    _sample_hw_event,
    _sample_phone_event,
)
from test_step5 import (
    DEMO_LOADED,
    REPO_ROOT,
    _hole_coords,
    _req,
    _reset_all_step5_tables_via_admin,
    configured_step5_auth,  # noqa: F401  (pytest fixture)
)

MIGRATION = Path(__file__).resolve().parent / "migrations" / "005_owner_scope.sql"
PURGE_MIGRATION = MIGRATION.with_name("006_account_deletion.sql")


def test_session_claims_keep_password_and_anonymous_apart():
    owner = create_session_token("s" * 32, now_ts=100)
    anon = create_session_token("s" * 32, now_ts=100, subject="u_" + "a" * 32)
    assert "sub" not in session_claims(owner, "s" * 32, now_ts=101)
    assert session_claims(anon, "s" * 32, now_ts=101)["sub"] == "u_" + "a" * 32
    assert session_claims(anon, "x" * 32, now_ts=101) is None


def test_anonymous_cookie_cannot_drop_its_limit_with_hardware_headers(configured_step5_auth, monkeypatch):  # noqa: F811
    monkeypatch.setattr(main, "_anonymous_enabled", lambda: True)
    monkeypatch.setattr(main, "anonymous_signup_limiter", LoginRateLimiter(max_attempts=5, window_seconds=60))
    signup = _req("POST", "/api/v1/auth/anonymous", headers={"Origin": ALLOWED_ORIGIN})
    assert signup.status_code == 200 and "Max-Age=34560000" in signup.headers["set-cookie"]
    anon = create_session_token(TEST_SESSION_SECRET, subject="u_" + "a" * 32)
    cookie = {"Origin": ALLOWED_ORIGIN, "Cookie": f"{COOKIE_NAME}={anon}"}
    for extra in ({"Authorization": "Bearer x"}, {"X-API-Key": "x"}):
        for path in ("/api/v1/events", "/api/v1/tags", "/api/v1/map/days", "/api/v1/rounds"):
            assert _req("GET", path, headers={**cookie, **extra}).status_code == 401, path
    # 硬體裝置代號不開放給匿名帳號
    body = {"device_id": "g3-0001", "events": [_sample_hw_event(1, 1)]}
    assert _req("POST", "/api/v1/events", headers=cookie, json=body).status_code == 400


@pytest.mark.skipif(not _db_tests_enabled(), reason="DATABASE_URL not configured")
def test_db_anonymous_users_only_see_their_own_data(configured_step5_auth, monkeypatch):  # noqa: F811
    _require_db_url()
    admin_url = os.getenv("ADMIN_DATABASE_URL", "").strip()
    _reset_all_step5_tables_via_admin()
    with psycopg.connect(admin_url, autocommit=True) as conn:
        conn.execute(MIGRATION.read_text(encoding="utf-8"))
        conn.execute(MIGRATION.read_text(encoding="utf-8"))  # 可重跑
    monkeypatch.setenv("ALLOW_ANONYMOUS", "1")
    monkeypatch.setattr(main, "anonymous_signup_limiter", LoginRateLimiter(max_attempts=2, window_seconds=60))

    def signup():
        response = _req("POST", "/api/v1/auth/anonymous", headers={"Origin": ALLOWED_ORIGIN})
        assert response.status_code == 200, response.text
        assert response.json() == {"account": "anonymous"}
        return response.cookies[COOKIE_NAME]

    def headers(cookie):
        return {"Origin": ALLOWED_ORIGIN, "Cookie": f"{COOKIE_NAME}={cookie}"}

    def upload(cookie, seq, device):
        return _req(
            "POST",
            "/api/v1/events",
            headers=headers(cookie),
            json={"device_id": device, "events": [_sample_phone_event(seq, utc_time="2026-12-21T01:00:00Z")]},
        )

    owner, first, second = _login_cookie(), signup(), signup()
    assert session_claims(first, TEST_SESSION_SECRET)["sub"] != session_claims(second, TEST_SESSION_SECRET)["sub"]
    phones = [f"phone-{n}{n}{n}{n}{n}{n}{n}{n}-2222-4333-8444-555555555555" for n in (1, 2, 3)]
    for cookie, seq, phone in zip((owner, first, second), (1, 2, 3), phones):
        assert upload(cookie, seq, phone).status_code == 200

    for cookie, phone in zip((owner, first, second), phones):
        listed = _req("GET", "/api/v1/events", headers=headers(cookie)).json()
        assert [e["device_id"] for e in listed["items"]] == [phone]
        assert listed["total"] == 1
        rounds = _req("GET", "/api/v1/rounds", headers=headers(cookie)).json()["rounds"]
        assert [r["event_count"] for r in rounds] == [1]

    # 不能動別人的紀錄，也不能佔用或探查別人的鍵值
    other_id = _req("GET", "/api/v1/events", headers=headers(first)).json()["items"][0]["id"]
    blocked = _req("POST", f"/api/v1/events/{other_id}/adjustments", headers=headers(second), json={"action": "hide"})
    assert blocked.status_code == 404
    assert _req("GET", f"/api/v1/rounds/e{other_id}", headers=headers(second)).status_code == 404
    assert upload(second, 2, phones[1]).status_code == 409

    # 已有密碼登入的裝置不會被換成匿名帳號
    kept = _req("POST", "/api/v1/auth/anonymous", headers=headers(owner))
    assert kept.json() == {"account": "owner"}
    # 超過註冊頻率
    assert _req("POST", "/api/v1/auth/anonymous", headers={"Origin": ALLOWED_ORIGIN}).status_code == 429

    # 關閉開關後匿名 cookie 立即失效
    monkeypatch.setenv("ALLOW_ANONYMOUS", "0")
    assert _req("GET", "/api/v1/events", headers=headers(first)).status_code == 401
    assert _req("GET", "/api/v1/events", headers=headers(owner)).status_code == 200


def _seed_private_and_public_courses(admin_url: str) -> None:
    """一座自建（虛構）球場，一座位置錯開的 OpenStreetMap 來源球場。"""
    [private] = load_and_validate_course_file(REPO_ROOT / "shared" / "demo_course.json")
    outline = {"hole": 1, "kind": "green", "certain": True, "points": [[0.0, 0.0], [0.0, 0.0001], [0.0001, 0.0]]}
    private = {**private, "outlines": [outline]}
    public = json.loads(json.dumps(private))
    public.update(course_id="osm-1", name="虛構公開球場", source="OpenStreetMap（ODbL），測試", attribution=ATTRIBUTION)
    for hole in public["holes"]:
        hole["route"] = [[lat + 1.0, lon] for lat, lon in hole["route"]]
        for green in hole["greens"]:
            green["lat"] += 1.0
    engine = create_engine(make_url(admin_url).set(drivername="postgresql+psycopg"))
    try:
        with engine.connect() as conn:
            import_courses_in_tx(conn, [private, public])
            conn.commit()
    finally:
        engine.dispose()


@pytest.mark.skipif(not _db_tests_enabled(), reason="DATABASE_URL not configured")
def test_db_anonymous_cannot_read_private_courses_or_touch_others_records(configured_step5_auth, monkeypatch):  # noqa: F811
    _require_db_url()
    admin_url = os.getenv("ADMIN_DATABASE_URL", "").strip()
    _reset_all_step5_tables_via_admin()
    with psycopg.connect(admin_url, autocommit=True) as conn:
        conn.execute(MIGRATION.read_text(encoding="utf-8"))
    _seed_private_and_public_courses(admin_url)
    monkeypatch.setenv("ALLOW_ANONYMOUS", "1")
    monkeypatch.setattr(main, "anonymous_signup_limiter", LoginRateLimiter(max_attempts=5, window_seconds=60))
    monkeypatch.setattr(main, "fetch_overpass", lambda query: {"elements": []})
    monkeypatch.setattr(main, "osm_gate", QueryGate(min_interval_s=0))

    def headers(cookie):
        return {"Origin": ALLOWED_ORIGIN, "Cookie": f"{COOKIE_NAME}={cookie}"}

    def signup():
        return _req("POST", "/api/v1/auth/anonymous", headers={"Origin": ALLOWED_ORIGIN}).cookies[COOKIE_NAME]

    owner, first, second = _login_cookie(), signup(), signup()
    private_id = DEMO_LOADED.course_id

    # 球場圖：清單、單張、依位置載入
    listed = lambda cookie: [c["course_id"] for c in _req("GET", "/api/v1/courses/maps", headers=headers(cookie)).json()["courses"]]
    assert listed(owner) == [private_id, "osm-1"]
    assert listed(first) == ["osm-1"]
    assert _req("GET", f"/api/v1/courses/{private_id}/map", headers=headers(owner)).status_code == 200
    assert _req("GET", f"/api/v1/courses/{private_id}/map", headers=headers(first)).status_code == 404
    assert _req("GET", "/api/v1/courses/osm-1/map", headers=headers(first)).status_code == 200
    tee = _hole_coords(1)[0]
    here = {"lat": tee[0], "lon": tee[1]}
    located = _req("POST", "/api/v1/courses/locate", headers=headers(first), json=here).json()
    assert located == {"status": "not_found", "courses": []}
    mine = _req("POST", "/api/v1/courses/locate", headers=headers(owner), json=here).json()
    assert [c["course_id"] for c in mine["courses"]] == [private_id]

    # 在自建球場上打球：匿名帳號的成績卡不帶出自建球場，擁有者照舊
    def upload(cookie, phone, seqs):
        events = [
            _sample_phone_event(seq, utc_time=f"2026-12-21T01:0{seq % 10}:00Z", lat=tee[0], lon=tee[1], tag_uid="04AA0001")
            for seq in seqs
        ]
        response = _req("POST", "/api/v1/events", headers=headers(cookie), json={"device_id": phone, "events": events})
        assert response.status_code == 200, response.text
        return [e["id"] for e in _req("GET", "/api/v1/events", headers=headers(cookie)).json()["items"]]

    phones = [f"phone-{n}{n}{n}{n}{n}{n}{n}{n}-2222-4333-8444-555555555555" for n in (4, 5, 6)]
    owner_ids = upload(owner, phones[0], (1, 2))
    first_ids = upload(first, phones[1], (3, 4))
    second_ids = upload(second, phones[2], (5,))
    round_of = lambda cookie, ids: _req("GET", f"/api/v1/rounds/e{min(ids)}", headers=headers(cookie))
    assert private_id in round_of(owner, owner_ids).text
    for response in (round_of(first, first_ids), _req("GET", "/api/v1/rounds", headers=headers(first))):
        assert response.status_code == 200
        assert private_id not in response.text

    # 別人的貼紙綁定、洞號指定、桿數調整、建議處理：看不到也改不了
    tag = "04BB0009"
    tags = lambda cookie: {t["tag_uid"]: t for t in _req("GET", "/api/v1/tags", headers=headers(cookie)).json()["tags"]}
    bind = lambda cookie, code: _req("PUT", f"/api/v1/tags/{tag}", headers=headers(cookie), json={"binding_type": "club", "club_code": code})
    assert bind(first, "7I").status_code == 200
    assert tag not in tags(owner) and tag not in tags(second)
    assert _req("POST", f"/api/v1/tags/{tag}/deactivate", headers=headers(second)).status_code == 409
    assert bind(second, "1W").status_code == 200
    assert (tags(first)[tag]["club_code"], tags(second)[tag]["club_code"]) == ("7I", "1W")

    target = min(first_ids)
    before = round_of(first, first_ids).json()
    attempts = [
        (f"/api/v1/events/{target}/hole-override", {"action": "set", "hole_number": 2}),
        (f"/api/v1/rounds/e{target}/holes/1/strokes", {"action": "set", "manual_delta": 1}),
        (
            "/api/v1/suggestions/resolve",
            {"suggestion_type": "club_switch", "target_event_id": target, "paired_event_id": max(first_ids), "action": "reject"},
        ),
        (
            "/api/v1/suggestions/resolve",
            {"suggestion_type": "club_switch", "target_event_id": min(second_ids), "paired_event_id": target, "action": "reject"},
        ),
    ]
    for path, body in attempts:
        response = _req("POST", path, headers=headers(second), json=body)
        assert response.status_code == 404, (path, response.status_code, response.text)
    assert round_of(first, first_ids).json() == before


def test_account_delete_needs_an_anonymous_session(configured_step5_auth, monkeypatch):  # noqa: F811
    monkeypatch.setattr(main, "_anonymous_enabled", lambda: True)
    body = {"confirm": "delete"}
    assert _req("POST", "/api/v1/account/delete", headers={"Origin": ALLOWED_ORIGIN}, json=body).status_code == 401
    owner = {"Origin": ALLOWED_ORIGIN, "Cookie": f"{COOKIE_NAME}={_login_cookie()}"}
    assert _req("POST", "/api/v1/account/delete", headers=owner, json=body).status_code == 403
    assert _req("POST", "/api/v1/account/delete", headers={**owner, "X-API-Key": "x"}, json=body).status_code == 401
    anon = create_session_token(TEST_SESSION_SECRET, subject="u_" + "a" * 32)
    cookie = {"Cookie": f"{COOKIE_NAME}={anon}"}
    assert _req("POST", "/api/v1/account/delete", headers=cookie, json=body).status_code == 403
    for bad in ({}, {"confirm": "yes"}, {"confirm": "delete", "owner": "owner"}, []):
        response = _req("POST", "/api/v1/account/delete", headers={**cookie, "Origin": ALLOWED_ORIGIN}, json=bad)
        assert response.status_code == 400, bad


@pytest.mark.skipif(not _db_tests_enabled(), reason="DATABASE_URL not configured")
def test_db_account_delete_removes_only_that_account(configured_step5_auth, monkeypatch):  # noqa: F811
    _require_db_url()
    admin_url = os.getenv("ADMIN_DATABASE_URL", "").strip()
    _reset_all_step5_tables_via_admin()
    with psycopg.connect(admin_url, autocommit=True) as conn:
        for path in (MIGRATION, PURGE_MIGRATION, PURGE_MIGRATION):  # 可重跑
            conn.execute(path.read_text(encoding="utf-8"))
    monkeypatch.setenv("ALLOW_ANONYMOUS", "1")
    monkeypatch.setattr(main, "anonymous_signup_limiter", LoginRateLimiter(max_attempts=5, window_seconds=60))

    def headers(cookie):
        return {"Origin": ALLOWED_ORIGIN, "Cookie": f"{COOKIE_NAME}={cookie}"}

    def signup():
        return _req("POST", "/api/v1/auth/anonymous", headers={"Origin": ALLOWED_ORIGIN}).cookies[COOKIE_NAME]

    def upload(cookie, n, seqs):
        phone = f"phone-{n}{n}{n}{n}{n}{n}{n}{n}-2222-4333-8444-555555555555"
        events = [_sample_phone_event(seq, utc_time=f"2026-12-21T01:0{seq % 10}:00Z") for seq in seqs]
        return _req("POST", "/api/v1/events", headers=headers(cookie), json={"device_id": phone, "events": events})

    def total(cookie):
        return _req("GET", "/api/v1/events", headers=headers(cookie)).json()["total"]

    owner, first, second = _login_cookie(), signup(), signup()
    for cookie, n, seqs in ((owner, 7, (1,)), (first, 8, (2, 3)), (second, 9, (4,))):
        assert upload(cookie, n, seqs).status_code == 200
        bound = _req("PUT", "/api/v1/tags/04BB0001", headers=headers(cookie), json={"binding_type": "club", "club_code": "7I"})
        assert bound.status_code == 200
    target = _req("GET", "/api/v1/events", headers=headers(first)).json()["items"][0]["id"]
    assert _req("POST", f"/api/v1/events/{target}/adjustments", headers=headers(first), json={"action": "hide"}).status_code == 200

    gone = _req("POST", "/api/v1/account/delete", headers=headers(first), json={"confirm": "delete"})
    assert gone.status_code == 200, gone.text
    assert gone.json() == {"deleted": {"events": 2, "tags": 1}}
    assert "Max-Age=0" in gone.headers["set-cookie"]
    assert total(first) == 0
    assert (total(owner), total(second)) == (1, 1)
    # 舊 cookie 或延遲送達的上傳不得再寫入
    assert upload(first, 8, (5,)).status_code != 200
    assert total(first) == 0

    deleted_owner = session_claims(first, TEST_SESSION_SECRET)["sub"]
    # 回應沒送達、裝置還留著舊 cookie 時，續期會換到新帳號
    renewed = _req("POST", "/api/v1/auth/anonymous", headers=headers(first))
    assert renewed.status_code == 200
    assert session_claims(renewed.cookies[COOKIE_NAME], TEST_SESSION_SECRET)["sub"] != deleted_owner
    with psycopg.connect(admin_url, autocommit=True) as conn:
        assert conn.execute("SELECT COUNT(*) FROM event_adjustments").fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM raw_events WHERE owner_id = %s", (deleted_owner,)).fetchone()[0] == 0
        # 紅線 1 其餘部分不變：擁有者資料仍不可刪改
        for statement in ("DELETE FROM raw_events", "UPDATE raw_events SET tag_uid = 'x'", "DELETE FROM tag_bindings"):
            with pytest.raises(psycopg.errors.InsufficientPrivilege):
                conn.execute(statement)
        with pytest.raises(psycopg.errors.InvalidParameterValue):
            conn.execute("SELECT purge_account('owner')")
    app_url = os.getenv("DATABASE_URL", "").strip()
    with psycopg.connect(app_url, autocommit=True) as conn:
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            conn.execute("SELECT purge_account(%s)", ("u_" + "c" * 32,))


@pytest.mark.skipif(not _db_tests_enabled(), reason="DATABASE_URL not configured")
def test_db_temp_tables_cannot_hijack_account_deletion(configured_step5_auth):  # noqa: F811
    """SECURITY DEFINER 函式不可被呼叫者的同名暫存表騙走。"""
    _require_db_url()
    admin_url = os.getenv("ADMIN_DATABASE_URL", "").strip()
    app_url = os.getenv("DATABASE_URL", "").strip()
    _reset_all_step5_tables_via_admin()
    with psycopg.connect(admin_url, autocommit=True) as conn:
        for path in (MIGRATION, PURGE_MIGRATION):
            conn.execute(path.read_text(encoding="utf-8"))
    mine = "u_" + "d" * 32
    insert = (
        "INSERT INTO public.raw_events (device_id, boot_id, seq, utc_time, tag_uid) "
        "VALUES (%s, 0, 1, now(), '04AA')"
    )
    with psycopg.connect(app_url, autocommit=True) as conn:
        conn.execute(insert, ("phone-owner",))
        conn.execute("SELECT set_config('app.owner_id', %s, false)", (mine,))
        conn.execute(insert, ("phone-mine",))
        conn.execute("CREATE TEMP TABLE raw_events (id BIGINT, owner_id TEXT)")
        conn.execute("CREATE TEMP TABLE purged_accounts (owner_id TEXT PRIMARY KEY, purged_at TIMESTAMPTZ DEFAULT now())")
        conn.execute("INSERT INTO pg_temp.raw_events VALUES (1, %s)", (mine,))
        deleted = conn.execute("SELECT purge_account(%s)", (mine,)).fetchone()[0]
        assert deleted == {"events": 1, "tags": 0}
        assert conn.execute("SELECT is_account_deleted(%s)", (mine,)).fetchone()[0] is True
        assert conn.execute("SELECT COUNT(*) FROM pg_temp.raw_events").fetchone()[0] == 1
        assert conn.execute("SELECT COUNT(*) FROM pg_temp.purged_accounts").fetchone()[0] == 0
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            conn.execute(insert, ("phone-late",))
    with psycopg.connect(admin_url, autocommit=True) as conn:
        assert conn.execute("SELECT owner_id, COUNT(*) FROM raw_events GROUP BY 1").fetchall() == [("owner", 1)]
