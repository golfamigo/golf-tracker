"""球道圖合約 v1.1、轉換工具、唯讀 API、回滾相容、分洞不變性與 100 場效能對照測試。

全部測試僅使用版本庫內虛構球場（shared/demo_course.json，Null Island 0°, 0°）與合成外框，
絕不含真實球場座標、真實軌跡、密碼或金鑰。
"""

from __future__ import annotations

import copy
from datetime import datetime, timedelta, timezone
import json
import math
import os
from pathlib import Path
import time
from typing import Any

from jsonschema import Draft202012Validator as Validator
import psycopg
import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.engine import make_url

from convert_course_map import build_course_map_bundle, verify_course_map_invariants
from hole_assigner import parse_course_geometry
from import_courses import (
    CourseImportError,
    MAX_OUTLINE_POINTS,
    MAX_OUTLINES_PER_COURSE,
    MAX_OUTLINES_PER_HOLE,
    _canonicalize_course,
    import_courses_in_tx,
    validate_course_bundle,
)
from scorecard_store import (
    _ACTIVE_COURSES_SQL,
    build_loaded_course,
    compute_round_scorecard,
    scorecard_to_round_summary,
)
from security import COOKIE_NAME
from test_step2 import (
    ALLOWED_ORIGIN,
    PHONE_ID,
    TEST_API_KEY,
    _db_tests_enabled,
    _login_cookie,
    _require_db_url,
)
from test_step5 import (
    DEMO_BUNDLE,
    DEMO_COURSE_DICT,
    DEMO_LOADED,
    WEB_CONTRACT,
    _build_synthetic_18_hole_mem_round,
    _hole_coords,
    _make_mem_event,
    _req,
    _reset_all_step5_tables_via_admin,
    _seed_demo_course_and_tags,
    _validate_endpoint_response,
    configured_step5_auth,  # noqa: F401
)

REPO_ROOT = Path(__file__).resolve().parents[1]


def _make_synthetic_outlines_for_demo(
    course_dict: dict[str, Any],
    *,
    shapes_per_hole: int = 18,
    skip_holes: set[int] | None = None,
) -> list[dict[str, Any]]:
    """為虛構 Null Island 球場產生合計約 318+ 個合成外框（所有頂點皆貼近各洞路線）。"""
    skip = skip_holes or set()
    outlines: list[dict[str, Any]] = []
    kinds_cycle = [
        "grass",
        "fairway",
        "green",
        "green2",
        "bunker",
        "water",
        "tee",
        "trees",
        "path",
        "patharea",
        "unsure",
    ]
    for h in course_dict["holes"]:
        h_num = int(h["hole"])
        if h_num in skip:
            continue
        r0 = h["route"][0]
        r1 = h["route"][-1]
        mid_lat = (float(r0[0]) + float(r1[0])) / 2.0
        mid_lon = (float(r0[1]) + float(r1[1])) / 2.0

        for idx in range(shapes_per_hole):
            kind = kinds_cycle[idx % len(kinds_cycle)]
            off = (idx % 5) * 0.00004
            if kind in ("path", "unsure"):
                pts = [
                    [round(float(r0[0]) + off, 6), round(float(r0[1]) + off, 6)],
                    [round(mid_lat + off, 6), round(mid_lon + off, 6)],
                    [round(float(r1[0]) + off, 6), round(float(r1[1]) + off, 6)],
                ]
                shape: dict[str, Any] = {
                    "hole": h_num,
                    "kind": kind,
                    "certain": kind != "unsure",
                    "points": pts,
                    "est_error_m": 2.5 if kind == "path" else 5.0,
                }
                if kind == "path":
                    shape["width"] = 2.5
                outlines.append(shape)
            else:
                # 12 點多邊形模擬真實外框資料量
                pts = []
                for k in range(12):
                    ang = (2.0 * math.pi * k) / 12.0
                    pts.append(
                        [
                            round(mid_lat + off + math.sin(ang) * 0.00008, 6),
                            round(mid_lon + off + math.cos(ang) * 0.00008, 6),
                        ]
                    )
                outlines.append(
                    {
                        "hole": h_num,
                        "kind": kind,
                        "certain": kind != "green2",
                        "points": pts,
                        "est_error_m": 2.0 if kind != "green2" else 6.0,
                    }
                )
    return outlines


def _make_demo_v11_bundle(
    *,
    shapes_per_hole: int = 18,
    skip_holes: set[int] | None = None,
) -> dict[str, Any]:
    bundle = copy.deepcopy(DEMO_BUNDLE)
    bundle["schema_version"] = "1.1"
    bundle["courses"][0]["attribution"] = "© OpenStreetMap 貢獻者；內政部國土測繪中心 PHOTO2"
    bundle["courses"][0]["outlines"] = _make_synthetic_outlines_for_demo(
        bundle["courses"][0],
        shapes_per_hole=shapes_per_hole,
        skip_holes=skip_holes,
    )
    return bundle


def test_course_schema_ssot_synced_and_v10_v11_rules():
    shared_schema = (REPO_ROOT / "shared" / "course_schema.json").read_text(encoding="utf-8")
    backend_schema = (REPO_ROOT / "backend" / "course_schema.json").read_text(encoding="utf-8")
    assert shared_schema == backend_schema, "backend/course_schema.json must match shared/course_schema.json"

    parsed_schema = json.loads(shared_schema)
    assert parsed_schema["version"] == "1.1"

    # 1.0 無 outlines 可通過
    c10 = validate_course_bundle(copy.deepcopy(DEMO_BUNDLE))
    assert len(c10) == 1
    assert "outlines" not in c10[0]

    # 1.0 含 outlines 必須拒絕
    bad_v10 = copy.deepcopy(DEMO_BUNDLE)
    bad_v10["courses"][0]["outlines"] = _make_synthetic_outlines_for_demo(DEMO_COURSE_DICT, shapes_per_hole=1)[:1]
    with pytest.raises(CourseImportError):
        validate_course_bundle(bad_v10)

    # 1.1 不含 outlines 仍可通過
    v11_no_outlines = copy.deepcopy(DEMO_BUNDLE)
    v11_no_outlines["schema_version"] = "1.1"
    c11_plain = validate_course_bundle(v11_no_outlines)
    assert len(c11_plain) == 1
    assert "outlines" not in c11_plain[0]

    # 1.1 含 11 種合法 kind（324 個外框）可通過
    v11_full = _make_demo_v11_bundle(shapes_per_hole=18)
    c11_full = validate_course_bundle(v11_full)
    assert len(c11_full) == 1
    assert len(c11_full[0]["outlines"]) == 18 * 18


def test_outline_validation_limits_points_holes_distance_and_no_coord_leak():
    base = _make_demo_v11_bundle(shapes_per_hole=1)
    # 確認基準可通過
    validate_course_bundle(base)

    # 1. 非法 kind 拒絕
    bad_kind = copy.deepcopy(base)
    bad_kind["courses"][0]["outlines"][0]["kind"] = "rough"
    with pytest.raises(CourseImportError):
        validate_course_bundle(bad_kind)

    # 2. 線（path）至少 2 點，1 點拒絕
    bad_line = copy.deepcopy(base)
    bad_line["courses"][0]["outlines"] = [
        {
            "hole": 1,
            "kind": "path",
            "certain": True,
            "points": [DEMO_COURSE_DICT["holes"][0]["route"][0]],
        }
    ]
    with pytest.raises(CourseImportError):
        validate_course_bundle(bad_line)

    # 3. 面（grass）至少 3 個相異頂點：2 點拒絕、退化 3 點封閉 [A, B, A] 也拒絕
    r0, r1 = DEMO_COURSE_DICT["holes"][0]["route"][0], DEMO_COURSE_DICT["holes"][0]["route"][1]
    for pts in ([r0, r1], [r0, r1, r0]):
        bad_poly = copy.deepcopy(base)
        bad_poly["courses"][0]["outlines"] = [
            {"hole": 1, "kind": "grass", "certain": True, "points": pts}
        ]
        with pytest.raises(CourseImportError):
            validate_course_bundle(bad_poly)

    # 4. 洞號不存在拒絕（9 洞球場 1..9 引用第 10 洞）
    nine_bundle = copy.deepcopy(base)
    nine_bundle["courses"][0]["hole_count"] = 9
    nine_bundle["courses"][0]["holes"] = nine_bundle["courses"][0]["holes"][:9]
    nine_bundle["courses"][0]["outlines"] = [
        {
            "hole": 10,
            "kind": "path",
            "certain": True,
            "points": [r0, r1],
        }
    ]
    with pytest.raises(CourseImportError, match="non-existent hole 10"):
        validate_course_bundle(nine_bundle)

    # 5. 超出單洞上限與單場上限拒絕
    too_many_hole = copy.deepcopy(base)
    too_many_hole["courses"][0]["outlines"] = [
        {"hole": 1, "kind": "path", "certain": True, "points": [r0, r1]}
        for _ in range(MAX_OUTLINES_PER_HOLE + 1)
    ]
    with pytest.raises(CourseImportError, match="exceed max"):
        validate_course_bundle(too_many_hole)

    too_many_course = copy.deepcopy(base)
    too_many_course["courses"][0]["outlines"] = [
        {"hole": (i % 18) + 1, "kind": "path", "certain": True, "points": [DEMO_COURSE_DICT["holes"][i % 18]["route"][0], DEMO_COURSE_DICT["holes"][i % 18]["route"][-1]]}
        for i in range(MAX_OUTLINES_PER_COURSE + 1)
    ]
    with pytest.raises(CourseImportError):
        validate_course_bundle(too_many_course)

    # 6. 超出單圖形點數上限拒絕
    too_many_pts = copy.deepcopy(base)
    too_many_pts["courses"][0]["outlines"] = [
        {
            "hole": 1,
            "kind": "path",
            "certain": True,
            "points": [r0 for _ in range(MAX_OUTLINE_POINTS + 1)],
        }
    ]
    with pytest.raises(CourseImportError):
        validate_course_bundle(too_many_pts)

    # 7. 經緯度顛倒或遠離球洞路線必拒，且錯誤訊息不得洩漏任何座標數字
    # 第 4 洞路線在 (0.0014, -0.0056) 附近，顛倒為 (-0.0056, 0.0014) 距離超過 1,000 公尺
    swapped_lat, swapped_lon = -0.005612, 0.001437
    swapped = copy.deepcopy(base)
    swapped["courses"][0]["outlines"] = [
        {
            "hole": 4,
            "kind": "path",
            "certain": True,
            "points": [[swapped_lat, swapped_lon], [swapped_lat + 0.0001, swapped_lon]],
        }
    ]
    with pytest.raises(CourseImportError) as exc_info:
        validate_course_bundle(swapped)
    err_msg = str(exc_info.value)
    assert "exceeds maximum allowed distance" in err_msg
    assert "0.005612" not in err_msg
    assert "0.001437" not in err_msg

    # 8. 超出 WGS84 範圍（例如台灣經度 121.4789 錯放成緯度）也必拒且不印座標
    wgs_swapped = copy.deepcopy(base)
    wgs_swapped["courses"][0]["outlines"] = [
        {
            "hole": 1,
            "kind": "path",
            "certain": True,
            "points": [[121.4789, 25.1543], [121.4791, 25.1544]],
        }
    ]
    with pytest.raises(CourseImportError) as exc_wgs:
        validate_course_bundle(wgs_swapped)
    assert "121.4789" not in str(exc_wgs.value)
    assert "25.1543" not in str(exc_wgs.value)


def test_canonicalize_course_includes_outlines_and_is_order_independent():
    c10 = _canonicalize_course(DEMO_COURSE_DICT)
    assert "outlines" not in c10

    v11_a = _make_demo_v11_bundle(shapes_per_hole=2)["courses"][0]
    v11_b = copy.deepcopy(v11_a)
    v11_b["outlines"].reverse()

    can_a = _canonicalize_course(v11_a)
    can_b = _canonicalize_course(v11_b)
    assert "outlines" in can_a
    assert can_a == can_b
    assert can_a != c10

    v11_changed = copy.deepcopy(v11_a)
    v11_changed["outlines"][0]["certain"] = not v11_changed["outlines"][0]["certain"]
    assert _canonicalize_course(v11_changed) != can_a


def test_convert_course_map_swaps_lonlat_and_preserves_holes_invariants():
    h1_r0 = DEMO_COURSE_DICT["holes"][0]["route"][0]  # [lat, lon]
    h1_r1 = DEMO_COURSE_DICT["holes"][0]["route"][1]
    # GeoJSON 使用 [lon, lat]，且 Polygon 含重複首尾點與多餘屬性
    geojson = {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "properties": {
                    "hole": 1,
                    "kind": "grass",
                    "name": "樹林間草地",
                    "certain": True,
                    "est_error_m": 3.0,
                    "note": "ignored",
                    "osm_way": 12345,
                },
                "geometry": {
                    "type": "Polygon",
                    "coordinates": [
                        [
                            [h1_r0[1] - 0.0001, h1_r0[0]],
                            [h1_r0[1] + 0.0001, h1_r0[0]],
                            [h1_r1[1] + 0.0001, h1_r1[0]],
                            [h1_r1[1] - 0.0001, h1_r1[0]],
                            [h1_r0[1] - 0.0001, h1_r0[0]],
                        ]
                    ],
                },
            },
            {
                "type": "Feature",
                "properties": {
                    "hole": 1,
                    "kind": "path",
                    "certain": True,
                    "width": 2.5,
                    "est_error_m": 1.5,
                },
                "geometry": {
                    "type": "LineString",
                    "coordinates": [
                        [h1_r0[1], h1_r0[0]],
                        [h1_r1[1], h1_r1[0]],
                    ],
                },
            },
        ],
    }

    converted = build_course_map_bundle(DEMO_BUNDLE, geojson)
    summary = verify_course_map_invariants(DEMO_BUNDLE, converted, expected_outlines=2)
    assert summary["course_id"] == "demo-fictional-18"
    assert summary["hole_count"] == 18
    assert summary["par_total"] == 72
    assert summary["outline_count"] == 2

    outlines = converted["courses"][0]["outlines"]
    # Polygon 重複尾點已去除，且座標已轉為 [lat, lon]
    assert outlines[0]["kind"] == "grass"
    assert len(outlines[0]["points"]) == 4
    assert outlines[0]["points"][0] == [h1_r0[0], h1_r0[1] - 0.0001]
    assert set(outlines[0].keys()) == {"hole", "kind", "certain", "points", "est_error_m"}
    assert outlines[1]["kind"] == "path"
    assert outlines[1]["width"] == 2.5
    assert outlines[1]["points"] == [[h1_r0[0], h1_r0[1]], [h1_r1[0], h1_r1[1]]]


def test_scoring_and_rollback_invariance_before_and_after_outlines():
    """匯入球道圖前後，同一批合成球局的分洞、桿數與待確認建議完全相同；舊版程式讀 1.1 資料也可正常運作。"""
    v10_course = copy.deepcopy(DEMO_COURSE_DICT)
    v11_course = _make_demo_v11_bundle(shapes_per_hole=18)["courses"][0]

    # 模擬舊版程式（未在 SQL 剔除 outlines）直接讀取 1.1 course_json
    geom_v10 = parse_course_geometry(v10_course)
    geom_v11 = parse_course_geometry(v11_course)
    assert geom_v10 == geom_v11

    loaded_v10 = build_loaded_course(v10_course)
    loaded_v11 = build_loaded_course(v11_course)

    start_dt = datetime(2026, 12, 23, 0, 0, 0, tzinfo=timezone.utc)
    events = _build_synthetic_18_hole_mem_round(1, start_dt)
    # 補上換桿建議與暫定球建議情境
    tee1, mid1, _ = _hole_coords(1)
    events.insert(
        1,
        _make_mem_event(
            9001,
            start_dt + timedelta(seconds=30),
            tag_uid="04AA0001",
            tag_name="1 號木桿",
            club_code="1W",
            club_category="wood",
            lat=tee1[0] + 0.00002,
            lon=tee1[1],
        ),
    )
    events.insert(
        3,
        _make_mem_event(
            9002,
            start_dt + timedelta(seconds=150),
            tag_uid="04AA0004",
            tag_name="9 號鐵",
            club_code="9I",
            club_category="iron",
            lat=mid1[0] + 0.00001,
            lon=mid1[1],
        ),
    )
    events.sort(key=lambda e: (e["_utc_dt"], e["id"]))

    sc_before = compute_round_scorecard(events, [loaded_v10], {}, {})
    sc_after = compute_round_scorecard(events, [loaded_v11], {}, {})

    assert sc_before["holes"] == sc_after["holes"]
    assert sc_before["summary"] == sc_after["summary"]
    assert sc_before["pending_suggestions"] == sc_after["pending_suggestions"]
    assert sc_before["provisional_reasons"] == sc_after["provisional_reasons"]
    assert [(e["id"], e["auto_hole"], e["effective_hole"]) for e in sc_before["events"]] == [
        (e["id"], e["auto_hole"], e["effective_hole"]) for e in sc_after["events"]
    ]
    assert "outlines" not in json.dumps(sc_after, ensure_ascii=False)
    assert "course_json - 'outlines'" in str(_ACTIVE_COURSES_SQL)


def test_benchmark_100_synthetic_rounds_in_memory_before_vs_after_outlines():
    """本機無 Docker 環境下以 100 場合成球局對照匯入 324 個外框前後的清單計算耗時。"""
    v10_course = copy.deepcopy(DEMO_COURSE_DICT)
    v11_course = _make_demo_v11_bundle(shapes_per_hole=18)["courses"][0]

    # 模擬 SQL 已以 (course_json - 'outlines') 排除 outlines 後的物件
    v11_stripped = {k: v for k, v in v11_course.items() if k != "outlines"}

    base_dt = datetime(2026, 1, 1, 0, 0, 0, tzinfo=timezone.utc)
    all_rounds: list[list[dict[str, Any]]] = []
    eid = 1
    for r_idx in range(100):
        r_events = _build_synthetic_18_hole_mem_round(eid, base_dt + timedelta(days=r_idx))
        eid += len(r_events)
        all_rounds.append(r_events)

    t0 = time.perf_counter()
    c_before = [build_loaded_course(v10_course)]
    summaries_before = [
        scorecard_to_round_summary(compute_round_scorecard(r, c_before, {}, {}))
        for r in all_rounds
    ]
    elapsed_before = time.perf_counter() - t0

    t1 = time.perf_counter()
    c_after = [build_loaded_course(v11_stripped)]
    summaries_after = [
        scorecard_to_round_summary(compute_round_scorecard(r, c_after, {}, {}))
        for r in all_rounds
    ]
    elapsed_after = time.perf_counter() - t1

    assert len(summaries_before) == 100
    assert summaries_before == summaries_after
    print(
        f"\n[BENCHMARK-MEM-HOLEMAP] 100 rounds: "
        f"before_outlines={elapsed_before:.3f}s, after_outlines_sql_stripped={elapsed_after:.3f}s"
    )


def test_course_map_endpoints_reject_unauthenticated_and_hardware_keys(configured_step5_auth):
    for path in ("/api/v1/courses/maps", "/api/v1/courses/demo-fictional-18/map"):
        r_anon = _req("GET", path)
        assert r_anon.status_code == 401
        assert "no-store" in r_anon.headers.get("cache-control", "").lower()

        r_xkey = _req("GET", path, headers={"X-API-Key": TEST_API_KEY})
        assert r_xkey.status_code == 401
        assert "no-store" in r_xkey.headers.get("cache-control", "").lower()

        r_bearer = _req("GET", path, headers={"Authorization": f"Bearer {TEST_API_KEY}"})
        assert r_bearer.status_code == 401
        assert "no-store" in r_bearer.headers.get("cache-control", "").lower()


@pytest.mark.skipif(not _db_tests_enabled(), reason="DATABASE_URL not configured")
def test_db_course_map_revisions_api_equivalence_and_100_round_benchmark(configured_step5_auth):
    """完整 PostGIS 整合測試：
    1. 1.0 重複匯入 unchanged → 1.1 首次匯入 inserted → 1.1 重複匯入 unchanged。
    2. GET /api/v1/courses/maps 只列出有球道圖的球場；GET /api/v1/courses/{id}/map 回傳路線、果嶺與外框。
    3. 匯入 1.1 球道圖前後，同一批 100 場合成球局的分洞、桿數、待確認建議完全相同，
       且實測 GET /api/v1/rounds 清單耗時對照。
    """
    _require_db_url()
    admin_url = os.getenv("ADMIN_DATABASE_URL", "").strip()
    _reset_all_step5_tables_via_admin()
    cookie = _login_cookie()
    _seed_demo_course_and_tags(cookie, admin_url)

    get_hdrs = {"Cookie": f"{COOKIE_NAME}={cookie}"}

    # 匯入另一座無外框的 9 洞 v1.0 球場（應不出現在 /api/v1/courses/maps）
    nine_v10 = copy.deepcopy(DEMO_BUNDLE)
    nine_v10["courses"][0]["course_id"] = "demo-plain-9"
    nine_v10["courses"][0]["name"] = "無外框 9 洞示範球場"
    nine_v10["courses"][0]["hole_count"] = 9
    nine_v10["courses"][0]["holes"] = nine_v10["courses"][0]["holes"][:9]

    target = make_url(admin_url).set(drivername="postgresql+psycopg")
    engine = create_engine(target)
    try:
        with engine.connect() as conn:
            # 1.0 重複匯入 demo-fictional-18 應為 unchanged
            r_dup10 = import_courses_in_tx(conn, validate_course_bundle(DEMO_BUNDLE))
            assert r_dup10[0]["status"] == "unchanged"
            r_plain9 = import_courses_in_tx(conn, validate_course_bundle(nine_v10))
            assert r_plain9[0]["status"] == "inserted"
            conn.commit()
    finally:
        engine.dispose()

    # 此時皆為 1.0，/api/v1/courses/maps 應回空陣列
    r_maps_empty = _req("GET", "/api/v1/courses/maps", headers=get_hdrs)
    assert r_maps_empty.status_code == 200
    assert "no-store" in r_maps_empty.headers.get("cache-control", "").lower()
    _validate_endpoint_response("course_maps_list", r_maps_empty.json())
    assert r_maps_empty.json()["courses"] == []

    # 建立 100 場合成球局（~7,000 筆事件）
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

    # 匯入 1.1 前：量測 100 場清單與單場成績卡
    t0 = time.perf_counter()
    list_before_resp = _req("GET", "/api/v1/rounds", headers=get_hdrs)
    elapsed_before = time.perf_counter() - t0
    assert list_before_resp.status_code == 200
    list_before = list_before_resp.json()
    newest_id = list_before["rounds"][0]["round_id"]
    sc_before = _req("GET", f"/api/v1/rounds/{newest_id}", headers=get_hdrs).json()

    # 匯入 1.1（324 個外框）：首次為 inserted、再匯入一次為 unchanged
    v11_bundle = _make_demo_v11_bundle(shapes_per_hole=18)
    engine = create_engine(target)
    try:
        with engine.connect() as conn:
            r_ins11 = import_courses_in_tx(conn, validate_course_bundle(v11_bundle))
            assert r_ins11[0]["status"] == "inserted"
            r_dup11 = import_courses_in_tx(conn, validate_course_bundle(v11_bundle))
            assert r_dup11[0]["status"] == "unchanged"
            assert r_dup11[0]["revision_id"] == r_ins11[0]["revision_id"]
            conn.commit()
    finally:
        engine.dispose()

    # 匯入 1.1 後：再次量測 100 場清單與單場成績卡，核對結果完全一致且不含 outlines
    t1 = time.perf_counter()
    list_after_resp = _req("GET", "/api/v1/rounds", headers=get_hdrs)
    elapsed_after = time.perf_counter() - t1
    assert list_after_resp.status_code == 200
    list_after = list_after_resp.json()
    sc_after = _req("GET", f"/api/v1/rounds/{newest_id}", headers=get_hdrs).json()

    assert list_before["rounds"] == list_after["rounds"]
    assert sc_before["holes"] == sc_after["holes"]
    assert sc_before["summary"] == sc_after["summary"]
    assert sc_before["pending_suggestions"] == sc_after["pending_suggestions"]
    assert "outlines" not in json.dumps(sc_after, ensure_ascii=False)

    # 驗證 /api/v1/courses/maps 只列出有外框的 demo-fictional-18，排除 demo-plain-9
    r_maps = _req("GET", "/api/v1/courses/maps", headers=get_hdrs)
    assert r_maps.status_code == 200
    assert "no-store" in r_maps.headers.get("cache-control", "").lower()
    maps_body = r_maps.json()
    _validate_endpoint_response("course_maps_list", maps_body)
    assert [c["course_id"] for c in maps_body["courses"]] == ["demo-fictional-18"]
    assert maps_body["courses"][0]["outline_hole_count"] == 18

    # 驗證 /api/v1/courses/{course_id}/map
    r_detail = _req("GET", "/api/v1/courses/demo-fictional-18/map", headers=get_hdrs)
    assert r_detail.status_code == 200
    assert "no-store" in r_detail.headers.get("cache-control", "").lower()
    detail_body = r_detail.json()
    _validate_endpoint_response("course_map_detail", detail_body)
    assert detail_body["has_outlines"] is True
    assert len(detail_body["outlines"]) == 324

    r_plain_detail = _req("GET", "/api/v1/courses/demo-plain-9/map", headers=get_hdrs)
    assert r_plain_detail.status_code == 200
    _validate_endpoint_response("course_map_detail", r_plain_detail.json())
    assert r_plain_detail.json()["has_outlines"] is False
    assert r_plain_detail.json()["outlines"] == []

    assert _req("GET", "/api/v1/courses/no-such-course/map", headers=get_hdrs).status_code == 404
    assert _req("GET", "/api/v1/courses/BAD..ID/map", headers=get_hdrs).status_code == 400

    print(
        f"\n[BENCHMARK-DB-HOLEMAP] 100 rounds ({len(rows_to_insert)} events): "
        f"GET /api/v1/rounds before_outlines={elapsed_before:.3f}s, "
        f"after_outlines={elapsed_after:.3f}s"
    )
