import json
import os
from contextlib import contextmanager

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from geoalchemy2 import Geometry
from sqlalchemy import create_engine, func, select
from sqlalchemy.engine import make_url
from sqlalchemy.exc import SQLAlchemyError

from events_store import EventConflictError, ingest_events_in_tx, list_events_in_tx
from security import (
    COOKIE_NAME,
    SESSION_TTL_SECONDS,
    LoginRateLimiter,
    create_session_token,
    verify_hardware_api_key,
    verify_origin,
    verify_password,
    verify_session_token,
)
from validation import (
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


@app.post("/api/v1/auth/logout")
def auth_logout(request: Request):
    if not verify_origin(request.headers.get("origin"), _allowed_origin()):
        return JSONResponse({"detail": "invalid origin"}, status_code=403)

    response = JSONResponse({"authenticated": False}, status_code=200)
    response.set_cookie(
        key=COOKIE_NAME,
        value="",
        max_age=0,
        httponly=True,
        secure=True,
        samesite="strict",
        path="/",
    )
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

    url = os.getenv("DATABASE_URL", "").strip()
    if not url:
        return JSONResponse({"detail": "retry later"}, status_code=503)

    try:
        with read_write(url) as conn:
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
