import json
import os
import secrets
from contextlib import contextmanager

from fastapi import FastAPI, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse
from geoalchemy2 import Geometry
from sqlalchemy import create_engine, func, select, text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import SQLAlchemyError

from events_store import (
    EventConflictError,
    count_events_in_tx,
    ingest_events_in_tx,
    list_events_in_tx,
)
from map_store import (
    EventAdjustmentConflictError,
    EventNotFoundError,
    MAX_ADJUSTMENT_REQUEST_BYTES,
    MapValidationError,
    create_event_adjustment_in_tx,
    get_map_day_in_tx,
    list_map_days_in_tx,
    parse_adjustment_payload,
    parse_map_date,
)
from scorecard_store import (
    MAX_SCORECARD_REQUEST_BYTES,
    ScorecardConflictError,
    ScorecardNotFoundError,
    ScorecardValidationError,
    create_hole_override_in_tx,
    get_course_map_in_tx,
    get_round_scorecard_in_tx,
    list_course_maps_in_tx,
    list_course_routes_in_tx,
    list_rounds_in_tx,
    list_scorecards_in_tx,
    parse_course_id,
    parse_hole_override_payload,
    parse_hole_strokes_payload,
    parse_round_id,
    parse_suggestion_resolve_payload,
    resolve_suggestion_in_tx,
    set_round_hole_strokes_in_tx,
)
from coach import coach_report
from local_time import TZ_COOKIE_NAME, reset_tz, use_tz
from owner_scope import (
    OWNER_RE,
    apply_owner,
    as_owner,
    current_owner,
    reset_owner,
    rls_ready,
    use_owner,
)
from import_courses import course_exists_in_tx, import_courses_in_tx
from osm_courses import QueryGate, fetch_overpass, locate_course
from round_analysis import analyze_round, summarize_clubs
from tags_store import (
    MAX_TAG_REQUEST_BYTES,
    TagBindingConflictError,
    TagValidationError,
    deactivate_tag_in_tx,
    list_tags_in_tx,
    normalize_and_validate_tag_uid,
    parse_tag_save_payload,
    reactivate_tag_in_tx,
    save_tag_binding_in_tx,
)
from security import (
    COOKIE_NAME,
    SESSION_TTL_SECONDS,
    LoginRateLimiter,
    create_session_token,
    session_claims,
    verify_hardware_api_key,
    verify_origin,
    verify_password,
    verify_session_token,
)
from validation import (
    is_phone_device_id,
    MAX_REQUEST_BODY_BYTES,
    MAX_SAFE_INT,
    ValidationError,
    parse_event_batch,
)

app = FastAPI(
    title="Golf Tracker",
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
)


anonymous_signup_limiter = LoginRateLimiter(max_attempts=5, window_seconds=3600)
anonymous_daily_limiter = LoginRateLimiter(
    max_attempts=int(os.getenv("ANON_DAILY_SIGNUPS", "200") or 200), window_seconds=86_400
)
anonymous_write_limiter = LoginRateLimiter(max_attempts=600, window_seconds=3600)
ANON_EVENT_LIMIT = 20_000
# 對外查球場圖的額度是全站共用：匿名帳號每人與合計都另設上限，留給擁有者
anonymous_osm_limiter = LoginRateLimiter(max_attempts=10, window_seconds=86_400)
anonymous_osm_pool = LoginRateLimiter(
    max_attempts=int(os.getenv("ANON_OSM_DAILY_LIMIT", "200") or 200), window_seconds=86_400
)
# 匿名帳號只靠 cookie 認人：效期取瀏覽器上限（400 天），每次開首頁續期
ANON_SESSION_TTL_SECONDS = 400 * 86_400
_rls_confirmed: set[str] = set()


def _anonymous_enabled() -> bool:
    """只有明確開啟、且資料庫的資料隔離確實生效時才開放免登入。"""
    if os.getenv("ALLOW_ANONYMOUS", "").strip() != "1":
        return False
    url = os.getenv("DATABASE_URL", "").strip()
    if not url:
        return False
    if url in _rls_confirmed:
        return True
    try:
        with read_only(url) as conn:
            ready = rls_ready(conn)
    except (SQLAlchemyError, ValueError):
        return False
    if ready:
        _rls_confirmed.add(url)
    return ready


@app.middleware("http")
async def apply_session_owner(request: Request, call_next):
    """帶匿名 cookie 的請求一律限定在自己的資料；不因其他標頭而解除限定。"""
    claims = session_claims(
        request.cookies.get(COOKIE_NAME), os.getenv("SESSION_SECRET", "").strip()
    )
    owner = None if claims is None else claims.get("sub")
    # 登入相關路徑不讀寫資料；匿名裝置要能在這裡改用密碼登入或登出
    if owner is None or request.scope["path"].startswith("/api/v1/auth/"):
        return await call_next(request)
    if (
        "authorization" in request.headers
        or "x-api-key" in request.headers
        or not (isinstance(owner, str) and OWNER_RE.match(owner))
        or not await run_in_threadpool(_anonymous_enabled)
    ):
        return JSONResponse({"detail": "unauthenticated"}, status_code=401)
    if request.method not in ("GET", "HEAD", "OPTIONS"):
        if anonymous_write_limiter.is_limited(owner):
            return JSONResponse({"detail": "too many requests"}, status_code=429)
        anonymous_write_limiter.record_failure(owner)
    token = use_owner(owner)
    try:
        return await call_next(request)
    finally:
        reset_owner(token)


@app.middleware("http")
async def apply_user_timezone(request: Request, call_next):
    token = use_tz(request.cookies.get(TZ_COOKIE_NAME))
    try:
        return await call_next(request)
    finally:
        reset_tz(token)

login_rate_limiter = LoginRateLimiter(max_attempts=5, window_seconds=300)


@app.middleware("http")
async def add_api_no_store_header(request: Request, call_next):
    response = await call_next(request)
    if request.url.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store"
    return response


def _allowed_origin() -> str:
    return os.getenv("ALLOWED_ORIGIN", "https://golf.fatelie.com").strip().rstrip("/")


def _client_key(request: Request) -> str:
    real_ip = request.headers.get("x-real-ip")
    if real_ip and real_ip.strip():
        return real_ip.strip()
    if request.client and request.client.host:
        return request.client.host
    return "unknown"


@app.get("/health")
def health():
    url = os.getenv("DATABASE_URL")
    result = {
        "message": "Hello Golf Tracker",
        "status": "degraded",
        "postgresql": "unconfigured",
        "postgis_version": None,
    }
    if url:
        result["postgresql"] = "unavailable"
        try:
            with read_only(url) as conn:
                conn.execute(select(1)).scalar_one()
                result["postgresql"] = "connected"
                version = conn.execute(select(func.postgis_version())).scalar_one()
            if version:
                result.update(status="ok", postgis_version=version)
        except (SQLAlchemyError, ValueError):
            # Keep the last successful stage without exposing connection details.
            pass
    return JSONResponse(result, status_code=200 if result["status"] == "ok" else 503)


@app.post("/api/v1/auth/login")
async def auth_login(request: Request):
    if not verify_origin(request.headers.get("origin"), _allowed_origin()):
        return JSONResponse({"detail": "invalid origin"}, status_code=403)

    client_key = _client_key(request)
    if login_rate_limiter.is_limited(client_key):
        return JSONResponse({"detail": "too many login attempts"}, status_code=429)

    password_hash = os.getenv("WEB_PASSWORD_HASH", "").strip()
    session_secret = os.getenv("SESSION_SECRET", "").strip()
    if not password_hash or not session_secret:
        return JSONResponse({"detail": "web auth unavailable"}, status_code=503)

    raw_body = await request.body()
    if len(raw_body) > 4096:
        return JSONResponse({"detail": "invalid request body"}, status_code=400)
    try:
        payload = json.loads(raw_body.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError, ValueError):
        return JSONResponse({"detail": "invalid request body"}, status_code=400)

    if (
        not isinstance(payload, dict)
        or set(payload.keys()) != {"password"}
        or not isinstance(payload["password"], str)
        or not (1 <= len(payload["password"]) <= 256)
    ):
        return JSONResponse({"detail": "invalid request body"}, status_code=400)
    try:
        payload["password"].encode("utf-8", errors="strict")
    except UnicodeEncodeError:
        return JSONResponse({"detail": "invalid request body"}, status_code=400)

    if not verify_password(payload["password"], password_hash):
        login_rate_limiter.record_failure(client_key)
        return JSONResponse({"detail": "invalid password"}, status_code=401)

    login_rate_limiter.clear(client_key)
    token = create_session_token(session_secret)
    response = JSONResponse({"authenticated": True}, status_code=200)
    response.set_cookie(
        key=COOKIE_NAME,
        value=token,
        max_age=SESSION_TTL_SECONDS,
        httponly=True,
        secure=True,
        samesite="strict",
        path="/",
    )
    return response


def _account_deleted(owner: str) -> bool:
    """006 尚未套用時一律視為未刪除。"""
    url = os.getenv("DATABASE_URL", "").strip()
    if not url:
        return False
    try:
        with read_only(url) as conn:
            if conn.execute(text("SELECT to_regprocedure('public.is_account_deleted(text)')")).scalar_one() is None:
                return False
            return conn.execute(text("SELECT is_account_deleted(:owner)"), {"owner": owner}).scalar_one() is True
    except (SQLAlchemyError, ValueError):
        return False


@app.post("/api/v1/auth/anonymous")
def auth_anonymous(request: Request):
    """免登入：已有密碼登入就維持；匿名帳號續期；否則建立新的匿名帳號。"""
    if not verify_origin(request.headers.get("origin"), _allowed_origin()):
        return JSONResponse({"detail": "invalid origin"}, status_code=403)
    session_secret = os.getenv("SESSION_SECRET", "").strip()
    if not session_secret:
        return JSONResponse({"detail": "web auth unavailable"}, status_code=503)

    claims = session_claims(request.cookies.get(COOKIE_NAME), session_secret)
    if claims is not None and claims.get("sub") is None:
        return JSONResponse({"account": "owner"}, status_code=200)
    if not _anonymous_enabled():
        return JSONResponse({"detail": "anonymous use disabled"}, status_code=404)

    owner = None if claims is None else claims.get("sub")
    if not (isinstance(owner, str) and OWNER_RE.match(owner)) or _account_deleted(owner):
        client_key = _client_key(request)
        if anonymous_signup_limiter.is_limited(client_key) or anonymous_daily_limiter.is_limited("all"):
            return JSONResponse({"detail": "too many new accounts"}, status_code=429)
        anonymous_signup_limiter.record_failure(client_key)
        anonymous_daily_limiter.record_failure("all")
        owner = f"u_{secrets.token_hex(16)}"

    response = JSONResponse({"account": "anonymous"}, status_code=200)
    response.set_cookie(
        key=COOKIE_NAME,
        value=create_session_token(
            session_secret, subject=owner, ttl_seconds=ANON_SESSION_TTL_SECONDS
        ),
        max_age=ANON_SESSION_TTL_SECONDS,
        httponly=True,
        secure=True,
        samesite="strict",
        path="/",
    )
    return response


@app.post("/api/v1/auth/logout")
def auth_logout(request: Request):
    if not verify_origin(request.headers.get("origin"), _allowed_origin()):
        return JSONResponse({"detail": "invalid origin"}, status_code=403)

    response = JSONResponse({"authenticated": False}, status_code=200)
    _clear_session_cookie(response)
    return response


def _clear_session_cookie(response: JSONResponse) -> None:
    response.set_cookie(
        key=COOKIE_NAME,
        value="",
        max_age=0,
        httponly=True,
        secure=True,
        samesite="strict",
        path="/",
    )


def _purge_account(url: str, owner: str) -> dict:
    with read_write(url) as conn:
        conn.exec_driver_sql("SET LOCAL statement_timeout = '60s'")
        counts = conn.execute(text("SELECT purge_account(:owner)"), {"owner": owner}).scalar_one()
        conn.commit()
    return counts


@app.post("/api/v1/account/delete")
async def post_account_delete(request: Request):
    """免登入帳號刪除自己的全部資料（006_account_deletion.sql）。密碼登入者與硬體的資料不可由此刪除。"""
    if _has_hardware_auth_headers(request):
        return JSONResponse({"detail": "unauthenticated"}, status_code=401)
    if not verify_origin(request.headers.get("origin"), _allowed_origin()):
        return JSONResponse({"detail": "invalid origin"}, status_code=403)
    owner = current_owner()
    if owner is None:
        if _is_web_authenticated(request):
            return JSONResponse({"detail": "this account cannot be deleted"}, status_code=403)
        return JSONResponse({"detail": "unauthenticated"}, status_code=401)

    raw_body = await request.body()
    try:
        if len(raw_body) > 256 or json.loads(raw_body.decode("utf-8")) != {"confirm": "delete"}:
            raise ValueError("not confirmed")
    except (UnicodeDecodeError, ValueError):
        return JSONResponse({"detail": "invalid request"}, status_code=400)

    url = os.getenv("DATABASE_URL", "").strip()
    if not url:
        return JSONResponse({"detail": "database unavailable"}, status_code=503)
    try:
        counts = await run_in_threadpool(_purge_account, url, owner)
    except (SQLAlchemyError, ValueError):
        return JSONResponse({"detail": "database unavailable"}, status_code=503)

    response = JSONResponse({"deleted": counts}, status_code=200)
    _clear_session_cookie(response)
    return response


@app.post("/api/v1/events")
async def post_events(request: Request):
    auth_header = request.headers.get("authorization")
    api_key_header = request.headers.get("x-api-key")
    session_cookie = request.cookies.get(COOKIE_NAME)

    if auth_header is not None or api_key_header is not None:
        if not verify_hardware_api_key(
            auth_header,
            api_key_header,
            os.getenv("API_KEY", "").strip(),
        ):
            return JSONResponse({"detail": "invalid credentials"}, status_code=401)
    elif session_cookie is not None:
        if not verify_origin(request.headers.get("origin"), _allowed_origin()):
            return JSONResponse({"detail": "invalid origin"}, status_code=403)
        session_secret = os.getenv("SESSION_SECRET", "").strip()
        if not verify_session_token(session_cookie, session_secret):
            return JSONResponse({"detail": "invalid credentials"}, status_code=401)
    else:
        return JSONResponse({"detail": "invalid credentials"}, status_code=401)

    raw_body = await request.body()
    if len(raw_body) > MAX_REQUEST_BODY_BYTES:
        return JSONResponse({"detail": "invalid batch"}, status_code=400)
    try:
        payload = json.loads(raw_body.decode("utf-8"))
        device_id, events = parse_event_batch(payload)
    except (UnicodeDecodeError, json.JSONDecodeError, ValidationError, ValueError, OverflowError):
        return JSONResponse({"detail": "invalid batch"}, status_code=400)

    # 匿名帳號只能用手機的隨機裝置代號，不能佔用硬體的裝置代號與序號
    if current_owner() is not None and not is_phone_device_id(device_id):
        return JSONResponse({"detail": "invalid batch"}, status_code=400)

    url = os.getenv("DATABASE_URL", "").strip()
    if not url:
        return JSONResponse({"detail": "retry later"}, status_code=503)

    try:
        with read_write(url) as conn:
            if current_owner() is not None and count_events_in_tx(conn) >= ANON_EVENT_LIMIT:
                return JSONResponse({"detail": "record limit reached"}, status_code=429)
            ack = ingest_events_in_tx(conn, device_id, events)
            conn.commit()
    except EventConflictError:
        return JSONResponse({"detail": "key conflict"}, status_code=409)
    except (SQLAlchemyError, ValueError, RuntimeError):
        return JSONResponse({"detail": "retry later"}, status_code=503)

    return JSONResponse({"device_id": device_id, "ack": ack}, status_code=200)


@app.get("/api/v1/events")
def get_events(request: Request):
    session_cookie = request.cookies.get(COOKIE_NAME)
    session_secret = os.getenv("SESSION_SECRET", "").strip()
    if not verify_session_token(session_cookie, session_secret):
        return JSONResponse({"detail": "unauthenticated"}, status_code=401)

    query_params = request.query_params
    allowed_keys = {"limit", "before_id"}
    if not set(query_params.keys()).issubset(allowed_keys):
        return JSONResponse({"detail": "invalid query parameters"}, status_code=400)

    limit = 50
    if "limit" in query_params:
        raw_limit = query_params["limit"]
        if not (raw_limit.isascii() and raw_limit.isdigit()):
            return JSONResponse({"detail": "invalid query parameters"}, status_code=400)
        limit = int(raw_limit)
        if limit < 1 or limit > 100:
            return JSONResponse({"detail": "invalid query parameters"}, status_code=400)

    before_id: int | None = None
    if "before_id" in query_params:
        raw_before = query_params["before_id"]
        if not (raw_before.isascii() and raw_before.isdigit()):
            return JSONResponse({"detail": "invalid query parameters"}, status_code=400)
        before_id = int(raw_before)
        if before_id < 1 or before_id > MAX_SAFE_INT:
            return JSONResponse({"detail": "invalid query parameters"}, status_code=400)

    url = os.getenv("DATABASE_URL", "").strip()
    if not url:
        return JSONResponse({"detail": "database unavailable"}, status_code=503)

    try:
        with read_only(url) as conn:
            data = list_events_in_tx(conn, limit=limit, before_id=before_id)
    except (SQLAlchemyError, ValueError):
        return JSONResponse({"detail": "database unavailable"}, status_code=503)

    return JSONResponse(data, status_code=200)


def _is_web_authenticated(request: Request) -> bool:
    """只接受網頁登入 cookie，絕不接受硬體 API_KEY 或 Bearer 權杖。"""
    session_cookie = request.cookies.get(COOKIE_NAME)
    session_secret = os.getenv("SESSION_SECRET", "").strip()
    return verify_session_token(session_cookie, session_secret)


def _reject_non_finite_json_constant(token: str):
    raise ValueError(f"Non-finite JSON constant not allowed: {token}")


@app.get("/api/v1/tags")
def get_tags(request: Request):
    if not _is_web_authenticated(request):
        return JSONResponse({"detail": "unauthenticated"}, status_code=401)

    url = os.getenv("DATABASE_URL", "").strip()
    if not url:
        return JSONResponse({"detail": "database unavailable"}, status_code=503)

    try:
        with read_only(url) as conn:
            data = list_tags_in_tx(conn)
    except (SQLAlchemyError, ValueError):
        return JSONResponse({"detail": "database unavailable"}, status_code=503)

    return JSONResponse(data, status_code=200)


@app.put("/api/v1/tags/{tag_uid}")
async def put_tag_binding(tag_uid: str, request: Request):
    if not verify_origin(request.headers.get("origin"), _allowed_origin()):
        return JSONResponse({"detail": "invalid origin"}, status_code=403)
    if not _is_web_authenticated(request):
        return JSONResponse({"detail": "unauthenticated"}, status_code=401)

    raw_body = await request.body()
    if len(raw_body) > MAX_TAG_REQUEST_BYTES:
        return JSONResponse({"detail": "invalid request body"}, status_code=400)
    try:
        payload = json.loads(raw_body.decode("utf-8"))
        parsed = parse_tag_save_payload(tag_uid, payload)
    except (UnicodeDecodeError, json.JSONDecodeError, TagValidationError, ValueError):
        return JSONResponse({"detail": "invalid request body"}, status_code=400)

    url = os.getenv("DATABASE_URL", "").strip()
    if not url:
        return JSONResponse({"detail": "database unavailable"}, status_code=503)

    try:
        with read_write(url) as conn:
            result = save_tag_binding_in_tx(conn, parsed)
            conn.commit()
    except TagBindingConflictError as exc:
        return JSONResponse({"detail": str(exc)}, status_code=409)
    except (SQLAlchemyError, ValueError, RuntimeError):
        return JSONResponse({"detail": "database unavailable"}, status_code=503)

    return JSONResponse(result, status_code=200)


@app.post("/api/v1/tags/{tag_uid}/deactivate")
def post_tag_deactivate(tag_uid: str, request: Request):
    if not verify_origin(request.headers.get("origin"), _allowed_origin()):
        return JSONResponse({"detail": "invalid origin"}, status_code=403)
    if not _is_web_authenticated(request):
        return JSONResponse({"detail": "unauthenticated"}, status_code=401)

    try:
        normalized_uid = normalize_and_validate_tag_uid(tag_uid)
    except TagValidationError:
        return JSONResponse({"detail": "invalid tag_uid"}, status_code=400)

    url = os.getenv("DATABASE_URL", "").strip()
    if not url:
        return JSONResponse({"detail": "database unavailable"}, status_code=503)

    try:
        with read_write(url) as conn:
            result = deactivate_tag_in_tx(conn, normalized_uid)
            conn.commit()
    except TagBindingConflictError as exc:
        return JSONResponse({"detail": str(exc)}, status_code=409)
    except (SQLAlchemyError, ValueError, RuntimeError):
        return JSONResponse({"detail": "database unavailable"}, status_code=503)

    return JSONResponse(result, status_code=200)


@app.post("/api/v1/tags/{tag_uid}/reactivate")
def post_tag_reactivate(tag_uid: str, request: Request):
    if not verify_origin(request.headers.get("origin"), _allowed_origin()):
        return JSONResponse({"detail": "invalid origin"}, status_code=403)
    if not _is_web_authenticated(request):
        return JSONResponse({"detail": "unauthenticated"}, status_code=401)

    try:
        normalized_uid = normalize_and_validate_tag_uid(tag_uid)
    except TagValidationError:
        return JSONResponse({"detail": "invalid tag_uid"}, status_code=400)

    url = os.getenv("DATABASE_URL", "").strip()
    if not url:
        return JSONResponse({"detail": "database unavailable"}, status_code=503)

    try:
        with read_write(url) as conn:
            result = reactivate_tag_in_tx(conn, normalized_uid)
            conn.commit()
    except TagBindingConflictError as exc:
        return JSONResponse({"detail": str(exc)}, status_code=409)
    except (SQLAlchemyError, ValueError, RuntimeError):
        return JSONResponse({"detail": "database unavailable"}, status_code=503)

    return JSONResponse(result, status_code=200)


@app.get("/api/v1/map/days")
def get_map_days(request: Request):
    if not _is_web_authenticated(request):
        return JSONResponse({"detail": "unauthenticated"}, status_code=401)
    if request.query_params:
        return JSONResponse({"detail": "invalid query parameters"}, status_code=400)

    url = os.getenv("DATABASE_URL", "").strip()
    if not url:
        return JSONResponse({"detail": "database unavailable"}, status_code=503)

    try:
        with read_only(url) as conn:
            data = list_map_days_in_tx(conn)
    except (SQLAlchemyError, ValueError):
        return JSONResponse({"detail": "database unavailable"}, status_code=503)

    return JSONResponse(data, status_code=200)


@app.get("/api/v1/map/days/{date_str}")
def get_map_day_detail(date_str: str, request: Request):
    if not _is_web_authenticated(request):
        return JSONResponse({"detail": "unauthenticated"}, status_code=401)
    if request.query_params:
        return JSONResponse({"detail": "invalid query parameters"}, status_code=400)

    try:
        normalized_date, _, _ = parse_map_date(date_str)
    except MapValidationError:
        return JSONResponse({"detail": "invalid date"}, status_code=400)

    url = os.getenv("DATABASE_URL", "").strip()
    if not url:
        return JSONResponse({"detail": "database unavailable"}, status_code=503)

    try:
        with read_only(url) as conn:
            data = get_map_day_in_tx(conn, normalized_date)
    except (SQLAlchemyError, ValueError):
        return JSONResponse({"detail": "database unavailable"}, status_code=503)

    return JSONResponse(data, status_code=200)


@app.post("/api/v1/events/{event_id}/adjustments")
async def post_event_adjustment(event_id: str, request: Request):
    if (
        request.headers.get("authorization") is not None
        or request.headers.get("x-api-key") is not None
    ):
        return JSONResponse({"detail": "unauthenticated"}, status_code=401)
    if not verify_origin(request.headers.get("origin"), _allowed_origin()):
        return JSONResponse({"detail": "invalid origin"}, status_code=403)
    if not _is_web_authenticated(request):
        return JSONResponse({"detail": "unauthenticated"}, status_code=401)

    raw_body = await request.body()
    if len(raw_body) > MAX_ADJUSTMENT_REQUEST_BYTES:
        return JSONResponse({"detail": "invalid request"}, status_code=400)
    try:
        payload = json.loads(
            raw_body.decode("utf-8"),
            parse_constant=_reject_non_finite_json_constant,
        )
        parsed = parse_adjustment_payload(event_id, payload)
    except (UnicodeDecodeError, json.JSONDecodeError, MapValidationError, ValueError):
        return JSONResponse({"detail": "invalid request"}, status_code=400)

    url = os.getenv("DATABASE_URL", "").strip()
    if not url:
        return JSONResponse({"detail": "database unavailable"}, status_code=503)

    try:
        with read_write(url) as conn:
            result = create_event_adjustment_in_tx(conn, parsed)
            conn.commit()
    except EventNotFoundError:
        return JSONResponse({"detail": "event not found"}, status_code=404)
    except EventAdjustmentConflictError as exc:
        return JSONResponse({"detail": str(exc)}, status_code=409)
    except (SQLAlchemyError, ValueError, RuntimeError):
        return JSONResponse({"detail": "database unavailable"}, status_code=503)

    return JSONResponse(result, status_code=200)


def _has_hardware_auth_headers(request: Request) -> bool:
    return (
        request.headers.get("authorization") is not None
        or request.headers.get("x-api-key") is not None
    )


@app.get("/api/v1/rounds")
def get_rounds(request: Request):
    if _has_hardware_auth_headers(request) or not _is_web_authenticated(request):
        return JSONResponse({"detail": "unauthenticated"}, status_code=401)
    if request.query_params:
        return JSONResponse({"detail": "invalid query parameters"}, status_code=400)

    url = os.getenv("DATABASE_URL", "").strip()
    if not url:
        return JSONResponse({"detail": "database unavailable"}, status_code=503)

    try:
        with read_only(url) as conn:
            data = list_rounds_in_tx(conn)
    except (SQLAlchemyError, ValueError):
        return JSONResponse({"detail": "database unavailable"}, status_code=503)

    return JSONResponse(data, status_code=200)


@app.get("/api/v1/rounds/{round_id}")
def get_round_detail(round_id: str, request: Request):
    if _has_hardware_auth_headers(request) or not _is_web_authenticated(request):
        return JSONResponse({"detail": "unauthenticated"}, status_code=401)
    if request.query_params:
        return JSONResponse({"detail": "invalid query parameters"}, status_code=400)

    try:
        round_event_id = parse_round_id(round_id)
    except ScorecardValidationError:
        return JSONResponse({"detail": "invalid round_id"}, status_code=400)

    url = os.getenv("DATABASE_URL", "").strip()
    if not url:
        return JSONResponse({"detail": "database unavailable"}, status_code=503)

    try:
        with read_only(url) as conn:
            data = get_round_scorecard_in_tx(conn, round_event_id)
    except ScorecardNotFoundError:
        return JSONResponse({"detail": "round not found"}, status_code=404)
    except (SQLAlchemyError, ValueError):
        return JSONResponse({"detail": "database unavailable"}, status_code=503)

    return JSONResponse(data, status_code=200)


osm_gate = QueryGate()


def _locate_course(url: str, lat: float, lon: float) -> dict:
    def load_routes():
        with read_only(url) as conn:
            return list_course_routes_in_tx(conn)

    owner = current_owner()

    def save_courses(courses):
        # 查重要看得到全部球場：免登入帳號不可蓋掉它看不到的同代號版本
        with as_owner(), read_write(url) as conn:
            if owner is not None:
                courses = [c for c in courses if not course_exists_in_tx(conn, c["course_id"])]
            import_courses_in_tx(conn, courses)
            conn.commit()

    def may_query():
        return not (
            anonymous_osm_limiter.is_limited(owner) or anonymous_osm_pool.is_limited("all")
        )

    def fetch(query):
        if owner is not None:
            anonymous_osm_limiter.record_failure(owner)
            anonymous_osm_pool.record_failure("all")
        return fetch_overpass(query)

    return locate_course(
        lat,
        lon,
        load_routes=load_routes,
        save_courses=save_courses,
        gate=osm_gate,
        fetch=fetch,
        allow_query=None if owner is None else may_query,
    )


@app.post("/api/v1/courses/locate")
async def post_course_locate(request: Request):
    if _has_hardware_auth_headers(request):
        return JSONResponse({"detail": "unauthenticated"}, status_code=401)
    if not verify_origin(request.headers.get("origin"), _allowed_origin()):
        return JSONResponse({"detail": "invalid origin"}, status_code=403)
    if not _is_web_authenticated(request):
        return JSONResponse({"detail": "unauthenticated"}, status_code=401)

    raw_body = await request.body()
    if len(raw_body) > MAX_SCORECARD_REQUEST_BYTES:
        return JSONResponse({"detail": "invalid request"}, status_code=400)
    try:
        payload = json.loads(
            raw_body.decode("utf-8"),
            parse_constant=_reject_non_finite_json_constant,
        )
        if not isinstance(payload, dict) or set(payload) != {"lat", "lon"}:
            raise ValueError("invalid keys")
        lat, lon = payload["lat"], payload["lon"]
        if any(isinstance(v, bool) or not isinstance(v, (int, float)) for v in (lat, lon)):
            raise ValueError("invalid type")
        if not (-90 <= lat <= 90 and -180 <= lon <= 180):
            raise ValueError("out of range")
    except (UnicodeDecodeError, json.JSONDecodeError, ValueError):
        return JSONResponse({"detail": "invalid request"}, status_code=400)

    url = os.getenv("DATABASE_URL", "").strip()
    if not url:
        return JSONResponse({"detail": "database unavailable"}, status_code=503)

    try:
        data = await run_in_threadpool(_locate_course, url, float(lat), float(lon))
    except (SQLAlchemyError, ValueError, RuntimeError):
        return JSONResponse({"detail": "database unavailable"}, status_code=503)

    return JSONResponse(data, status_code=200)


@app.get("/api/v1/stats/clubs")
def get_club_stats(request: Request):
    if _has_hardware_auth_headers(request) or not _is_web_authenticated(request):
        return JSONResponse({"detail": "unauthenticated"}, status_code=401)
    if request.query_params:
        return JSONResponse({"detail": "invalid query parameters"}, status_code=400)

    url = os.getenv("DATABASE_URL", "").strip()
    if not url:
        return JSONResponse({"detail": "database unavailable"}, status_code=503)

    try:
        with read_only(url) as conn:
            data = summarize_clubs(list_scorecards_in_tx(conn))
    except (SQLAlchemyError, ValueError):
        return JSONResponse({"detail": "database unavailable"}, status_code=503)

    return JSONResponse(data, status_code=200)


@app.get("/api/v1/stats/coach")
def get_coach_report(request: Request):
    if _has_hardware_auth_headers(request) or not _is_web_authenticated(request):
        return JSONResponse({"detail": "unauthenticated"}, status_code=401)
    if request.query_params:
        return JSONResponse({"detail": "invalid query parameters"}, status_code=400)

    url = os.getenv("DATABASE_URL", "").strip()
    if not url:
        return JSONResponse({"detail": "database unavailable"}, status_code=503)

    try:
        with read_only(url) as conn:
            data = coach_report(list_scorecards_in_tx(conn))
    except (SQLAlchemyError, ValueError):
        return JSONResponse({"detail": "database unavailable"}, status_code=503)

    return JSONResponse(data, status_code=200)


@app.get("/api/v1/rounds/{round_id}/analysis")
def get_round_analysis(round_id: str, request: Request):
    if _has_hardware_auth_headers(request) or not _is_web_authenticated(request):
        return JSONResponse({"detail": "unauthenticated"}, status_code=401)
    if request.query_params:
        return JSONResponse({"detail": "invalid query parameters"}, status_code=400)

    try:
        round_event_id = parse_round_id(round_id)
    except ScorecardValidationError:
        return JSONResponse({"detail": "invalid round_id"}, status_code=400)

    url = os.getenv("DATABASE_URL", "").strip()
    if not url:
        return JSONResponse({"detail": "database unavailable"}, status_code=503)

    try:
        with read_only(url) as conn:
            scorecard = get_round_scorecard_in_tx(conn, round_event_id)
            outlines = []
            if scorecard["course"] is not None:
                course_map = get_course_map_in_tx(conn, scorecard["course"]["course_id"])
                outlines = course_map["outlines"]
            data = analyze_round(scorecard, outlines)
    except ScorecardNotFoundError:
        return JSONResponse({"detail": "round not found"}, status_code=404)
    except (SQLAlchemyError, ValueError):
        return JSONResponse({"detail": "database unavailable"}, status_code=503)

    return JSONResponse(data, status_code=200)


@app.post("/api/v1/events/{event_id}/hole-override")
async def post_event_hole_override(event_id: str, request: Request):
    if _has_hardware_auth_headers(request):
        return JSONResponse({"detail": "unauthenticated"}, status_code=401)
    if not verify_origin(request.headers.get("origin"), _allowed_origin()):
        return JSONResponse({"detail": "invalid origin"}, status_code=403)
    if not _is_web_authenticated(request):
        return JSONResponse({"detail": "unauthenticated"}, status_code=401)

    raw_body = await request.body()
    if len(raw_body) > MAX_SCORECARD_REQUEST_BYTES:
        return JSONResponse({"detail": "invalid request"}, status_code=400)
    try:
        payload = json.loads(
            raw_body.decode("utf-8"),
            parse_constant=_reject_non_finite_json_constant,
        )
        parsed = parse_hole_override_payload(event_id, payload)
    except (UnicodeDecodeError, json.JSONDecodeError, ScorecardValidationError, ValueError):
        return JSONResponse({"detail": "invalid request"}, status_code=400)

    url = os.getenv("DATABASE_URL", "").strip()
    if not url:
        return JSONResponse({"detail": "database unavailable"}, status_code=503)

    try:
        with read_write(url) as conn:
            result = create_hole_override_in_tx(conn, parsed)
            conn.commit()
    except ScorecardNotFoundError:
        return JSONResponse({"detail": "event not found"}, status_code=404)
    except ScorecardConflictError as exc:
        return JSONResponse({"detail": str(exc)}, status_code=409)
    except (SQLAlchemyError, ValueError, RuntimeError):
        return JSONResponse({"detail": "database unavailable"}, status_code=503)

    return JSONResponse(result, status_code=200)


@app.post("/api/v1/rounds/{round_id}/holes/{hole_number}/strokes")
async def post_round_hole_strokes(round_id: str, hole_number: str, request: Request):
    if _has_hardware_auth_headers(request):
        return JSONResponse({"detail": "unauthenticated"}, status_code=401)
    if not verify_origin(request.headers.get("origin"), _allowed_origin()):
        return JSONResponse({"detail": "invalid origin"}, status_code=403)
    if not _is_web_authenticated(request):
        return JSONResponse({"detail": "unauthenticated"}, status_code=401)

    raw_body = await request.body()
    if len(raw_body) > MAX_SCORECARD_REQUEST_BYTES:
        return JSONResponse({"detail": "invalid request"}, status_code=400)
    try:
        payload = json.loads(
            raw_body.decode("utf-8"),
            parse_constant=_reject_non_finite_json_constant,
        )
        parsed = parse_hole_strokes_payload(round_id, hole_number, payload)
    except (UnicodeDecodeError, json.JSONDecodeError, ScorecardValidationError, ValueError):
        return JSONResponse({"detail": "invalid request"}, status_code=400)

    url = os.getenv("DATABASE_URL", "").strip()
    if not url:
        return JSONResponse({"detail": "database unavailable"}, status_code=503)

    try:
        with read_write(url) as conn:
            result = set_round_hole_strokes_in_tx(conn, parsed)
            conn.commit()
    except ScorecardNotFoundError:
        return JSONResponse({"detail": "round not found"}, status_code=404)
    except ScorecardConflictError as exc:
        return JSONResponse({"detail": str(exc)}, status_code=409)
    except (SQLAlchemyError, ValueError, RuntimeError):
        return JSONResponse({"detail": "database unavailable"}, status_code=503)

    return JSONResponse(result, status_code=200)


@app.post("/api/v1/suggestions/resolve")
async def post_suggestion_resolve(request: Request):
    if _has_hardware_auth_headers(request):
        return JSONResponse({"detail": "unauthenticated"}, status_code=401)
    if not verify_origin(request.headers.get("origin"), _allowed_origin()):
        return JSONResponse({"detail": "invalid origin"}, status_code=403)
    if not _is_web_authenticated(request):
        return JSONResponse({"detail": "unauthenticated"}, status_code=401)

    raw_body = await request.body()
    if len(raw_body) > MAX_SCORECARD_REQUEST_BYTES:
        return JSONResponse({"detail": "invalid request"}, status_code=400)
    try:
        payload = json.loads(
            raw_body.decode("utf-8"),
            parse_constant=_reject_non_finite_json_constant,
        )
        parsed = parse_suggestion_resolve_payload(payload)
    except (UnicodeDecodeError, json.JSONDecodeError, ScorecardValidationError, ValueError):
        return JSONResponse({"detail": "invalid request"}, status_code=400)

    url = os.getenv("DATABASE_URL", "").strip()
    if not url:
        return JSONResponse({"detail": "database unavailable"}, status_code=503)

    try:
        with read_write(url) as conn:
            result = resolve_suggestion_in_tx(conn, parsed)
            conn.commit()
    except ScorecardNotFoundError:
        return JSONResponse({"detail": "event not found"}, status_code=404)
    except ScorecardConflictError as exc:
        return JSONResponse({"detail": str(exc)}, status_code=409)
    except (SQLAlchemyError, ValueError, RuntimeError):
        return JSONResponse({"detail": "database unavailable"}, status_code=503)

    return JSONResponse(result, status_code=200)


@app.get("/api/v1/courses/maps")
def get_course_maps(request: Request):
    if _has_hardware_auth_headers(request) or not _is_web_authenticated(request):
        return JSONResponse({"detail": "unauthenticated"}, status_code=401)
    if request.query_params:
        return JSONResponse({"detail": "invalid query parameters"}, status_code=400)

    url = os.getenv("DATABASE_URL", "").strip()
    if not url:
        return JSONResponse({"detail": "database unavailable"}, status_code=503)

    try:
        with read_only(url) as conn:
            data = list_course_maps_in_tx(conn)
    except (SQLAlchemyError, ValueError):
        return JSONResponse({"detail": "database unavailable"}, status_code=503)

    return JSONResponse(data, status_code=200)


@app.get("/api/v1/courses/{course_id}/map")
def get_course_map_detail(course_id: str, request: Request):
    if _has_hardware_auth_headers(request) or not _is_web_authenticated(request):
        return JSONResponse({"detail": "unauthenticated"}, status_code=401)
    if request.query_params:
        return JSONResponse({"detail": "invalid query parameters"}, status_code=400)

    try:
        validated_course_id = parse_course_id(course_id)
    except ScorecardValidationError:
        return JSONResponse({"detail": "invalid course_id"}, status_code=400)

    url = os.getenv("DATABASE_URL", "").strip()
    if not url:
        return JSONResponse({"detail": "database unavailable"}, status_code=503)

    try:
        with read_only(url) as conn:
            data = get_course_map_in_tx(conn, validated_course_id)
    except ScorecardNotFoundError:
        return JSONResponse({"detail": "course map not found"}, status_code=404)
    except (SQLAlchemyError, ValueError):
        return JSONResponse({"detail": "database unavailable"}, status_code=503)

    return JSONResponse(data, status_code=200)


def spatial_query():
    point = func.ST_GeomFromText(
        "POINT(121 25)",
        4326,
        type_=Geometry("POINT", srid=4326),
    )
    return select(
        func.postgis_version().label("version"),
        func.ST_SRID(point).label("srid"),
    )


@contextmanager
def read_only(url):
    target = make_url(url).set(drivername="postgresql+psycopg")
    engine = create_engine(target, connect_args={"connect_timeout": 5})
    try:
        with engine.connect() as conn:
            conn.exec_driver_sql("SET TRANSACTION READ ONLY")
            conn.exec_driver_sql("SET LOCAL statement_timeout = '5s'")
            apply_owner(conn)
            yield conn
    finally:
        engine.dispose()


@contextmanager
def read_write(url):
    target = make_url(url).set(drivername="postgresql+psycopg")
    engine = create_engine(target, connect_args={"connect_timeout": 5})
    try:
        with engine.connect() as conn:
            conn.exec_driver_sql("SET LOCAL statement_timeout = '10s'")
            apply_owner(conn)
            try:
                yield conn
            except Exception:
                conn.rollback()
                raise
    finally:
        engine.dispose()


def spatial_probe(url):
    with read_only(url) as conn:
        return conn.execute(spatial_query()).one()


if __name__ == "__main__":
    if not os.getenv("DATABASE_URL"):
        raise SystemExit("DATABASE_URL missing")
    try:
        version, srid = spatial_probe(os.environ["DATABASE_URL"])
    except Exception as error:
        raise SystemExit(f"Database probe failed ({type(error).__name__})") from None
    if srid != 4326:
        raise SystemExit("Unexpected SRID")
    print("PostGIS", version, "SRID", srid)
