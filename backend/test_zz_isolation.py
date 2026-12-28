"""免登入帳號的資料隔離（PostgreSQL RLS，需 PostGIS 測試庫）。

檔名排在最後：本檔套用 005 之後，未指定帳號的連線仍視為擁有者，其他測試不受影響。
"""

import os
from pathlib import Path

import psycopg
import pytest

import main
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
    _req,
    _reset_all_step5_tables_via_admin,
    configured_step5_auth,  # noqa: F401  (pytest fixture)
)

MIGRATION = Path(__file__).resolve().parent / "migrations" / "005_owner_scope.sql"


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
        assert [e["device_id"] for e in listed["events"]] == [phone]
        assert listed["total"] == 1
        rounds = _req("GET", "/api/v1/rounds", headers=headers(cookie)).json()["rounds"]
        assert [r["event_count"] for r in rounds] == [1]

    # 不能動別人的紀錄，也不能佔用或探查別人的鍵值
    other_id = _req("GET", "/api/v1/events", headers=headers(first)).json()["events"][0]["id"]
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
