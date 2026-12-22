"""第 5 步關卡 A：自動分洞核心（hole_assigner.py）獨立單元測試。

僅使用版本庫內虛構球場（shared/demo_course.json）與合成資料，不含任何真實球場或真實軌跡。
涵蓋：
- 虛構 18 洞球場（含單／雙果嶺、狗腿洞）正常 1→18 與從第 10 洞出發（10→18→1→9）
- 9 洞球場（1..9 與 10..18）
- 拖曳後座標生效、已隱藏點不參與、無定位點不編造座標
- 會館多點誤刷正確判為洞外（0）
- 已知弱點補強：單點孤立飄移（同洞內、相鄰洞間、飄到別洞）與同洞連續 2 點飄移改標不確定（None）
- 多球場比對與未知球場（不硬分洞）
- 數值邊界防呆（空點列、零長度線段、跨換日線、極遠座標）
"""

from __future__ import annotations

import json
import math
from pathlib import Path

import pytest

from hole_assigner import (
    CourseGeometry,
    HoleGeometry,
    LocalTangentPlane,
    NO_HOLE,
    ShotPoint,
    UNCERTAIN_HOLE,
    assign_holes_xy,
    assign_round_holes,
    match_course,
    parse_course_geometry,
    project_polyline_xy,
)

REPO_ROOT = Path(__file__).resolve().parents[1]
DEMO_BUNDLE = json.loads((REPO_ROOT / "shared" / "demo_course.json").read_text(encoding="utf-8"))
DEMO_COURSE = parse_course_geometry(DEMO_BUNDLE["courses"][0])

# 虛構會館位置（離所有洞路線 > 200 m）
DEMO_CLUBHOUSE = (-0.0028, 0.0000)


def _hole_shots(course: CourseGeometry, hole_order: list[int], green_pick: int = 0) -> list[tuple[int, float, float]]:
    """沿虛構球場各洞路線產生標準擊球點（發球、球道中段、果嶺推桿兩次）。"""
    by_num = {h.hole_number: h for h in course.holes}
    shots: list[tuple[int, float, float]] = []
    for h_num in hole_order:
        hole = by_num[h_num]
        tee = hole.route[0]
        green = hole.greens[green_pick % len(hole.greens)] if hole.greens else hole.route[-1]
        shots.append((h_num, tee[0], tee[1]))
        if len(hole.route) >= 3:
            mid = hole.route[1]
            shots.append((h_num, mid[0], mid[1]))
        else:
            shots.append((h_num, (tee[0] + green[0]) / 2.0, (tee[1] + green[1]) / 2.0))
        shots.append((h_num, green[0], green[1]))
        shots.append((h_num, green[0] + 0.00002, green[1] - 0.00002))
    return shots


def test_parse_demo_course_and_validation():
    assert DEMO_COURSE.course_id == "demo-fictional-18"
    assert len(DEMO_COURSE.holes) == 18
    assert sum(h.par for h in DEMO_COURSE.holes) == 72
    green_counts = {len(h.greens) for h in DEMO_COURSE.holes}
    assert green_counts == {1, 2}

    # 非法洞數（如 7 洞）應拒絕
    bad = {**DEMO_BUNDLE["courses"][0], "holes": DEMO_BUNDLE["courses"][0]["holes"][:7]}
    with pytest.raises(ValueError, match="9 or 18"):
        parse_course_geometry(bad)

    # 非連續洞號（如 2..10）應拒絕
    bad_nums = {
        **DEMO_BUNDLE["courses"][0],
        "holes": [{**h, "hole": h["hole"] + 1} for h in DEMO_BUNDLE["courses"][0]["holes"][:9]],
    }
    with pytest.raises(ValueError, match="1..9, 10..18, or 1..18"):
        parse_course_geometry(bad_nums)


def test_full_18_hole_round_and_double_greens():
    # 交替使用左／右果嶺，驗證單雙果嶺皆可正確分洞
    for pick in (0, 1):
        truth_shots = _hole_shots(DEMO_COURSE, list(range(1, 19)), green_pick=pick)
        points = [
            ShotPoint(event_id=i + 1, lat=lat, lon=lon)
            for i, (_, lat, lon) in enumerate(truth_shots)
        ]
        matched = match_course(points, [DEMO_COURSE])
        assert matched.course is not None
        assert matched.course.course_id == DEMO_COURSE.course_id

        results = assign_round_holes(points, matched.course)
        assert len(results) == len(points)
        for res, (truth_h, _, _) in zip(results, truth_shots):
            assert res.hole == truth_h
            assert res.status == "assigned"
            assert res.confidence >= 0.8
            assert not res.drift_guarded


def test_start_from_hole_10_wraparound():
    order = [*range(10, 19), *range(1, 10)]
    truth_shots = _hole_shots(DEMO_COURSE, order)
    points = [
        ShotPoint(event_id=i + 1, lat=lat, lon=lon)
        for i, (_, lat, lon) in enumerate(truth_shots)
    ]
    results = assign_round_holes(points, DEMO_COURSE)
    for res, (truth_h, _, _) in zip(results, truth_shots):
        assert res.hole == truth_h
        assert res.status == "assigned"


@pytest.mark.parametrize("hole_slice", [range(1, 10), range(10, 19)])
def test_nine_hole_course_supported(hole_slice):
    hole_nums = list(hole_slice)
    nine_course = CourseGeometry(
        course_id=f"demo-9-{hole_nums[0]}",
        name="虛構 9 洞球場",
        holes=tuple(h for h in DEMO_COURSE.holes if h.hole_number in hole_nums),
        source="虛構資料",
        confidence="high",
    )
    truth_shots = _hole_shots(nine_course, hole_nums)
    points = [
        ShotPoint(event_id=i + 1, lat=lat, lon=lon)
        for i, (_, lat, lon) in enumerate(truth_shots)
    ]
    matched = match_course(points, [nine_course])
    assert matched.course is not None
    assert matched.course.course_id == nine_course.course_id

    results = assign_round_holes(points, matched.course)
    for res, (truth_h, _, _) in zip(results, truth_shots):
        assert res.hole == truth_h
        assert res.status == "assigned"


def test_hidden_points_excluded_and_dragged_position_used():
    truth_shots = _hole_shots(DEMO_COURSE, [1, 2, 3])
    points = [
        ShotPoint(event_id=i + 1, lat=lat, lon=lon)
        for i, (_, lat, lon) in enumerate(truth_shots)
    ]
    # 在第 1 洞與第 2 洞中間插入一個遠方隱藏點（不該影響分洞，且自身狀態為 hidden）
    points.insert(
        4,
        ShotPoint(event_id=999, lat=DEMO_CLUBHOUSE[0], lon=DEMO_CLUBHOUSE[1], is_hidden=True),
    )
    results = assign_round_holes(points, DEMO_COURSE)
    hidden_res = results[4]
    assert hidden_res.event_id == 999
    assert hidden_res.status == "hidden"
    assert hidden_res.hole is UNCERTAIN_HOLE

    # 其餘未隱藏點皆精準歸洞
    visible_res = [r for r in results if r.event_id != 999]
    for res, (truth_h, _, _) in zip(visible_res, truth_shots):
        assert res.hole == truth_h

    # 測試拖曳後座標生效：把原本在會館外頭的開球前點位拖曳至第 1 洞發球台
    tee1 = DEMO_COURSE.holes[0].route[0]
    before_drag = [
        ShotPoint(event_id=100, lat=DEMO_CLUBHOUSE[0], lon=DEMO_CLUBHOUSE[1]),
        ShotPoint(event_id=101, lat=DEMO_CLUBHOUSE[0] - 0.0001, lon=DEMO_CLUBHOUSE[1]),
        *[ShotPoint(event_id=i + 1, lat=lat, lon=lon) for i, (_, lat, lon) in enumerate(truth_shots)],
    ]
    res_before = assign_round_holes(before_drag, DEMO_COURSE)
    assert res_before[0].hole == NO_HOLE
    assert res_before[0].status == "off_course"

    after_drag = [ShotPoint(event_id=100, lat=tee1[0], lon=tee1[1]), *before_drag[2:]]
    res_after = assign_round_holes(after_drag, DEMO_COURSE)
    assert res_after[0].hole == 1
    assert res_after[0].status == "assigned"


def test_no_location_points_never_fabricate_and_infer_conservatively():
    truth_shots = _hole_shots(DEMO_COURSE, [1, 2])
    # 洞 1 有 4 桿（idx 0..3），洞 2 有 4 桿（idx 4..7）
    points = [
        ShotPoint(event_id=1, lat=None, lon=None),  # 開頭無定位 → 不確定
        ShotPoint(event_id=2, lat=truth_shots[0][1], lon=truth_shots[0][2]),  # 洞 1
        ShotPoint(event_id=3, lat=None, lon=None),  # 洞 1 中間無定位 → 推論洞 1
        ShotPoint(event_id=4, lat=truth_shots[2][1], lon=truth_shots[2][2]),  # 洞 1
        ShotPoint(event_id=5, lat=None, lon=None),  # 洞 1 與洞 2 之間無定位 → 不確定
        ShotPoint(event_id=6, lat=truth_shots[4][1], lon=truth_shots[4][2]),  # 洞 2
        ShotPoint(event_id=7, lat=truth_shots[6][1], lon=truth_shots[6][2]),  # 洞 2
        ShotPoint(event_id=8, lat=None, lon=None),  # 結尾無定位 → 不確定
    ]
    results = assign_round_holes(points, DEMO_COURSE)
    assert results[0].hole is UNCERTAIN_HOLE and results[0].status == "uncertain"
    assert results[2].hole == 1 and results[2].status == "assigned" and results[2].inferred_without_location
    assert results[4].hole is UNCERTAIN_HOLE and results[4].status == "uncertain"
    assert results[7].hole is UNCERTAIN_HOLE and results[7].status == "uncertain"


def test_drift_guard_marks_isolated_drifted_points_uncertain_while_preserving_stray_clusters():
    truth_shots = _hole_shots(DEMO_COURSE, [1, 2, 3, 4])
    # 前置 2 點會館誤刷（應保持 NO_HOLE = 0）
    # 第 2 洞中段 1 點向北飄走約 140m（0.00126°）→ 原版判 0，防護後須改標不確定（None）
    # 第 3 洞中段 1 點飄到第 13 洞路線上 → 原版若判 0 或 13，防護後須改標不確定（None）
    # 第 4 洞結束後 2 點會館誤刷（應保持 NO_HOLE = 0）
    points: list[ShotPoint] = [
        ShotPoint(event_id=1, lat=DEMO_CLUBHOUSE[0], lon=DEMO_CLUBHOUSE[1]),
        ShotPoint(event_id=2, lat=DEMO_CLUBHOUSE[0] - 0.0001, lon=DEMO_CLUBHOUSE[1] + 0.0001),
    ]
    eid = 10
    drift_same_hole_eid = None
    drift_other_hole_eid = None
    for idx, (h, lat, lon) in enumerate(truth_shots):
        if h == 2 and idx == 5:
            # 洞 2 第 2 桿向北飄 140 公尺
            points.append(ShotPoint(event_id=eid, lat=lat + 0.00126, lon=lon))
            drift_same_hole_eid = eid
        elif h == 3 and idx == 9:
            # 洞 3 第 2 桿飄到洞 13 上
            h13_mid = DEMO_COURSE.holes[12].route[1]
            points.append(ShotPoint(event_id=eid, lat=h13_mid[0], lon=h13_mid[1]))
            drift_other_hole_eid = eid
        else:
            points.append(ShotPoint(event_id=eid, lat=lat, lon=lon))
        eid += 1
    points.extend(
        [
            ShotPoint(event_id=900, lat=DEMO_CLUBHOUSE[0], lon=DEMO_CLUBHOUSE[1]),
            ShotPoint(event_id=901, lat=DEMO_CLUBHOUSE[0] + 0.0001, lon=DEMO_CLUBHOUSE[1] - 0.0001),
        ]
    )

    res_raw = {r.event_id: r for r in assign_round_holes(points, DEMO_COURSE, enable_drift_guard=False)}
    res_guarded = {r.event_id: r for r in assign_round_holes(points, DEMO_COURSE, enable_drift_guard=True)}

    # 原版會把孤立飄點誤判為 NO_HOLE (0)
    assert res_raw[drift_same_hole_eid].hole == NO_HOLE
    # 防護後必須改標不確定（None）
    assert res_guarded[drift_same_hole_eid].hole is UNCERTAIN_HOLE
    assert res_guarded[drift_same_hole_eid].status == "uncertain"
    assert res_guarded[drift_same_hole_eid].drift_guarded

    assert res_guarded[drift_other_hole_eid].hole is UNCERTAIN_HOLE
    assert res_guarded[drift_other_hole_eid].status == "uncertain"

    # 開局前與結束後之會館多點群聚仍維持 NO_HOLE (0)
    for stray_id in (1, 2, 900, 901):
        assert res_guarded[stray_id].hole == NO_HOLE
        assert res_guarded[stray_id].status == "off_course"
        assert not res_guarded[stray_id].drift_guarded


def test_drift_guard_two_consecutive_drifts_inside_same_hole():
    # 直接用平面座標驗證同洞內連續 2 點飄移 → 均改標不確定；
    # 以及洞 9→10 之間連續 2 點會館誤刷 → 保留為洞外 (0)。
    routes = {
        1: [(0.0, 0.0), (300.0, 0.0)],
        2: [(340.0, 0.0), (640.0, 0.0)],
    }
    pts = [
        {"xy": [0.0, 0.0]},
        {"xy": [100.0, 0.0]},
        {"xy": [100.0, 140.0]},  # 連續飄點 1（洞 1 內）
        {"xy": [160.0, 150.0]},  # 連續飄點 2（洞 1 內）
        {"xy": [260.0, 0.0]},
        {"xy": [300.0, 0.0]},
        {"xy": [320.0, -250.0]},  # 跨洞會館群聚 1（洞 1→2）
        {"xy": [325.0, -255.0]},  # 跨洞會館群聚 2（洞 1→2）
        {"xy": [340.0, 0.0]},
        {"xy": [640.0, 0.0]},
    ]
    raw = assign_holes_xy(pts, routes, enable_drift_guard=False)
    guarded = assign_holes_xy(pts, routes, enable_drift_guard=True)

    assert raw[2][0] == NO_HOLE and raw[3][0] == NO_HOLE
    assert guarded[2][0] is UNCERTAIN_HOLE and guarded[3][0] is UNCERTAIN_HOLE
    # 跨洞 2 點群聚保留為 NO_HOLE (0)
    assert guarded[6][0] == NO_HOLE and guarded[7][0] == NO_HOLE


def test_unknown_course_does_not_force_assignment():
    # 離虛構球場超過 50 公里的球局
    far_points = [
        ShotPoint(event_id=1, lat=1.5000, lon=1.5000),
        ShotPoint(event_id=2, lat=1.5015, lon=1.5002),
        ShotPoint(event_id=3, lat=1.5030, lon=1.5001),
        ShotPoint(event_id=4, lat=1.5031, lon=1.5001),
    ]
    matched = match_course(far_points, [DEMO_COURSE])
    assert matched.course is None
    assert matched.matched_points == 0
    assert matched.located_points == 4

    results = assign_round_holes(far_points, matched.course)
    assert all(r.hole is UNCERTAIN_HOLE and r.status == "uncertain" for r in results)


def test_multi_course_matching_selects_correct_course():
    # 建立第二座平移 0.5 度的虛構球場
    shifted_holes = tuple(
        HoleGeometry(
            hole_number=h.hole_number,
            par=h.par,
            route=tuple((lat + 0.5, lon + 0.5) for lat, lon in h.route),
            greens=tuple((lat + 0.5, lon + 0.5) for lat, lon in h.greens),
            confidence="high",
        )
        for h in DEMO_COURSE.holes[:9]
    )
    second_course = CourseGeometry(
        course_id="demo-fictional-north-9",
        name="虛構北區 9 洞球場",
        holes=shifted_holes,
        source="虛構資料",
        confidence="high",
    )
    shots = _hole_shots(second_course, [1, 2, 3])
    points = [ShotPoint(event_id=i + 1, lat=lat, lon=lon) for i, (_, lat, lon) in enumerate(shots)]
    matched = match_course(points, [DEMO_COURSE, second_course])
    assert matched.course is not None
    assert matched.course.course_id == "demo-fictional-north-9"


def test_numerical_safety_and_edge_cases():
    # 空點列
    assert assign_round_holes([], DEMO_COURSE) == []
    assert match_course([], [DEMO_COURSE]).course is None

    # 零長度折線段不得除以 0
    d, a = project_polyline_xy([(10.0, 0.0)], [(0.0, 0.0), (0.0, 0.0), (20.0, 0.0)])
    assert math.isclose(d[0], 0.0, abs_tol=1e-9)
    assert math.isclose(a[0], 10.0, abs_tol=1e-9)

    # 跨換日線（±179.99°）局部切平面投影不爆距
    plane = LocalTangentPlane.from_origin(0.0, 179.995)
    x_pos, y_pos = plane.to_xy(0.0, -179.995)
    assert 1000.0 < x_pos < 1200.0  # 0.01° ≈ 1113 m
    assert abs(y_pos) < 1e-6

    # 極遠座標（距離 10,000 km）不出現 NaN 或 ZeroDivisionError
    extreme = assign_holes_xy([{"xy": [1e7, 1e7]}], {1: [(0.0, 0.0), (300.0, 0.0)]})
    assert len(extreme) == 1
    assert math.isfinite(extreme[0][1])
