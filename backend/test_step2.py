import asyncio
from concurrent.futures import ThreadPoolExecutor
import os
from pathlib import Path
from unittest.mock import MagicMock

import httpx
import psycopg
import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import SQLAlchemyError

from main import app, login_rate_limiter
from security import (
    COOKIE_NAME,
    SESSION_TTL_SECONDS,
    create_session_token,
    hash_password,
    verify_password,
    verify_session_token,
)
from set_web_auth import configure_env_file

ALLOWED_ORIGIN = "https://golf.fatelie.com"
PHONE_ID = "phone-11111111-2222-4333-8444-555555555555"
HW_ID = "hw-aabbccddeeff-12345678"
TEST_API_KEY = "synthetic-hw-key-only"
TEST_WEB_PASS = "synthetic-web-pass-only"
TEST_SESSION_SECRET = "synthetic-session-secret-only"


def _req(method: str, path: str, **kwargs) -> httpx.Response:
    cookies = kwargs.pop("cookies", None)

    async def run():
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(
            transport=transport,
            base_url=ALLOWED_ORIGIN,
            cookies=cookies,
        ) as client:
            return await client.request(method, path, **kwargs)

    return asyncio.run(run())


def _sample_phone_event(seq: int, **overrides) -> dict:
    base = {
        "boot_id": 0,
        "seq": seq,
        "uptime_ms": None,
        "utc_time": f"2026-12-20T01:00:{seq % 60:02d}Z",
        "tag_uid": "04AABBCCDDEE01",
        "lat": 25.046931234567,
        "lon": 121.529079876543,
        "accuracy_m": 8.125,
        "hdop": None,
        "sats": None,
        "battery_mv": None,
    }
    base.update(overrides)
    return base


def _sample_hw_event(boot_id: int, seq: int, **overrides) -> dict:
    base = {
        "boot_id": boot_id,
        "seq": seq,
        "uptime_ms": 1000 + seq * 100,
        "utc_time": None,
        "tag_uid": "AABBCCDD",
        "lat": None,
        "lon": None,
        "hdop": None,
        "sats": 0,
        "battery_mv": 3800,
    }
    base.update(overrides)
    return base


@pytest.fixture
def configured_auth(monkeypatch):
    login_rate_limiter.reset()
    monkeypatch.setenv("API_KEY", TEST_API_KEY)
    monkeypatch.setenv("WEB_PASSWORD_HASH", hash_password(TEST_WEB_PASS))
    monkeypatch.setenv("SESSION_SECRET", TEST_SESSION_SECRET)
    monkeypatch.setenv("ALLOWED_ORIGIN", ALLOWED_ORIGIN)
    yield
    login_rate_limiter.reset()


def test_docs_endpoints_disabled():
    for path in ("/docs", "/redoc", "/openapi.json"):
        resp = _req("GET", path)
        assert resp.status_code == 404


def test_auth_login_cookie_rate_limit_and_origin(configured_auth):
    # 缺少或錯誤 Origin 回 403
    bad_origin = _req("POST", "/api/v1/auth/login", json={"password": TEST_WEB_PASS})
    assert bad_origin.status_code == 403
    assert bad_origin.headers.get("cache-control") == "no-store"

    # 密碼錯誤 5 次後第 6 次觸發 429 限流
    headers = {"Origin": ALLOWED_ORIGIN, "X-Real-IP": "198.51.100.10"}
    for _ in range(5):
        wrong = _req("POST", "/api/v1/auth/login", headers=headers, json={"password": "wrong"})
        assert wrong.status_code == 401
        assert wrong.headers.get("cache-control") == "no-store"
    limited = _req("POST", "/api/v1/auth/login", headers=headers, json={"password": TEST_WEB_PASS})
    assert limited.status_code == 429

    # 新 IP 正確密碼登入成功，Cookie 具備 HttpOnly、Secure、SameSite=Strict、Max-Age=7776000（90 天）
    good_headers = {"Origin": ALLOWED_ORIGIN, "X-Real-IP": "198.51.100.11"}
    ok = _req("POST", "/api/v1/auth/login", headers=good_headers, json={"password": TEST_WEB_PASS})
    assert ok.status_code == 200
    assert ok.json() == {"authenticated": True}
    assert ok.headers.get("cache-control") == "no-store"
    set_cookie = ok.headers.get("set-cookie", "")
    assert f"{COOKIE_NAME}=" in set_cookie
    assert "httponly" in set_cookie.lower()
    assert "secure" in set_cookie.lower()
    assert "samesite=strict" in set_cookie.lower()
    assert f"max-age={SESSION_TTL_SECONDS}" in set_cookie.lower()

    # 網頁密碼與硬體 API_KEY 分離：API_KEY 不可存取事件清單，未登入事件清單回 401
    unauth_list = _req("GET", "/api/v1/events")
    assert unauth_list.status_code == 401
    assert unauth_list.headers.get("cache-control") == "no-store"
    hw_list = _req("GET", "/api/v1/events", headers={"X-API-Key": TEST_API_KEY})
    assert hw_list.status_code == 401

    # 登出需檢查 Origin 且清除 Cookie
    bad_logout = _req("POST", "/api/v1/auth/logout")
    assert bad_logout.status_code == 403
    logout = _req("POST", "/api/v1/auth/logout", headers={"Origin": ALLOWED_ORIGIN})
    assert logout.status_code == 200
    assert logout.json() == {"authenticated": False}
    assert "max-age=0" in logout.headers.get("set-cookie", "").lower()


def test_session_token_90_day_expiry(configured_auth):
    t0 = 1_700_000_000
    token = create_session_token(TEST_SESSION_SECRET, now_ts=t0)
    assert verify_session_token(token, TEST_SESSION_SECRET, now_ts=t0 + SESSION_TTL_SECONDS - 1)
    assert not verify_session_token(token, TEST_SESSION_SECRET, now_ts=t0 + SESSION_TTL_SECONDS)

    # 過期 cookie 打上傳與清單皆回 401
    expired = create_session_token(TEST_SESSION_SECRET, now_ts=1_000_000_000)
    resp_list = _req("GET", "/api/v1/events", cookies={COOKIE_NAME: expired})
    assert resp_list.status_code == 401
    resp_post = _req(
        "POST",
        "/api/v1/events",
        headers={"Origin": ALLOWED_ORIGIN},
        cookies={COOKIE_NAME: expired},
        json={"device_id": PHONE_ID, "events": [_sample_phone_event(1)]},
    )
    assert resp_post.status_code == 401


def test_strict_full_string_rejects_trailing_newline(configured_auth):
    hw_headers = {"X-API-Key": TEST_API_KEY}

    # device_id 結尾換行須拒絕（含硬體與手機格式）
    r1 = _req(
        "POST",
        "/api/v1/events",
        headers=hw_headers,
        json={"device_id": f"{HW_ID}\n", "events": [_sample_hw_event(1, 0)]},
    )
    assert r1.status_code == 400
    assert "ack" not in r1.json()

    r2 = _req(
        "POST",
        "/api/v1/events",
        headers=hw_headers,
        json={"device_id": f"{PHONE_ID}\n", "events": [_sample_phone_event(1)]},
    )
    assert r2.status_code == 400

    # utc_time 結尾換行須拒絕
    r3 = _req(
        "POST",
        "/api/v1/events",
        headers=hw_headers,
        json={
            "device_id": PHONE_ID,
            "events": [_sample_phone_event(1, utc_time="2026-12-20T01:00:00Z\n")],
        },
    )
    assert r3.status_code == 400

    # tag_uid 結尾換行須拒絕
    r4 = _req(
        "POST",
        "/api/v1/events",
        headers=hw_headers,
        json={
            "device_id": HW_ID,
            "events": [_sample_hw_event(1, 0, tag_uid="AABBCCDD\n")],
        },
    )
    assert r4.status_code == 400

    # 硬體 uptime_ms 為 null 須拒絕
    r5 = _req(
        "POST",
        "/api/v1/events",
        headers=hw_headers,
        json={
            "device_id": HW_ID,
            "events": [_sample_hw_event(1, 0, uptime_ms=None, utc_time="2026-12-20T01:00:00Z")],
        },
    )
    assert r5.status_code == 400


def test_commit_failure_never_returns_ack(configured_auth, monkeypatch):
    monkeypatch.setenv("DATABASE_URL", "postgresql://invalid.example/golf")

    fake_conn = MagicMock()
    fake_conn.commit.side_effect = SQLAlchemyError("disk full on commit")

    class FakeCtx:
        def __enter__(self):
            return fake_conn

        def __exit__(self, exc_type, exc, tb):
            return False

    monkeypatch.setattr("main.read_write", lambda _url: FakeCtx())
    monkeypatch.setattr("main.ingest_events_in_tx", lambda _c, _d, _e: [{"boot_id": 1, "seq": 0}])

    resp = _req(
        "POST",
        "/api/v1/events",
        headers={"X-API-Key": TEST_API_KEY},
        json={"device_id": HW_ID, "events": [_sample_hw_event(1, 0)]},
    )
    assert resp.status_code == 503
    assert "ack" not in resp.json()


def test_abnormal_inputs_return_400_401_403_never_500_or_503(configured_auth):
    # 1. 非 ASCII 標頭／Cookie／Origin（以 raw Latin-1/UTF-8 bytes 送入 ASGI）：須回 401 或 403，不得回 500
    r_api_key = _req(
        "POST",
        "/api/v1/events",
        headers=[(b"x-api-key", b"key-\xe9-nonascii")],
        json={"device_id": HW_ID, "events": [_sample_hw_event(1, 0)]},
    )
    assert r_api_key.status_code == 401

    r_bearer = _req(
        "POST",
        "/api/v1/events",
        headers=[(b"authorization", b"Bearer tok-\xe9-nonascii")],
        json={"device_id": HW_ID, "events": [_sample_hw_event(1, 0)]},
    )
    assert r_bearer.status_code == 401

    r_cookie = _req(
        "GET",
        "/api/v1/events",
        headers=[(b"cookie", f"{COOKIE_NAME}=nonascii-\xe9.sig-\xe9".encode("latin-1"))],
    )
    assert r_cookie.status_code == 401

    r_origin_login = _req(
        "POST",
        "/api/v1/auth/login",
        headers=[(b"origin", b"https://caf\xe9.example")],
        json={"password": TEST_WEB_PASS},
    )
    assert r_origin_login.status_code == 403

    r_origin_events = _req(
        "POST",
        "/api/v1/events",
        headers=[
            (b"origin", b"https://caf\xe9.example"),
            (b"cookie", f"{COOKIE_NAME}={create_session_token(TEST_SESSION_SECRET)}".encode("ascii")),
        ],
        json={"device_id": PHONE_ID, "events": [_sample_phone_event(1)]},
    )
    assert r_origin_events.status_code == 403

    # 2. 超大數字（1 後面 400 個 0）回 400，不得回 500
    huge_num = "1" + ("0" * 400)
    raw_huge_lat = (
        f'{{"device_id":"{PHONE_ID}","events":[{{"boot_id":0,"seq":1,"uptime_ms":null,'
        f'"utc_time":"2026-12-20T01:00:00Z","tag_uid":"04AABBCC","lat":{huge_num},'
        f'"lon":121.0,"accuracy_m":5,"hdop":null,"sats":null,"battery_mv":null}}]}}'
    )
    r_huge = _req(
        "POST",
        "/api/v1/events",
        headers={"X-API-Key": TEST_API_KEY, "Content-Type": "application/json"},
        content=raw_huge_lat.encode("utf-8"),
    )
    assert r_huge.status_code == 400

    # 3. device_id 含孤立代理字元（\uD800）回 400，不得回 503
    raw_surrogate = (
        '{"device_id":"hw-\\ud800-bad","events":[{"boot_id":1,"seq":0,"uptime_ms":1000,'
        '"utc_time":null,"tag_uid":"AABBCCDD","lat":null,"lon":null,'
        '"hdop":null,"sats":0,"battery_mv":3800}]}'
    )
    r_surrogate = _req(
        "POST",
        "/api/v1/events",
        headers={"X-API-Key": TEST_API_KEY, "Content-Type": "application/json"},
        content=raw_surrogate.encode("utf-8"),
    )
    assert r_surrogate.status_code == 400

    # 登入密碼含孤立代理字元回 400
    r_pw_surrogate = _req(
        "POST",
        "/api/v1/auth/login",
        headers={"Origin": ALLOWED_ORIGIN, "Content-Type": "application/json"},
        content=b'{"password":"bad\\ud800pass"}',
    )
    assert r_pw_surrogate.status_code == 400


def test_password_hash_has_no_dollar_and_setup_script_is_idempotent(tmp_path):
    hashed = hash_password(TEST_WEB_PASS)
    assert "$" not in hashed
    assert verify_password(TEST_WEB_PASS, hashed)
    assert not verify_password("wrong", hashed)

    env_file = tmp_path / ".env"
    initial_content = "DATABASE_URL=postgresql://example/golf\nAPI_KEY=synthetic-keep\n"
    env_file.write_text(initial_content, encoding="utf-8")

    # 兩次輸入不一致 → 不得改動 .env
    answers_mismatch = iter(["pass-one", "pass-two"])
    ok_m, _msg_m = configure_env_file(env_file, read_password=lambda _: next(answers_mismatch))
    assert not ok_m
    assert env_file.read_text(encoding="utf-8") == initial_content

    # 空白密碼 → 不得改動 .env
    ok_empty, _msg_e = configure_env_file(env_file, read_password=lambda _: "   ")
    assert not ok_empty
    assert env_file.read_text(encoding="utf-8") == initial_content

    # 超過 256 字密碼 → 拒絕且不得改動 .env
    ok_long, msg_long = configure_env_file(env_file, read_password=lambda _: "p" * 257)
    assert not ok_long
    assert "256" in msg_long
    assert env_file.read_text(encoding="utf-8") == initial_content

    # 剛好 256 字密碼 → 允許設定且雜湊不含 $
    exact_256 = "p" * 256
    answers_256 = iter([exact_256, exact_256])
    ok_256, _msg_256 = configure_env_file(env_file, read_password=lambda _: next(answers_256))
    assert ok_256
    env_file.write_text(initial_content, encoding="utf-8")

    # 第一次正確設定 → 產生無 $ 雜湊、自動產生 SESSION_SECRET 與 ALLOWED_ORIGIN
    answers_first = iter(["first-synthetic-pw", "first-synthetic-pw"])
    ok_1, _msg_1 = configure_env_file(env_file, read_password=lambda _: next(answers_first))
    assert ok_1
    lines_1 = env_file.read_text(encoding="utf-8").splitlines()
    hash_lines_1 = [line for line in lines_1 if line.startswith("WEB_PASSWORD_HASH=")]
    secret_lines_1 = [line for line in lines_1 if line.startswith("SESSION_SECRET=")]
    assert len(hash_lines_1) == 1
    assert len(secret_lines_1) == 1
    assert "$" not in hash_lines_1[0]
    assert verify_password("first-synthetic-pw", hash_lines_1[0].split("=", 1)[1])

    # 第二次重複執行（更換密碼）→ 取代舊雜湊、不產生重複設定、保留原 SESSION_SECRET
    answers_second = iter(["second-synthetic-pw", "second-synthetic-pw"])
    ok_2, _msg_2 = configure_env_file(env_file, read_password=lambda _: next(answers_second))
    assert ok_2
    lines_2 = env_file.read_text(encoding="utf-8").splitlines()
    hash_lines_2 = [line for line in lines_2 if line.startswith("WEB_PASSWORD_HASH=")]
    secret_lines_2 = [line for line in lines_2 if line.startswith("SESSION_SECRET=")]
    origin_lines_2 = [line for line in lines_2 if line.startswith("ALLOWED_ORIGIN=")]
    assert len(hash_lines_2) == 1
    assert len(secret_lines_2) == 1
    assert len(origin_lines_2) == 1
    assert secret_lines_2[0] == secret_lines_1[0]
    assert verify_password("second-synthetic-pw", hash_lines_2[0].split("=", 1)[1])
    assert "API_KEY=synthetic-keep" in lines_2


SAFE_TEST_DB_NAME = "golf_ci_test"
SAFE_TEST_DB_HOSTS = frozenset({"127.0.0.1", "localhost"})


def assert_safe_test_admin_db_url(
    admin_url: str | None,
    require_db_tests: str | None,
) -> str:
    """只允許在 REQUIRE_DB_TESTS=1、本機主機且為專用測試資料庫 golf_ci_test 時重建資料表。"""
    if require_db_tests != "1":
        raise RuntimeError("Destructive DB reset refused: REQUIRE_DB_TESTS must be 1")
    if not admin_url or not admin_url.strip():
        raise RuntimeError("Destructive DB reset refused: ADMIN_DATABASE_URL must be explicitly set")
    parsed = make_url(admin_url.strip())
    if parsed.host not in SAFE_TEST_DB_HOSTS:
        raise RuntimeError(f"Destructive DB reset refused for non-local host: {parsed.host}")
    if parsed.database != SAFE_TEST_DB_NAME:
        raise RuntimeError(
            f"Destructive DB reset refused for non-test database: {parsed.database}"
        )
    return admin_url.strip()


def test_destructive_reset_guard_aborts_without_connecting(monkeypatch):
    connect_mock = MagicMock(side_effect=AssertionError("Must not attempt DB connection"))
    monkeypatch.setattr("test_step2.psycopg.connect", connect_mock)

    # 1. 未設 REQUIRE_DB_TESTS=1 → 中止不連線
    monkeypatch.delenv("REQUIRE_DB_TESTS", raising=False)
    monkeypatch.setenv("ADMIN_DATABASE_URL", "postgresql://postgres:pw@127.0.0.1:5432/golf_ci_test")
    with pytest.raises(RuntimeError):
        _reset_raw_events_via_admin()
    assert connect_mock.call_count == 0

    # 2. 未設 ADMIN_DATABASE_URL（即使設了 DATABASE_URL 也不得退回使用）→ 中止不連線
    monkeypatch.setenv("REQUIRE_DB_TESTS", "1")
    monkeypatch.delenv("ADMIN_DATABASE_URL", raising=False)
    monkeypatch.setenv("DATABASE_URL", "postgresql://postgres:pw@127.0.0.1:5432/golf_ci_test")
    with pytest.raises(RuntimeError):
        _reset_raw_events_via_admin()
    assert connect_mock.call_count == 0

    # 3. 主機非本機（如遠端 IP 或主機名）→ 中止不連線
    for bad_host_url in (
        "postgresql://postgres:pw@198.51.100.5:5432/golf_ci_test",
        "postgresql://postgres:pw@postgres:5432/golf_ci_test",
    ):
        monkeypatch.setenv("ADMIN_DATABASE_URL", bad_host_url)
        with pytest.raises(RuntimeError):
            _reset_raw_events_via_admin()
    assert connect_mock.call_count == 0

    # 4. 資料庫名稱為正式庫 golf → 中止不連線
    monkeypatch.setenv("ADMIN_DATABASE_URL", "postgresql://postgres:pw@127.0.0.1:5432/golf")
    with pytest.raises(RuntimeError):
        _reset_raw_events_via_admin()
    assert connect_mock.call_count == 0

    # 5. 合法條件（REQUIRE_DB_TESTS=1 + localhost/127.0.0.1 + golf_ci_test）可通過檢查
    assert (
        assert_safe_test_admin_db_url(
            "postgresql://postgres:pw@localhost:5432/golf_ci_test",
            "1",
        )
        == "postgresql://postgres:pw@localhost:5432/golf_ci_test"
    )


def _db_tests_enabled() -> bool:
    return os.getenv("REQUIRE_DB_TESTS") == "1"


def _require_db_url() -> str:
    url = os.getenv("DATABASE_URL", "").strip()
    assert url, "REQUIRE_DB_TESTS=1 requires DATABASE_URL"
    return url


def _reset_raw_events_via_admin():
    """僅於測試專用本機資料庫 golf_ci_test 重建空表（涵蓋 raw_events、tag_bindings 與 event_adjustments，嚴格防呆，絕不退回 DATABASE_URL）。"""
    admin_url = assert_safe_test_admin_db_url(
        os.getenv("ADMIN_DATABASE_URL"),
        os.getenv("REQUIRE_DB_TESTS"),
    )
    migrations_dir = Path(__file__).resolve().parent / "migrations"
    m001 = (migrations_dir / "001_raw_events.sql").read_text(encoding="utf-8")
    m002 = (migrations_dir / "002_tag_bindings.sql").read_text(encoding="utf-8")
    m003 = (migrations_dir / "003_event_adjustments.sql").read_text(encoding="utf-8")
    with psycopg.connect(admin_url, autocommit=True) as conn:
        conn.execute("DROP TABLE IF EXISTS event_adjustments CASCADE")
        conn.execute("DROP TABLE IF EXISTS tag_bindings CASCADE")
        conn.execute("DROP TABLE IF EXISTS raw_events CASCADE")
        conn.execute(m001)
        conn.execute(m002)
        conn.execute(m003)


def _count_rows() -> int:
    engine = create_engine(make_url(_require_db_url()).set(drivername="postgresql+psycopg"))
    try:
        with engine.connect() as conn:
            return int(conn.execute(text("SELECT COUNT(*) FROM raw_events")).scalar_one())
    finally:
        engine.dispose()


def _login_cookie() -> str:
    resp = _req(
        "POST",
        "/api/v1/auth/login",
        headers={"Origin": ALLOWED_ORIGIN, "X-Real-IP": "198.51.100.99"},
        json={"password": TEST_WEB_PASS},
    )
    assert resp.status_code == 200
    cookie = resp.cookies.get(COOKIE_NAME)
    assert cookie
    return cookie


@pytest.mark.skipif(not _db_tests_enabled(), reason="DATABASE_URL missing (CI PostGIS only)")
def test_db_idempotency_conflict_concurrency_precision_and_pagination(configured_auth):
    _reset_raw_events_via_admin()
    cookie = _login_cookie()
    web_headers = {"Origin": ALLOWED_ORIGIN}
    hw_headers = {"X-API-Key": TEST_API_KEY}

    # 1. 提交後回應遺失再重送仍只有一筆（含 UID 大小寫、UTC 毫秒、25 vs 25.0、缺 accuracy_m 等於 null）
    ev1 = _sample_phone_event(
        1,
        utc_time="2026-12-20T01:00:01Z",
        tag_uid="04AABBCCDDEE01",
        lat=25,
        lon=121,
        accuracy_m=10,
    )
    ev2 = _sample_phone_event(
        2,
        utc_time="2026-12-20T01:00:02Z",
        lat=None,
        lon=None,
        accuracy_m=None,
    )
    r1 = _req(
        "POST",
        "/api/v1/events",
        headers=web_headers,
        cookies={COOKIE_NAME: cookie},
        json={"device_id": PHONE_ID, "events": [ev1, ev2]},
    )
    assert r1.status_code == 200
    assert r1.json() == {"device_id": PHONE_ID, "ack": [{"boot_id": 0, "seq": 1}, {"boot_id": 0, "seq": 2}]}
    assert _count_rows() == 2

    # 等價重送（大小寫不同 UID、.000Z、25.0、省略 accuracy_m）
    ev1_retry = {
        **ev1,
        "tag_uid": "04aabbccddee01",
        "utc_time": "2026-12-20T01:00:01.000Z",
        "lat": 25.0,
        "lon": 121.0,
        "accuracy_m": 10.0,
    }
    ev2_retry = dict(ev2)
    ev2_retry.pop("accuracy_m")
    r1_retry = _req(
        "POST",
        "/api/v1/events",
        headers=web_headers,
        cookies={COOKIE_NAME: cookie},
        json={"device_id": PHONE_ID, "events": [ev1_retry, ev2_retry]},
    )
    assert r1_retry.status_code == 200
    assert r1_retry.json() == r1.json()
    assert _count_rows() == 2

    # 2. 雙精度座標與誤差儲存不失真，重送相同數值不誤判 409
    ev3 = _sample_phone_event(
        3,
        lat=25.046931234567,
        lon=121.529079876543,
        accuracy_m=3.14159265,
    )
    assert _req(
        "POST",
        "/api/v1/events",
        headers=web_headers,
        cookies={COOKIE_NAME: cookie},
        json={"device_id": PHONE_ID, "events": [ev3]},
    ).status_code == 200
    assert _req(
        "POST",
        "/api/v1/events",
        headers=web_headers,
        cookies={COOKIE_NAME: cookie},
        json={"device_id": PHONE_ID, "events": [ev3]},
    ).status_code == 200
    assert _count_rows() == 3

    # 3. 同一事件同時送兩次（真並發）仍只有一筆
    ev4 = _sample_phone_event(4)

    def send_concurrent():
        return _req(
            "POST",
            "/api/v1/events",
            headers=web_headers,
            cookies={COOKIE_NAME: cookie},
            json={"device_id": PHONE_ID, "events": [ev4]},
        )

    with ThreadPoolExecutor(max_workers=2) as pool:
        f1 = pool.submit(send_concurrent)
        f2 = pool.submit(send_concurrent)
        res_a, res_b = f1.result(), f2.result()
    assert res_a.status_code == 200
    assert res_b.status_code == 200
    assert _count_rows() == 4

    # 4. 同鍵不同內容回 409，原資料不變且同批另一筆新事件不部分寫入
    ev5_new = _sample_phone_event(5)
    ev1_conflict = {**ev1, "tag_uid": "FFFFFFFFFFFFFF"}
    conflict_resp = _req(
        "POST",
        "/api/v1/events",
        headers=web_headers,
        cookies={COOKIE_NAME: cookie},
        json={"device_id": PHONE_ID, "events": [ev5_new, ev1_conflict]},
    )
    assert conflict_resp.status_code == 409
    assert "ack" not in conflict_resp.json()
    assert _count_rows() == 4

    # 5. 同批重複鍵：內容相同只存一筆回一個 ACK；內容不同整批 409
    ev5_same_dup = _req(
        "POST",
        "/api/v1/events",
        headers=web_headers,
        cookies={COOKIE_NAME: cookie},
        json={"device_id": PHONE_ID, "events": [ev5_new, {**ev5_new, "tag_uid": ev5_new["tag_uid"].lower()}]},
    )
    assert ev5_same_dup.status_code == 200
    assert ev5_same_dup.json() == {"device_id": PHONE_ID, "ack": [{"boot_id": 0, "seq": 5}]}
    assert _count_rows() == 5

    ev6_a = _sample_phone_event(6, tag_uid="04010203040506")
    ev6_b = _sample_phone_event(6, tag_uid="04010203040507")
    ev6_dup_conflict = _req(
        "POST",
        "/api/v1/events",
        headers=web_headers,
        cookies={COOKIE_NAME: cookie},
        json={"device_id": PHONE_ID, "events": [ev6_a, ev6_b]},
    )
    assert ev6_dup_conflict.status_code == 409
    assert "ack" not in ev6_dup_conflict.json()
    assert _count_rows() == 5

    # 6. 硬體 sats、battery_mv 為 null 可存入；uptime_ms 為 null 被拒
    hw_null_telemetry = _sample_hw_event(1, 0, sats=None, battery_mv=None)
    hw_resp = _req(
        "POST",
        "/api/v1/events",
        headers=hw_headers,
        json={"device_id": HW_ID, "events": [hw_null_telemetry]},
    )
    assert hw_resp.status_code == 200
    assert hw_resp.json() == {"device_id": HW_ID, "ack": [{"boot_id": 1, "seq": 0}]}
    assert _count_rows() == 6

    # 7. 事件清單只依 id DESC 逐頁翻頁（共 6 筆，每頁 2 筆，3 頁讀完不漏不重複）
    collected_ids: list[int] = []
    before_id: int | None = None
    pages = 0
    while True:
        params = {"limit": "2"}
        if before_id is not None:
            params["before_id"] = str(before_id)
        page_resp = _req("GET", "/api/v1/events", cookies={COOKIE_NAME: cookie}, params=params)
        assert page_resp.status_code == 200
        assert page_resp.headers.get("cache-control") == "no-store"
        body = page_resp.json()
        assert body["total"] == 6
        pages += 1
        for item in body["items"]:
            collected_ids.append(item["id"])
        before_id = body["next_before_id"]
        if before_id is None:
            break

    assert pages == 3
    assert len(collected_ids) == 6
    assert len(set(collected_ids)) == 6
    assert collected_ids == sorted(collected_ids, reverse=True)


@pytest.mark.skipif(not _db_tests_enabled(), reason="DATABASE_URL missing (CI PostGIS only)")
def test_db_append_only_blocks_update_delete_truncate(configured_auth):
    _reset_raw_events_via_admin()
    hw_headers = {"X-API-Key": TEST_API_KEY}
    resp = _req(
        "POST",
        "/api/v1/events",
        headers=hw_headers,
        json={"device_id": HW_ID, "events": [_sample_hw_event(1, 0)]},
    )
    assert resp.status_code == 200

    # 應用帳號（golf_app）與管理帳號皆不得 UPDATE / DELETE / TRUNCATE
    admin_url = assert_safe_test_admin_db_url(
        os.getenv("ADMIN_DATABASE_URL"),
        os.getenv("REQUIRE_DB_TESTS"),
    )
    for target_url in {_require_db_url(), admin_url}:
        engine = create_engine(make_url(target_url).set(drivername="postgresql+psycopg"))
        try:
            for sql in (
                "UPDATE raw_events SET tag_uid = 'FFFFFFFF'",
                "DELETE FROM raw_events",
                "TRUNCATE TABLE raw_events",
            ):
                with pytest.raises(SQLAlchemyError):
                    with engine.begin() as conn:
                        conn.exec_driver_sql(sql)
        finally:
            engine.dispose()

    assert _count_rows() == 1
