"""第 5 步關卡 B 完整後端行為測試、資料庫整合測試與 100 場效能基準。

全部測試僅使用虛構球場（shared/demo_course.json，Null Island 0°, 0°）與合成資料，
絕不含真實球場座標、真實軌跡、密碼或金鑰。
"""

from __future__ import annotations

import asyncio
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import time
from typing import Any

import httpx
from jsonschema import Draft202012Validator as Validator
import psycopg
import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import SQLAlchemyError

from import_courses import (
    CourseImportError,
    import_courses_in_tx,
    load_and_validate_course_file,
    validate_course_bundle,
)
from main import app, login_rate_limiter
from osm_courses import QueryGate
from scorecard_store import (
    SESSION_GAP_SECONDS,
    build_loaded_course,
    compute_round_scorecard,
    detect_repeated_holes,
    scorecard_to_round_summary,
    split_events_into_rounds,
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
    _sample_phone_event,
)

REPO_ROOT = Path(__file__).resolve().parents[1]
WEB_CONTRACT = json.loads((REPO_ROOT / "shared" / "web_api_contract.json").read_text(encoding="utf-8"))
DEMO_BUNDLE = json.loads((REPO_ROOT / "shared" / "demo_course.json").read_text(encoding="utf-8"))
DEMO_COURSE_DICT = DEMO_BUNDLE["courses"][0]
DEMO_LOADED = build_loaded_course(DEMO_COURSE_DICT)


def _req(method: str, path: str, **kwargs) -> httpx.Response:
    async def run():
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url=ALLOWED_ORIGIN) as client:
            return await client.request(method, path, **kwargs)

    return asyncio.run(run())


def _validate_endpoint_response(endpoint_key: str, payload: dict[str, Any]) -> None:
    schema = WEB_CONTRACT["endpoints"][endpoint_key]["response_200"]
    Validator(schema, format_checker=Validator.FORMAT_CHECKER).validate(payload)


def _make_mem_event(
    event_id: int,
    utc_dt: datetime,
    *,
    tag_uid: str = "04AA0001",
    tag_name: str | None = "1 號木桿",
    tag_kind: str | None = "club",
    club_code: str | None = "1W",
    club_category: str | None = "wood",
    lat: float | None = 0.0,
    lon: float | None = -0.0004,
    is_hidden: bool = False,
    manual_hole: int | None = None,
) -> dict[str, Any]:
    iso = utc_dt.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")
    has_loc = lat is not None and lon is not None
    return {
        "id": event_id,
        "device_id": PHONE_ID,
        "source": "phone",
        "boot_id": 0,
        "seq": event_id,
        "received_at": iso,
        "utc_time": iso,
        "_utc_dt": utc_dt,
        "tag_uid": tag_uid,
        "tag_name": tag_name,
        "tag_kind": tag_kind,
        "club_code": club_code,
        "club_category": club_category,
        "tag_disabled": False if tag_kind is not None else None,
        "original_lat": lat,
        "original_lon": lon,
        "current_lat": lat,
        "current_lon": lon,
        "has_location": has_loc,
        "is_moved": False,
        "is_hidden": is_hidden,
        "accuracy_m": 4.0 if has_loc else None,
        "hdop": None,
        "position_updated_at": None,
        "visibility_updated_at": iso if is_hidden else None,
        "manual_hole": manual_hole,
        "is_hole_overridden": manual_hole is not None,
        "hole_override_updated_at": iso if manual_hole is not None else None,
    }


def _hole_coords(hole_num: int) -> tuple[tuple[float, float], tuple[float, float], tuple[float, float]]:
    h = DEMO_LOADED.raw_holes[hole_num]
    tee = (h["route"][0][0], h["route"][0][1])
    if len(h["route"]) >= 3:
        mid = (h["route"][1][0], h["route"][1][1])
    else:
        mid = ((tee[0] + h["route"][1][0]) / 2.0, (tee[1] + h["route"][1][1]) / 2.0)
    green = (h["greens"][0]["lat"], h["greens"][0]["lon"])
    return tee, mid, green


def _build_synthetic_18_hole_mem_round(
    start_id: int,
    start_dt: datetime,
    *,
    holes: list[int] | None = None,
) -> list[dict[str, Any]]:
    hole_list = holes if holes is not None else list(range(1, 19))
    events: list[dict[str, Any]] = []
    eid = start_id
    cur = start_dt
    for h_num in hole_list:
        tee, mid, green = _hole_coords(h_num)
        par = DEMO_LOADED.raw_holes[h_num]["par"]
        seq_spec = (
            [("04AA0003", "7 號鐵", "7I", "iron", tee), ("04AA0006", "推桿", "PT", "putter", green), ("04AA0006", "推桿", "PT", "putter", (green[0] + 0.00001, green[1]))]
            if par == 3
            else [
                ("04AA0001", "1 號木桿", "1W", "wood", tee),
                ("04AA0003", "7 號鐵", "7I", "iron", mid),
                ("04AA0006", "推桿", "PT", "putter", green),
                ("04AA0006", "推桿", "PT", "putter", (green[0] + 0.00001, green[1])),
            ]
        )
        for uid, name, code, cat, (lat, lon) in seq_spec:
            events.append(
                _make_mem_event(
                    eid,
                    cur,
                    tag_uid=uid,
                    tag_name=name,
                    club_code=code,
                    club_category=cat,
                    lat=lat,
                    lon=lon,
                )
            )
            eid += 1
            cur += timedelta(seconds=120)
    return events


@pytest.fixture
def configured_step5_auth(monkeypatch):
    login_rate_limiter.reset()
    monkeypatch.setenv("API_KEY", TEST_API_KEY)
    monkeypatch.setenv("SESSION_SECRET", TEST_SESSION_SECRET)
    monkeypatch.setenv("WEB_PASSWORD_HASH", hash_password(TEST_WEB_PASS))
    monkeypatch.setenv("ALLOWED_ORIGIN", ALLOWED_ORIGIN)
    yield
    login_rate_limiter.reset()


# ===========================================================================
# 1. 權限隔離、Origin 驗證與輸入防呆（ASGI 測試）
# ===========================================================================

def test_step5_auth_and_origin_all_endpoints(configured_step5_auth):
    cookie = create_session_token(TEST_SESSION_SECRET)
    hw_x_api = {"X-API-Key": TEST_API_KEY}
    hw_x_api_origin = {"X-API-Key": TEST_API_KEY, "Origin": ALLOWED_ORIGIN}
    hw_bearer = {"Authorization": f"Bearer {TEST_API_KEY}"}
    hw_bearer_origin = {"Authorization": f"Bearer {TEST_API_KEY}", "Origin": ALLOWED_ORIGIN}
    hw_with_cookie = {"X-API-Key": TEST_API_KEY, "Origin": ALLOWED_ORIGIN, "Cookie": f"{COOKIE_NAME}={cookie}"}
    bad_origin_cookie = {"Origin": "https://evil.example", "Cookie": f"{COOKIE_NAME}={cookie}"}
    no_origin_cookie = {"Cookie": f"{COOKIE_NAME}={cookie}"}

    # GET 端點：未登入與硬體金鑰一律 401，且含 Cache-Control: no-store
    for path in ("/api/v1/rounds", "/api/v1/rounds/e1"):
        for hdrs in ({}, hw_x_api, hw_x_api_origin, hw_bearer, hw_bearer_origin, hw_with_cookie):
            r = _req("GET", path, headers=hdrs)
            assert r.status_code == 401, (path, hdrs, r.status_code)
            assert r.headers.get("cache-control") == "no-store"

    # POST 端點：硬體金鑰一律 401；缺少或錯誤 Origin 一律 403；正確 Origin 但未登入 401
    post_cases = [
        ("/api/v1/events/1/hole-override", {"action": "set", "hole_number": 1}),
        ("/api/v1/rounds/e1/holes/1/strokes", {"action": "set", "manual_delta": 1}),
        (
            "/api/v1/suggestions/resolve",
            {"suggestion_type": "club_switch", "target_event_id": 1, "paired_event_id": 2, "action": "reject"},
        ),
    ]
    for path, body in post_cases:
        for hdrs in (hw_x_api, hw_x_api_origin, hw_bearer, hw_bearer_origin, hw_with_cookie):
            r = _req("POST", path, headers=hdrs, json=body)
            assert r.status_code == 401, (path, hdrs, r.status_code)
            assert r.headers.get("cache-control") == "no-store"

        for hdrs in (bad_origin_cookie, no_origin_cookie, {}):
            r = _req("POST", path, headers=hdrs, json=body)
            assert r.status_code == 403, (path, hdrs, r.status_code)
            assert r.headers.get("cache-control") == "no-store"

        r_unauth = _req("POST", path, headers={"Origin": ALLOWED_ORIGIN}, json=body)
        assert r_unauth.status_code == 401
        assert r_unauth.headers.get("cache-control") == "no-store"


def test_step5_input_validation_errors(configured_step5_auth):
    cookie = create_session_token(TEST_SESSION_SECRET)
    get_hdrs = {"Cookie": f"{COOKIE_NAME}={cookie}"}
    post_hdrs = {"Origin": ALLOWED_ORIGIN, "Cookie": f"{COOKIE_NAME}={cookie}"}

    assert _req("GET", "/api/v1/rounds?page=1", headers=get_hdrs).status_code == 400
    assert _req("GET", "/api/v1/rounds/e1?extra=1", headers=get_hdrs).status_code == 400
    for bad_round in ("1", "e0", "e-1", "eabc", "e9007199254740992"):
        assert _req("GET", f"/api/v1/rounds/{bad_round}", headers=get_hdrs).status_code == 400

    # hole-override 非法負載
    for bad in (
        {"action": "set", "hole_number": 19},
        {"action": "set", "hole_number": -1},
        {"action": "set", "hole_number": True},
        {"action": "reset", "hole_number": 1},
        {"action": "unknown"},
    ):
        assert _req("POST", "/api/v1/events/1/hole-override", headers=post_hdrs, json=bad).status_code == 400

    # strokes 非法負載
    for bad in (
        {"action": "set", "manual_delta": 0},
        {"action": "set", "manual_delta": -11},
        {"action": "set", "manual_delta": 21},
        {"action": "set", "manual_delta": True},
        {"action": "reset", "manual_delta": 1},
    ):
        assert _req("POST", "/api/v1/rounds/e1/holes/1/strokes", headers=post_hdrs, json=bad).status_code == 400
    assert _req("POST", "/api/v1/rounds/e1/holes/0/strokes", headers=post_hdrs, json={"action": "set", "manual_delta": 1}).status_code == 400
    assert _req("POST", "/api/v1/rounds/e1/holes/19/strokes", headers=post_hdrs, json={"action": "set", "manual_delta": 1}).status_code == 400

    # suggestions/resolve 非法負載
    for bad in (
        {"suggestion_type": "other", "target_event_id": 1, "paired_event_id": 2, "action": "accept"},
        {"suggestion_type": "club_switch", "target_event_id": 0, "paired_event_id": 2, "action": "accept"},
        {"suggestion_type": "club_switch", "target_event_id": 1, "paired_event_id": 2, "action": "delete"},
    ):
        assert _req("POST", "/api/v1/suggestions/resolve", headers=post_hdrs, json=bad).status_code == 400


# ===========================================================================
# 2. 核心計分、邊界、暫定球排除與球場匯入驗證（純行為測試）
# ===========================================================================

def test_course_schema_mirror_and_import_never_leaks_coords():
    shared_schema = (REPO_ROOT / "shared" / "course_schema.json").read_text(encoding="utf-8")
    backend_schema = (REPO_ROOT / "backend" / "course_schema.json").read_text(encoding="utf-8")
    assert backend_schema == shared_schema

    courses = load_and_validate_course_file(REPO_ROOT / "shared" / "demo_course.json")
    assert len(courses) == 1
    assert courses[0]["course_id"] == "demo-fictional-18"

    # 故意放入非法超高緯度座標，確認錯誤訊息絕不印出座標數字
    bad_bundle = json.loads(json.dumps(DEMO_BUNDLE))
    bad_bundle["courses"][0]["holes"][0]["route"][0] = [123.456789, 234.567891]
    with pytest.raises(CourseImportError) as exc_info:
        validate_course_bundle(bad_bundle)
    msg = str(exc_info.value)
    assert "123.456" not in msg
    assert "234.567" not in msg


def test_round_splitting_3hour_exact_plus1s_and_cross_midnight():
    # 台北 2026-12-21 22:00:00 = UTC 2026-12-21T14:00:00Z
    t0 = datetime(2026, 12, 21, 14, 0, 0, tzinfo=timezone.utc)
    # 剛好 3 小時（10800 秒）→ 2026-12-22 01:00:00 台北，仍為同一場且跨午夜
    t1 = t0 + timedelta(seconds=SESSION_GAP_SECONDS)
    # 再過 3 小時 + 1 秒（10801 秒）→ 新的一場
    t2 = t1 + timedelta(seconds=SESSION_GAP_SECONDS + 1)

    events = [
        _make_mem_event(1, t0),
        _make_mem_event(2, t1),
        _make_mem_event(3, t2),
    ]
    rounds = split_events_into_rounds(events)
    assert len(rounds) == 2
    assert [e["id"] for e in rounds[0]] == [1, 2]
    assert [e["id"] for e in rounds[1]] == [3]

    sc = compute_round_scorecard(rounds[0], [DEMO_LOADED], {}, {})
    assert sc["local_date"] == "2026-12-21"
    assert sc["spans_multiple_days"] is True
    _validate_endpoint_response("round_scorecard", sc)


def test_double_penalty_unbound_tag_and_unknown_course():
    t0 = datetime(2026, 12, 21, 0, 0, 0, tzinfo=timezone.utc)
    tee, mid, green = _hole_coords(4)

    # 第 4 洞：1W + 罰桿連刷兩次（+2）+ 未綁定貼紙（0 桿）+ 7I + PT 兩推 = 6 桿、2 推、2 罰
    events = [
        _make_mem_event(1, t0, tag_uid="04AA0001", tag_name="1W", club_code="1W", club_category="wood", lat=tee[0], lon=tee[1]),
        _make_mem_event(2, t0 + timedelta(seconds=90), tag_uid="04FF0001", tag_name="罰桿貼紙", tag_kind="penalty", club_code=None, club_category=None, lat=mid[0], lon=mid[1]),
        _make_mem_event(3, t0 + timedelta(seconds=91), tag_uid="04FF0001", tag_name="罰桿貼紙", tag_kind="penalty", club_code=None, club_category=None, lat=mid[0], lon=mid[1]),
        _make_mem_event(4, t0 + timedelta(seconds=100), tag_uid="04DEADBEEF", tag_name=None, tag_kind=None, club_code=None, club_category=None, lat=mid[0], lon=mid[1]),
        _make_mem_event(5, t0 + timedelta(seconds=120), tag_uid="04AA0003", tag_name="7I", club_code="7I", club_category="iron", lat=mid[0], lon=mid[1]),
        _make_mem_event(6, t0 + timedelta(seconds=200), tag_uid="04AA0006", tag_name="推桿", club_code="PT", club_category="putter", lat=green[0], lon=green[1]),
        _make_mem_event(7, t0 + timedelta(seconds=230), tag_uid="04AA0006", tag_name="推桿", club_code="PT", club_category="putter", lat=green[0] + 0.00001, lon=green[1]),
    ]
    sc = compute_round_scorecard(events, [DEMO_LOADED], {}, {})
    h4 = next(h for h in sc["holes"] if h["hole_number"] == 4)
    assert h4["club_strokes"] == 4
    assert h4["penalty_strokes"] == 2
    assert h4["strokes"] == 6
    assert h4["putts"] == 2
    assert sc["is_provisional"] is True
    assert len(sc["unbound_tags"]) == 1
    assert sc["unbound_tags"][0]["tag_uid"] == "04DEADBEEF"
    assert any(r["code"] == "unbound_tags" for r in sc["provisional_reasons"])
    unbound_ev = next(e for e in sc["events"] if e["id"] == 4)
    assert unbound_ev["counts_as_stroke"] is False
    _validate_endpoint_response("round_scorecard", sc)

    # 未知球場（遠離 Null Island 的合成座標 10°, 10°）：不硬分洞
    far_events = [
        _make_mem_event(10, t0, lat=10.0000, lon=10.0000),
        _make_mem_event(11, t0 + timedelta(seconds=100), lat=10.0010, lon=10.0010),
    ]
    sc_unknown = compute_round_scorecard(far_events, [DEMO_LOADED], {}, {})
    assert sc_unknown["course"] is None
    assert sc_unknown["course_status"] == "unknown_course"
    assert sc_unknown["course_message"] == "沒有這座球場的資料"
    assert sc_unknown["is_provisional"] is True
    # 沒有球道圖仍照記桿順序計桿（沒有推桿紀錄時都在第 1 洞），不算標準桿差
    assert all(e["auto_hole"] == 1 and e["auto_status"] == "unknown_course" for e in sc_unknown["events"])
    assert sc_unknown["summary"]["total"]["strokes"] == 2
    assert sc_unknown["summary"]["total"]["to_par"] is None
    _validate_endpoint_response("round_scorecard", sc_unknown)


def test_repeated_holes_two_loops_vs_single_misassigned_point():
    # 9 洞連打兩圈 → repeated_holes 全部 9 洞且標暫定
    nine_course_dict = {
        **DEMO_COURSE_DICT,
        "course_id": "demo-fictional-9",
        "hole_count": 9,
        "holes": DEMO_COURSE_DICT["holes"][:9],
    }
    nine_loaded = build_loaded_course(nine_course_dict)
    t0 = datetime(2026, 12, 21, 0, 0, 0, tzinfo=timezone.utc)
    loop1 = _build_synthetic_18_hole_mem_round(1, t0, holes=list(range(1, 10)))
    loop2 = _build_synthetic_18_hole_mem_round(
        100, loop1[-1]["_utc_dt"] + timedelta(minutes=15), holes=list(range(1, 10))
    )
    sc_two = compute_round_scorecard([*loop1, *loop2], [nine_loaded], {}, {})
    assert sc_two["is_provisional"] is True
    rep_reason = next((r for r in sc_two["provisional_reasons"] if r["code"] == "repeated_holes"), None)
    assert rep_reason is not None
    assert rep_reason["holes"] == list(range(1, 10))
    _validate_endpoint_response("round_scorecard", sc_two)

    # 單一誤分點：(5,4), (6,1), (5,1), (6,3) 與 (5,2), (6,1), (5,2) 都不應誤判為 repeated_holes
    seq_single_misassign = (
        [{"effective_hole": 5}] * 4
        + [{"effective_hole": 6}] * 1
        + [{"effective_hole": 5}] * 1
        + [{"effective_hole": 6}] * 3
    )
    assert detect_repeated_holes(seq_single_misassign) == []

    seq_mid_single_blip = (
        [{"effective_hole": 5}] * 2
        + [{"effective_hole": 6}] * 1
        + [{"effective_hole": 5}] * 2
    )
    assert detect_repeated_holes(seq_mid_single_blip) == []


def test_provisional_merge_strict_exclusions():
    """紅線 3 暫定球嚴格驗證：
    - 合格情境（開球台內、同支 1W、無罰桿）→ 提示
    - 離發球台太遠（Par 4 球道中段 180m、Par 3 距發球台 > 0.35*L）→ 不提示
    - 位置不明（lat/lon=None）→ 不提示
    - 中間或後續有罰桿（含分到洞內、不確定 None、洞外 0）→ 全部不提示
    - 推桿／挖起桿 → 不提示
    """
    t0 = datetime(2026, 12, 21, 0, 0, 0, tzinfo=timezone.utc)
    tee5, mid5, green5 = _hole_coords(5)

    # 1. 合格情境（第 5 洞開球處兩次 1W + 後續 7I + PT）→ 提示 provisional_merge
    ok_events = [
        _make_mem_event(1, t0, lat=tee5[0], lon=tee5[1], manual_hole=5),
        _make_mem_event(2, t0 + timedelta(seconds=50), lat=tee5[0] + 0.00001, lon=tee5[1], manual_hole=5),
        _make_mem_event(3, t0 + timedelta(seconds=180), tag_uid="04AA0003", tag_name="7I", club_code="7I", club_category="iron", lat=mid5[0], lon=mid5[1], manual_hole=5),
        _make_mem_event(4, t0 + timedelta(seconds=260), tag_uid="04AA0006", tag_name="PT", club_code="PT", club_category="putter", lat=green5[0], lon=green5[1], manual_hole=5),
    ]
    sc_ok = compute_round_scorecard(ok_events, [DEMO_LOADED], {}, {})
    assert any(s["suggestion_type"] == "provisional_merge" for s in sc_ok["pending_suggestions"])

    # 2. 離發球台太遠（改在球道中段 mid5，距發球台 ~188m > 80m）→ 不提示
    far_tee = [
        _make_mem_event(1, t0, lat=mid5[0], lon=mid5[1], manual_hole=5),
        _make_mem_event(2, t0 + timedelta(seconds=50), lat=mid5[0] + 0.00001, lon=mid5[1], manual_hole=5),
        _make_mem_event(3, t0 + timedelta(seconds=180), tag_uid="04AA0003", tag_name="7I", club_code="7I", club_category="iron", lat=green5[0], lon=green5[1], manual_hole=5),
    ]
    sc_far = compute_round_scorecard(far_tee, [DEMO_LOADED], {}, {})
    assert not any(s["suggestion_type"] == "provisional_merge" for s in sc_far["pending_suggestions"])

    # 3. 位置不明（任一點無座標）→ 不提示
    no_loc = [
        _make_mem_event(1, t0, lat=None, lon=None, manual_hole=5),
        _make_mem_event(2, t0 + timedelta(seconds=50), lat=tee5[0], lon=tee5[1], manual_hole=5),
        _make_mem_event(3, t0 + timedelta(seconds=180), tag_uid="04AA0003", tag_name="7I", club_code="7I", club_category="iron", lat=mid5[0], lon=mid5[1], manual_hole=5),
    ]
    sc_noloc = compute_round_scorecard(no_loc, [DEMO_LOADED], {}, {})
    assert not any(s["suggestion_type"] == "provisional_merge" for s in sc_noloc["pending_suggestions"])

    # 4. 罰桿介入（兩桿之間、後續洞內、後續不確定 None、後續洞外 0）→ 全部不提示
    for penalty_pos, penalty_manual_hole in (
        ("between", 5),
        ("between", None),
        ("between", 0),
        ("after", 5),
        ("after", None),
        ("after", 0),
    ):
        pen_lat, pen_lon = (mid5[0], mid5[1]) if penalty_manual_hole == 5 else (-0.0028, 0.0)
        if penalty_pos == "between":
            evs = [
                _make_mem_event(1, t0, lat=tee5[0], lon=tee5[1], manual_hole=5),
                _make_mem_event(99, t0 + timedelta(seconds=25), tag_uid="04FF0001", tag_name="罰桿貼紙", tag_kind="penalty", club_code=None, club_category=None, lat=pen_lat, lon=pen_lon, manual_hole=penalty_manual_hole),
                _make_mem_event(2, t0 + timedelta(seconds=50), lat=tee5[0] + 0.00001, lon=tee5[1], manual_hole=5),
                _make_mem_event(3, t0 + timedelta(seconds=180), tag_uid="04AA0003", tag_name="7I", club_code="7I", club_category="iron", lat=mid5[0], lon=mid5[1], manual_hole=5),
            ]
        else:
            evs = [
                _make_mem_event(1, t0, lat=tee5[0], lon=tee5[1], manual_hole=5),
                _make_mem_event(2, t0 + timedelta(seconds=50), lat=tee5[0] + 0.00001, lon=tee5[1], manual_hole=5),
                _make_mem_event(99, t0 + timedelta(seconds=120), tag_uid="04FF0001", tag_name="罰桿貼紙", tag_kind="penalty", club_code=None, club_category=None, lat=pen_lat, lon=pen_lon, manual_hole=penalty_manual_hole),
                _make_mem_event(3, t0 + timedelta(seconds=180), tag_uid="04AA0003", tag_name="7I", club_code="7I", club_category="iron", lat=mid5[0], lon=mid5[1], manual_hole=5),
            ]
        # 若罰桿測試「不確定」，設無座標確保有效洞號必為 None
        if penalty_manual_hole is None:
            for e in evs:
                if e["id"] == 99:
                    e["original_lat"] = e["original_lon"] = e["current_lat"] = e["current_lon"] = None
                    e["has_location"] = False
                    # 移除前後同洞推估：加一個相鄰無座標點或設 course 邊外
                    e["manual_hole"] = None
                    e["is_hole_overridden"] = False
            # 驗證即使沒有自動分出洞號仍會打斷
        sc_pen = compute_round_scorecard(evs, [DEMO_LOADED], {}, {})
        assert not any(
            s["suggestion_type"] == "provisional_merge" for s in sc_pen["pending_suggestions"]
        ), (penalty_pos, penalty_manual_hole)

    # 5. 推桿與挖起桿嚴禁建議暫定球合併
    for cat, code in (("putter", "PT"), ("wedge", "PW")):
        evs = [
            _make_mem_event(1, t0, tag_uid="04EE0001", tag_name=code, club_code=code, club_category=cat, lat=tee5[0], lon=tee5[1], manual_hole=5),
            _make_mem_event(2, t0 + timedelta(seconds=40), tag_uid="04EE0001", tag_name=code, club_code=code, club_category=cat, lat=tee5[0] + 0.00001, lon=tee5[1], manual_hole=5),
            _make_mem_event(3, t0 + timedelta(seconds=140), tag_uid="04AA0003", tag_name="7I", club_code="7I", club_category="iron", lat=mid5[0], lon=mid5[1], manual_hole=5),
        ]
        sc_excl = compute_round_scorecard(evs, [DEMO_LOADED], {}, {})
        assert not any(s["suggestion_type"] == "provisional_merge" for s in sc_excl["pending_suggestions"])


def test_benchmark_100_synthetic_rounds_in_memory():
    """100 場合成資料（每場 18 洞約 70 桿，共 7,000 筆事件）純計算速度基準。"""
    base_dt = datetime(2026, 1, 1, 0, 0, 0, tzinfo=timezone.utc)
    all_rounds: list[list[dict[str, Any]]] = []
    next_id = 1
    for r_idx in range(100):
        r_events = _build_synthetic_18_hole_mem_round(next_id, base_dt + timedelta(days=r_idx))
        next_id += len(r_events)
        all_rounds.append(r_events)

    t_list_start = time.perf_counter()
    summaries = [
        scorecard_to_round_summary(compute_round_scorecard(evs, [DEMO_LOADED], {}, {}))
        for evs in all_rounds
    ]
    list_elapsed = time.perf_counter() - t_list_start

    t_one_start = time.perf_counter()
    one_sc = compute_round_scorecard(all_rounds[-1], [DEMO_LOADED], {}, {})
    one_elapsed = time.perf_counter() - t_one_start

    assert len(summaries) == 100
    assert one_sc["summary"]["total"]["holes_played"] == 18
    print(f"\n[BENCHMARK-MEM] 100 rounds list={list_elapsed:.3f}s, single scorecard={one_elapsed:.4f}s")


# ===========================================================================
# 3. 完整 PostgreSQL 整合測試（於 GitHub CI 臨時 PostGIS 強制執行）
# ===========================================================================

def _reset_all_step5_tables_via_admin():
    admin_url = os.getenv("ADMIN_DATABASE_URL", "").strip()
    if not admin_url:
        pytest.skip("ADMIN_DATABASE_URL not set")
    with psycopg.connect(admin_url, autocommit=True) as conn:
        for tbl, fn in (
            ("suggestion_resolutions", "prevent_suggestion_resolutions_mutation"),
            ("hole_stroke_adjustments", "prevent_hole_stroke_adjustments_mutation"),
            ("event_hole_overrides", "prevent_event_hole_overrides_mutation"),
            ("course_revisions", "prevent_course_revisions_mutation"),
            ("event_adjustments", "prevent_event_adjustments_mutation"),
            ("tag_bindings", "prevent_tag_bindings_mutation"),
            ("raw_events", "prevent_raw_events_mutation"),
        ):
            conn.execute(f"DROP TRIGGER IF EXISTS trg_{tbl}_no_truncate ON {tbl};")
        conn.execute(
            "TRUNCATE TABLE suggestion_resolutions, hole_stroke_adjustments, "
            "event_hole_overrides, course_revisions, event_adjustments, "
            "tag_bindings, raw_events RESTART IDENTITY CASCADE;"
        )
        for tbl, fn in (
            ("raw_events", "prevent_raw_events_mutation"),
            ("tag_bindings", "prevent_tag_bindings_mutation"),
            ("event_adjustments", "prevent_event_adjustments_mutation"),
            ("course_revisions", "prevent_course_revisions_mutation"),
            ("event_hole_overrides", "prevent_event_hole_overrides_mutation"),
            ("hole_stroke_adjustments", "prevent_hole_stroke_adjustments_mutation"),
            ("suggestion_resolutions", "prevent_suggestion_resolutions_mutation"),
        ):
            conn.execute(
                f"CREATE TRIGGER trg_{tbl}_no_truncate "
                f"BEFORE TRUNCATE ON {tbl} FOR EACH STATEMENT EXECUTE FUNCTION {fn}();"
            )


def _seed_demo_course_and_tags(cookie: str, admin_url: str):
    courses = load_and_validate_course_file(REPO_ROOT / "shared" / "demo_course.json")
    engine = create_engine(make_url(admin_url).set(drivername="postgresql+psycopg"))
    try:
        with engine.connect() as conn:
            res1 = import_courses_in_tx(conn, courses)
            conn.commit()
            assert res1[0]["status"] == "inserted"
            # 同內容重匯不得重複新增
            res2 = import_courses_in_tx(conn, courses)
            conn.commit()
            assert res2[0]["status"] == "unchanged"
            assert res2[0]["revision_id"] == res1[0]["revision_id"]
    finally:
        engine.dispose()

    hdrs = {"Origin": ALLOWED_ORIGIN, "Cookie": f"{COOKIE_NAME}={cookie}"}
    tag_defs = [
        ("04AA0001", {"binding_type": "club", "club_code": "1W"}),
        ("04AA0002", {"binding_type": "club", "club_code": "5W"}),
        ("04AA0003", {"binding_type": "club", "club_code": "7I"}),
        ("04AA0006", {"binding_type": "club", "club_code": "PT"}),
        ("04FF0001", {"binding_type": "penalty"}),
    ]
    for uid, payload in tag_defs:
        r = _req("PUT", f"/api/v1/tags/{uid}", headers=hdrs, json=payload)
        assert r.status_code == 200, (uid, r.text)


def _upload_phone_events(cookie: str, events: list[dict[str, Any]]) -> None:
    hdrs = {"Origin": ALLOWED_ORIGIN, "Cookie": f"{COOKIE_NAME}={cookie}"}
    for i in range(0, len(events), 100):
        r = _req(
            "POST",
            "/api/v1/events",
            headers=hdrs,
            json={"device_id": PHONE_ID, "events": events[i : i + 100]},
        )
        assert r.status_code == 200, r.text


@pytest.mark.skipif(not _db_tests_enabled(), reason="DATABASE_URL not configured")
def test_db_004_append_only_triggers_and_raw_events_immutability(configured_step5_auth):
    db_url = _require_db_url()
    admin_url = os.getenv("ADMIN_DATABASE_URL", "").strip()
    _reset_all_step5_tables_via_admin()

    cookie = _login_cookie()
    _seed_demo_course_and_tags(cookie, admin_url)

    tee1, mid1, green1 = _hole_coords(1)
    _upload_phone_events(
        cookie,
        [
            _sample_phone_event(1, utc_time="2026-12-21T01:00:00Z", tag_uid="04AA0001", lat=tee1[0], lon=tee1[1]),
            _sample_phone_event(2, utc_time="2026-12-21T01:00:30Z", tag_uid="04AA0003", lat=tee1[0] + 0.00001, lon=tee1[1]),
            _sample_phone_event(3, utc_time="2026-12-21T01:03:00Z", tag_uid="04AA0006", lat=green1[0], lon=green1[1]),
        ],
    )

    with psycopg.connect(admin_url) as conn:
        raw_before = conn.execute(
            "SELECT id, device_id, boot_id, seq, utc_time, tag_uid, lat, lon FROM raw_events ORDER BY id"
        ).fetchall()

    # 寫入四張新表各至少一筆
    post_hdrs = {"Origin": ALLOWED_ORIGIN, "Cookie": f"{COOKIE_NAME}={cookie}"}
    assert _req("POST", "/api/v1/events/1/hole-override", headers=post_hdrs, json={"action": "set", "hole_number": 1}).status_code == 200
    assert _req("POST", "/api/v1/rounds/e1/holes/1/strokes", headers=post_hdrs, json={"action": "set", "manual_delta": 1}).status_code == 200
    assert _req(
        "POST",
        "/api/v1/suggestions/resolve",
        headers=post_hdrs,
        json={"suggestion_type": "club_switch", "target_event_id": 1, "paired_event_id": 2, "action": "reject"},
    ).status_code == 200

    # 驗證四張新表對 UPDATE / DELETE / TRUNCATE 一律被拒（含 admin 觸發器與 golf_app 權限）
    new_tables = (
        ("course_revisions", "UPDATE course_revisions SET name = 'hack' WHERE id = 1"),
        ("event_hole_overrides", "UPDATE event_hole_overrides SET hole_number = 2 WHERE id = 1"),
        ("hole_stroke_adjustments", "UPDATE hole_stroke_adjustments SET manual_delta = 5 WHERE id = 1"),
        ("suggestion_resolutions", "UPDATE suggestion_resolutions SET action = 'accept' WHERE id = 1"),
    )
    for url_to_test in (admin_url, db_url):
        engine = create_engine(make_url(url_to_test).set(drivername="postgresql+psycopg"))
        try:
            for tbl, update_sql in new_tables:
                for sql in (update_sql, f"DELETE FROM {tbl} WHERE id = 1", f"TRUNCATE TABLE {tbl}"):
                    with engine.connect() as conn:
                        with pytest.raises(SQLAlchemyError):
                            conn.execute(text(sql))
                            conn.commit()
                        conn.rollback()
        finally:
            engine.dispose()

    # raw_events 前後內容必須完全相同
    with psycopg.connect(admin_url) as conn:
        raw_after = conn.execute(
            "SELECT id, device_id, boot_id, seq, utc_time, tag_uid, lat, lon FROM raw_events ORDER BY id"
        ).fetchall()
    assert raw_after == raw_before


@pytest.mark.skipif(not _db_tests_enabled(), reason="DATABASE_URL not configured")
def test_db_accept_suggestion_then_unhide_on_map_restores_stroke_and_no_reprompt(configured_step5_auth):
    _require_db_url()
    admin_url = os.getenv("ADMIN_DATABASE_URL", "").strip()
    _reset_all_step5_tables_via_admin()
    cookie = _login_cookie()
    _seed_demo_course_and_tags(cookie, admin_url)

    tee1, mid1, green1 = _hole_coords(1)
    _upload_phone_events(
        cookie,
        [
            _sample_phone_event(1, utc_time="2026-12-21T01:00:00Z", tag_uid="04AA0001", lat=tee1[0], lon=tee1[1]),
            _sample_phone_event(2, utc_time="2026-12-21T01:02:00Z", tag_uid="04AA0002", lat=mid1[0], lon=mid1[1]),
            _sample_phone_event(3, utc_time="2026-12-21T01:02:35Z", tag_uid="04AA0003", lat=mid1[0] + 0.00001, lon=mid1[1]),
            _sample_phone_event(4, utc_time="2026-12-21T01:05:00Z", tag_uid="04AA0006", lat=green1[0], lon=green1[1]),
        ],
    )

    get_hdrs = {"Cookie": f"{COOKIE_NAME}={cookie}"}
    post_hdrs = {"Origin": ALLOWED_ORIGIN, "Cookie": f"{COOKIE_NAME}={cookie}"}

    # 1. 初始：第 1 洞 4 桿，有 1 筆 club_switch 待確認建議（target=2, paired=3）
    sc0 = _req("GET", "/api/v1/rounds/e1", headers=get_hdrs)
    assert sc0.status_code == 200
    d0 = sc0.json()
    _validate_endpoint_response("round_scorecard", d0)
    h1_0 = next(h for h in d0["holes"] if h["hole_number"] == 1)
    assert h1_0["strokes"] == 4
    assert len(d0["pending_suggestions"]) == 1
    sugg = d0["pending_suggestions"][0]
    assert sugg["suggestion_type"] == "club_switch"
    assert sugg["target_event_id"] == 2
    assert sugg["paired_event_id"] == 3

    # 2. 接受建議 → 事件 2 被隱藏、第 1 洞變 3 桿、建議移入 resolved_suggestions(accepted)
    r_acc = _req(
        "POST",
        "/api/v1/suggestions/resolve",
        headers=post_hdrs,
        json={"suggestion_type": "club_switch", "target_event_id": 2, "paired_event_id": 3, "action": "accept"},
    )
    assert r_acc.status_code == 200
    _validate_endpoint_response("suggestion_resolve", r_acc.json())
    assert r_acc.json()["changed"] is True
    assert r_acc.json()["status"] == "accepted"

    d1 = _req("GET", "/api/v1/rounds/e1", headers=get_hdrs).json()
    assert next(h for h in d1["holes"] if h["hole_number"] == 1)["strokes"] == 3
    assert len(d1["pending_suggestions"]) == 0
    assert len(d1["resolved_suggestions"]) == 1
    assert d1["resolved_suggestions"][0]["status"] == "accepted"

    # 3. 到地圖頁把事件 2 還原顯示（POST /api/v1/events/2/adjustments show）
    r_show = _req("POST", "/api/v1/events/2/adjustments", headers=post_hdrs, json={"action": "show"})
    assert r_show.status_code == 200

    # 4. 驗證：成績多回 1 桿（回 4 桿）、不再重新提示、且紀錄留在 resolved_suggestions(rejected) 仍可還原
    d2 = _req("GET", "/api/v1/rounds/e1", headers=get_hdrs).json()
    _validate_endpoint_response("round_scorecard", d2)
    assert next(h for h in d2["holes"] if h["hole_number"] == 1)["strokes"] == 4
    assert len(d2["pending_suggestions"]) == 0
    assert len(d2["resolved_suggestions"]) == 1
    assert d2["resolved_suggestions"][0]["status"] == "rejected"

    # 5. 還原該筆建議（reset）→ 重新回到待確認
    r_reset = _req(
        "POST",
        "/api/v1/suggestions/resolve",
        headers=post_hdrs,
        json={"suggestion_type": "club_switch", "target_event_id": 2, "paired_event_id": 3, "action": "reset"},
    )
    assert r_reset.status_code == 200
    assert r_reset.json()["status"] == "pending"
    assert r_reset.json()["event_adjustment_id"] is None  # 已經顯示，不動 event_adjustments

    d3 = _req("GET", "/api/v1/rounds/e1", headers=get_hdrs).json()
    assert len(d3["pending_suggestions"]) == 1
    assert len(d3["resolved_suggestions"]) == 0


@pytest.mark.skipif(not _db_tests_enabled(), reason="DATABASE_URL not configured")
def test_db_manual_strokes_idempotent_and_concurrent(configured_step5_auth):
    _require_db_url()
    admin_url = os.getenv("ADMIN_DATABASE_URL", "").strip()
    _reset_all_step5_tables_via_admin()
    cookie = _login_cookie()
    _seed_demo_course_and_tags(cookie, admin_url)

    tee1, _, green1 = _hole_coords(1)
    _upload_phone_events(
        cookie,
        [
            _sample_phone_event(1, utc_time="2026-12-21T01:00:00Z", tag_uid="04AA0001", lat=tee1[0], lon=tee1[1]),
            _sample_phone_event(2, utc_time="2026-12-21T01:04:00Z", tag_uid="04AA0006", lat=green1[0], lon=green1[1]),
        ],
    )
    post_hdrs = {"Origin": ALLOWED_ORIGIN, "Cookie": f"{COOKIE_NAME}={cookie}"}

    # 同一請求連續送兩次：第二次 changed=False，只算一次
    r1 = _req("POST", "/api/v1/rounds/e1/holes/1/strokes", headers=post_hdrs, json={"action": "set", "manual_delta": 1})
    assert r1.status_code == 200
    _validate_endpoint_response("round_hole_strokes", r1.json())
    assert r1.json()["changed"] is True
    assert r1.json()["strokes"] == 3

    r2 = _req("POST", "/api/v1/rounds/e1/holes/1/strokes", headers=post_hdrs, json={"action": "set", "manual_delta": 1})
    assert r2.status_code == 200
    assert r2.json()["changed"] is False
    assert r2.json()["adjustment_id"] is None
    assert r2.json()["strokes"] == 3

    # 兩個請求同時送出（manual_delta=2）：嚴格序列化，僅寫入一筆且結果只算一次（2 + 2 = 4）
    def send_delta_2():
        return _req("POST", "/api/v1/rounds/e1/holes/1/strokes", headers=post_hdrs, json={"action": "set", "manual_delta": 2})

    with ThreadPoolExecutor(max_workers=2) as pool:
        f1 = pool.submit(send_delta_2)
        f2 = pool.submit(send_delta_2)
        res_a, res_b = f1.result(), f2.result()

    assert res_a.status_code == 200 and res_b.status_code == 200
    changed_flags = sorted([res_a.json()["changed"], res_b.json()["changed"]])
    assert changed_flags == [False, True]
    assert res_a.json()["strokes"] == 4 and res_b.json()["strokes"] == 4

    with psycopg.connect(admin_url) as conn:
        cnt = conn.execute("SELECT COUNT(*) FROM hole_stroke_adjustments").fetchone()[0]
    assert cnt == 2  # 一次 delta=1、一次 delta=2

    # 減到 < 1 桿應回 409
    r_bad = _req("POST", "/api/v1/rounds/e1/holes/1/strokes", headers=post_hdrs, json={"action": "set", "manual_delta": -2})
    assert r_bad.status_code == 409


@pytest.mark.skipif(not _db_tests_enabled(), reason="DATABASE_URL not configured")
def test_db_late_backfill_merges_two_segments_without_losing_or_leaking_state(configured_step5_auth):
    _require_db_url()
    admin_url = os.getenv("ADMIN_DATABASE_URL", "").strip()
    _reset_all_step5_tables_via_admin()
    cookie = _login_cookie()
    _seed_demo_course_and_tags(cookie, admin_url)

    tee1, mid1, green1 = _hole_coords(1)
    tee5, mid5, green5 = _hole_coords(5)
    tee10, _, green10 = _hole_coords(10)

    # 先上傳兩段暫時相隔 > 3 小時的片段 A (01:00) 與片段 B (04:30)，以及隔天另一場球局 C (隔日 01:00)
    _upload_phone_events(
        cookie,
        [
            # 片段 A（id 1, 2, 3）
            _sample_phone_event(1, utc_time="2026-12-21T01:00:00Z", tag_uid="04AA0001", lat=tee1[0], lon=tee1[1]),
            _sample_phone_event(2, utc_time="2026-12-21T01:02:00Z", tag_uid="04AA0002", lat=mid1[0], lon=mid1[1]),
            _sample_phone_event(3, utc_time="2026-12-21T01:02:30Z", tag_uid="04AA0003", lat=mid1[0] + 0.00001, lon=mid1[1]),
            # 片段 B（id 4, 5，距片段 A 3.5 小時，暫時被切為不同球局）
            _sample_phone_event(4, utc_time="2026-12-21T04:30:00Z", tag_uid="04AA0001", lat=tee10[0], lon=tee10[1]),
            _sample_phone_event(5, utc_time="2026-12-21T04:33:00Z", tag_uid="04AA0006", lat=green10[0], lon=green10[1]),
            # 別場球局 C（隔天 id 6, 7）
            _sample_phone_event(6, utc_time="2026-12-22T01:00:00Z", tag_uid="04AA0001", lat=tee1[0], lon=tee1[1]),
            _sample_phone_event(7, utc_time="2026-12-22T01:04:00Z", tag_uid="04AA0006", lat=green1[0], lon=green1[1]),
        ],
    )

    get_hdrs = {"Cookie": f"{COOKIE_NAME}={cookie}"}
    post_hdrs = {"Origin": ALLOWED_ORIGIN, "Cookie": f"{COOKIE_NAME}={cookie}"}

    # 合併前應有 3 場
    r_list0 = _req("GET", "/api/v1/rounds", headers=get_hdrs).json()
    _validate_endpoint_response("rounds_list", r_list0)
    assert len(r_list0["rounds"]) == 3

    # 在片段 A：改事件 1 洞號為第 2 洞、第 1 洞手動 +1、接受建議 (2,3)
    assert _req("POST", "/api/v1/events/1/hole-override", headers=post_hdrs, json={"action": "set", "hole_number": 2}).status_code == 200
    assert _req("POST", "/api/v1/rounds/e1/holes/1/strokes", headers=post_hdrs, json={"action": "set", "manual_delta": 1}).status_code == 200
    assert _req(
        "POST",
        "/api/v1/suggestions/resolve",
        headers=post_hdrs,
        json={"suggestion_type": "club_switch", "target_event_id": 2, "paired_event_id": 3, "action": "accept"},
    ).status_code == 200

    # 在片段 B：第 10 洞手動 +2、且對第 1 洞手動設為 +3（較晚寫入，合併後 Last-Write-Wins 應為 +3 而非 +4）
    assert _req("POST", "/api/v1/rounds/e4/holes/10/strokes", headers=post_hdrs, json={"action": "set", "manual_delta": 2}).status_code == 200
    assert _req("POST", "/api/v1/rounds/e4/holes/1/strokes", headers=post_hdrs, json={"action": "set", "manual_delta": 3}).status_code == 200

    # 晚到補傳中段事件（02:45，把片段 A 與 B 橋接合併成同一場！）
    _upload_phone_events(
        cookie,
        [
            _sample_phone_event(8, utc_time="2026-12-21T02:45:00Z", tag_uid="04AA0001", lat=tee5[0], lon=tee5[1]),
        ],
    )

    # 合併後變成 2 場；舊 round_id e4 仍可解析到合併後的同一場 e1
    r_list1 = _req("GET", "/api/v1/rounds", headers=get_hdrs).json()
    assert len(r_list1["rounds"]) == 2
    merged = _req("GET", "/api/v1/rounds/e4", headers=get_hdrs).json()
    assert merged["round_id"] == "e1"

    # 驗證：改過的洞號、加減桿（第 10 洞 +2、第 1 洞 Last-Write-Wins = +3）、建議處理結果（accepted）全部都在
    ev1 = next(e for e in merged["events"] if e["id"] == 1)
    assert ev1["effective_hole"] == 2
    assert ev1["is_hole_overridden"] is True
    h10 = next(h for h in merged["holes"] if h["hole_number"] == 10)
    assert h10["manual_delta"] == 2
    h1 = next(h for h in merged["holes"] if h["hole_number"] == 1)
    assert h1["manual_delta"] == 3
    assert len(merged["resolved_suggestions"]) == 1
    assert merged["resolved_suggestions"][0]["status"] == "accepted"

    # 驗證：隔天別場 C（e6）完全未受污染
    other = _req("GET", "/api/v1/rounds/e6", headers=get_hdrs).json()
    assert other["round_id"] == "e6"
    assert next(h for h in other["holes"] if h["hole_number"] == 1)["manual_delta"] == 0
    assert next(h for h in other["holes"] if h["hole_number"] == 10)["manual_delta"] == 0
    assert len(other["resolved_suggestions"]) == 0


@pytest.mark.skipif(not _db_tests_enabled(), reason="DATABASE_URL not configured")
def test_db_benchmark_100_synthetic_rounds_api(configured_step5_auth):
    """在真實 PostGIS 下以 100 場合成資料（~7,000 筆事件）實測 GET /api/v1/rounds 與單場成績卡耗時。"""
    _require_db_url()
    admin_url = os.getenv("ADMIN_DATABASE_URL", "").strip()
    _reset_all_step5_tables_via_admin()
    cookie = _login_cookie()
    _seed_demo_course_and_tags(cookie, admin_url)

    base_dt = datetime(2026, 1, 1, 0, 0, 0, tzinfo=timezone.utc)
    rows_to_insert: list[tuple[Any, ...]] = []
    seq = 1
    for r_idx in range(100):
        cur = base_dt + timedelta(days=r_idx)
        for h_num in range(1, 19):
            tee, mid, green = _hole_coords(h_num)
            par = DEMO_LOADED.raw_holes[h_num]["par"]
            pts = (
                [("04AA0003", tee), ("04AA0006", green), ("04AA0006", (green[0] + 0.00001, green[1]))]
                if par == 3
                else [
                    ("04AA0001", tee),
                    ("04AA0003", mid),
                    ("04AA0006", green),
                    ("04AA0006", (green[0] + 0.00001, green[1])),
                ]
            )
            for uid, (lat, lon) in pts:
                rows_to_insert.append((PHONE_ID, 0, seq, cur, uid, lat, lon, 4.0))
                seq += 1
                cur += timedelta(seconds=120)

    with psycopg.connect(admin_url) as conn:
        with conn.cursor() as cur_db:
            cur_db.executemany(
                "INSERT INTO raw_events (device_id, boot_id, seq, utc_time, tag_uid, lat, lon, accuracy_m) "
                "VALUES (%s, %s, %s, %s, %s, %s, %s, %s)",
                rows_to_insert,
            )
        conn.commit()

    get_hdrs = {"Cookie": f"{COOKIE_NAME}={cookie}"}

    t0 = time.perf_counter()
    r_list = _req("GET", "/api/v1/rounds", headers=get_hdrs)
    list_elapsed = time.perf_counter() - t0
    assert r_list.status_code == 200
    body = r_list.json()
    assert len(body["rounds"]) == 100
    _validate_endpoint_response("rounds_list", body)

    newest_id = body["rounds"][0]["round_id"]
    t1 = time.perf_counter()
    r_one = _req("GET", f"/api/v1/rounds/{newest_id}", headers=get_hdrs)
    one_elapsed = time.perf_counter() - t1
    assert r_one.status_code == 200
    _validate_endpoint_response("round_scorecard", r_one.json())

    print(
        f"\n[BENCHMARK-DB] 100 rounds ({len(rows_to_insert)} events): "
        f"GET /api/v1/rounds={list_elapsed:.3f}s, GET /api/v1/rounds/{{id}}={one_elapsed:.3f}s"
    )


@pytest.mark.skipif(not _db_tests_enabled(), reason="DATABASE_URL not configured")
def test_db_club_stats_and_round_analysis_api(configured_step5_auth):
    _require_db_url()
    admin_url = os.getenv("ADMIN_DATABASE_URL", "").strip()
    _reset_all_step5_tables_via_admin()
    cookie = _login_cookie()
    _seed_demo_course_and_tags(cookie, admin_url)
    hdrs = {"Cookie": f"{COOKIE_NAME}={cookie}"}

    empty = _req("GET", "/api/v1/stats/clubs", headers=hdrs)
    assert empty.status_code == 200
    _validate_endpoint_response("club_stats", empty.json())
    assert empty.json() == {"clubs": [], "rounds_used": 0}

    tee1, mid1, green1 = _hole_coords(1)
    _upload_phone_events(
        cookie,
        [
            _sample_phone_event(1, utc_time="2026-12-21T01:00:00Z", tag_uid="04AA0001", lat=tee1[0], lon=tee1[1]),
            _sample_phone_event(2, utc_time="2026-12-21T01:04:00Z", tag_uid="04AA0003", lat=mid1[0], lon=mid1[1]),
            _sample_phone_event(3, utc_time="2026-12-21T01:08:00Z", tag_uid="04AA0006", lat=green1[0], lon=green1[1]),
        ],
    )

    stats = _req("GET", "/api/v1/stats/clubs", headers=hdrs)
    assert stats.status_code == 200
    _validate_endpoint_response("club_stats", stats.json())
    assert stats.json()["rounds_used"] == 1
    assert {c["club_code"] for c in stats.json()["clubs"]} == {"1W", "7I"}

    analysis = _req("GET", "/api/v1/rounds/e1/analysis", headers=hdrs)
    assert analysis.status_code == 200
    _validate_endpoint_response("round_analysis", analysis.json())
    assert analysis.json()["putts"] == 1

    coach = _req("GET", "/api/v1/stats/coach", headers=hdrs)
    assert coach.status_code == 200
    _validate_endpoint_response("coach_report", coach.json())
    # 只記了 1 洞：算打過一場，但不下結論
    assert (coach.json()["rounds_played"], coach.json()["rounds_used"]) == (1, 0)
    assert coach.json()["leaks"] == [] and coach.json()["trend"] == []

    assert _req("GET", "/api/v1/rounds/e999/analysis", headers=hdrs).status_code == 404
    assert _req("GET", "/api/v1/stats/clubs").status_code == 401


@pytest.mark.skipif(not _db_tests_enabled(), reason="DATABASE_URL not configured")
def test_db_locate_course_uses_stored_course_then_openstreetmap(configured_step5_auth, monkeypatch):
    _require_db_url()
    admin_url = os.getenv("ADMIN_DATABASE_URL", "").strip()
    _reset_all_step5_tables_via_admin()
    cookie = _login_cookie()
    _seed_demo_course_and_tags(cookie, admin_url)
    hdrs = {"Origin": ALLOWED_ORIGIN, "Cookie": f"{COOKIE_NAME}={cookie}"}

    def square(way_id, lat, lon, **tags):
        ring = [(lat, lon), (lat, lon + 0.0001), (lat + 0.0001, lon + 0.0001), (lat, lon)]
        return {"type": "way", "id": way_id, "tags": tags, "geometry": [{"lat": a, "lon": b} for a, b in ring]}

    elements = []
    for ref in range(1, 10):
        lon = 30.0 + ref * 0.0006
        elements.append(
            {
                "type": "way",
                "id": 700 + ref,
                "tags": {"golf": "hole", "ref": str(ref), "par": "4"},
                "geometry": [{"lat": 30.0, "lon": lon}, {"lat": 30.003, "lon": lon}],
            }
        )
        elements.append(square(800 + ref, 30.003, lon, golf="green"))

    calls = []

    def fake_fetch(query):
        calls.append(query)
        return {"elements": elements}

    monkeypatch.setattr("main.fetch_overpass", fake_fetch)
    monkeypatch.setattr("main.osm_gate", QueryGate(min_interval_s=0))

    tee1 = _hole_coords(1)[0]
    stored = _req("POST", "/api/v1/courses/locate", headers=hdrs, json={"lat": tee1[0], "lon": tee1[1]})
    assert stored.status_code == 200
    _validate_endpoint_response("course_locate", stored.json())
    assert stored.json()["status"] == "ready" and calls == []

    body = {"lat": 30.001, "lon": 30.001}
    for _ in range(2):
        loaded = _req("POST", "/api/v1/courses/locate", headers=hdrs, json=body)
        assert loaded.status_code == 200
        _validate_endpoint_response("course_locate", loaded.json())
        assert [(c["course_id"], c["name"]) for c in loaded.json()["courses"]] == [("osm-701", "OpenStreetMap 球場")]
    assert len(calls) == 1

    assert _req("POST", "/api/v1/courses/locate", headers=hdrs, json={"lat": 91, "lon": 0}).status_code == 400
    assert _req("POST", "/api/v1/courses/locate", json=body).status_code == 403


@pytest.mark.skipif(not _db_tests_enabled(), reason="DATABASE_URL not configured")
def test_db_dates_follow_the_browser_timezone(configured_step5_auth):
    _require_db_url()
    _reset_all_step5_tables_via_admin()
    cookie = _login_cookie()
    _upload_phone_events(cookie, [_sample_phone_event(1, utc_time="2026-12-20T20:00:00Z")])

    taipei = _req("GET", "/api/v1/map/days", headers={"Cookie": f"{COOKIE_NAME}={cookie}"})
    assert [d["date"] for d in taipei.json()["days"]] == ["2026-12-21"]

    headers = {"Cookie": f"{COOKIE_NAME}={cookie}; golf_tz=America/New_York"}
    days = _req("GET", "/api/v1/map/days", headers=headers)
    _validate_endpoint_response("map_days", days.json())
    assert days.json()["timezone"] == "America/New_York"
    assert [d["date"] for d in days.json()["days"]] == ["2026-12-20"]

    rounds = _req("GET", "/api/v1/rounds", headers=headers)
    _validate_endpoint_response("rounds_list", rounds.json())
    assert rounds.json()["rounds"][0]["local_date"] == "2026-12-20"
