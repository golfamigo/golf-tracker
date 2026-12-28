"""球桿距離、偏左偏右與賽後分析（虛構的 Null Island 座標）。"""

from round_analysis import analyze_round, point_in_polygon, side_offset_yards, summarize_clubs

YD_PER_DEG = 111_194.93 / 0.9144


def deg(yards: float) -> float:
    return yards / YD_PER_DEG


def _event(event_id, north_yd, east_yd=0, *, code="1W", category="wood", kind="club"):
    return {
        "id": event_id,
        "tag_uid": "04AA0001",
        "tag_kind": kind,
        "tag_name": None if kind != "club" else code,
        "club_code": code if kind == "club" else None,
        "club_category": category if kind == "club" else None,
        "current_lat": deg(north_yd),
        "current_lon": deg(east_yd),
        "accuracy_m": 5,
    }


def _scorecard(events, *, par=4, putts=1, penalties=0, strokes=None):
    total = len(events) if strokes is None else strokes
    return {
        "round_id": "r-1",
        "events": events,
        "pending_suggestions": [],
        "holes": [
            {
                "hole_number": 1,
                "par": par,
                "route": [[0.0, 0.0], [deg(400), 0.0]],
                "greens": [{"label": "A", "lat": deg(400), "lon": 0.0}],
                "strokes": total,
                "to_par": total - par,
                "putts": putts,
                "penalty_strokes": penalties,
                "has_manual_adjustment": False,
                "event_ids": [e["id"] for e in events],
            }
        ],
    }


def _box(south, north, west, east):
    return [
        [deg(south), deg(west)],
        [deg(south), deg(east)],
        [deg(north), deg(east)],
        [deg(north), deg(west)],
    ]


def _round():
    return [
        _event(1, 0),
        _event(2, 230, 30, code="7I", category="iron"),
        _event(3, 398, 2, code="PT", category="putter"),
    ]


def test_club_distance_and_side():
    clubs = {c["club_name"]: c for c in summarize_clubs([_scorecard(_round())])["clubs"]}

    assert set(clubs) == {"1W", "7I"}, "推桿不統計"
    assert clubs["1W"]["median_yards"] == 232
    assert clubs["1W"]["right_count"] == 1
    assert clubs["1W"]["left_count"] == 0
    assert clubs["7I"]["median_yards"] == 170


def test_penalty_and_inaccurate_points_are_not_shots():
    events = [
        _event(1, 0),
        _event(2, 200, kind="penalty"),
        _event(3, 200, code="7I", category="iron"),
        dict(_event(4, 390, code="SW", category="wedge"), accuracy_m=80),
    ]

    assert summarize_clubs([_scorecard(events)]) == {"clubs": [], "rounds_used": 0}


def test_distance_accuracy_limit_is_15_metres():
    def clubs(accuracy):
        events = [_event(1, 0), dict(_event(2, 200, code="7I", category="iron"), accuracy_m=accuracy)]
        return summarize_clubs([_scorecard(events)])["clubs"]

    assert [c["club_name"] for c in clubs(15)] == ["1W"]
    assert clubs(15.1) == []


def test_round_analysis_fairway_green_and_putts():
    outlines = [
        {"hole": 1, "kind": "fairway", "certain": True, "points": _box(150, 300, -20, 20)},
        {"hole": 1, "kind": "green", "certain": True, "points": _box(385, 415, -15, 15)},
    ]

    data = analyze_round(_scorecard(_round()), outlines)

    assert data["fairway"] == {"hit": 0, "total": 1, "miss_left": 0, "miss_right": 1}
    assert data["gir"] == {"hit": 1, "total": 1}
    assert data["putts"] == 1
    assert data["worst_holes"] == []
    assert [s["club_name"] for s in data["shots"]] == ["1W", "7I"]


def test_round_analysis_without_outlines_skips_fairway():
    data = analyze_round(_scorecard(_round(), strokes=6), [])

    assert data["fairway"]["total"] == 0
    assert data["worst_holes"] == [{"hole_number": 1, "to_par": 2}]


def test_point_in_polygon():
    square = _box(0, 10, 0, 10)

    assert point_in_polygon(deg(5), deg(5), square)
    assert not point_in_polygon(deg(5), deg(15), square)


def _double_green_hole():
    return {
        "hole_number": 1,
        "route": [[0.0, 0.0], [deg(400), 0.0]],
        "greens": [
            {"label": "left", "lat": deg(400), "lon": deg(-20)},
            {"label": "right", "lat": deg(400), "lon": deg(20)},
        ],
    }


def test_straight_to_either_green_is_not_off_line():
    hole = _double_green_hole()
    start = (deg(270), 0.0)
    for side in (-20, 20):
        assert side_offset_yards(hole, start, (deg(400), deg(side))) == 0


def test_real_misses_on_double_green_are_still_counted():
    hole = _double_green_hole()
    start = (deg(270), 0.0)
    assert side_offset_yards(hole, start, (deg(400), deg(45))) > 15
    assert side_offset_yards(hole, start, (deg(400), deg(-45))) < -15
    # 開球遠遠打偏
    assert side_offset_yards(hole, (0.0, 0.0), (deg(230), deg(60))) > 30
    assert side_offset_yards(hole, (0.0, 0.0), (deg(230), deg(-60))) < -30
    # 開球打在兩個果嶺的方向之間
    assert side_offset_yards(hole, (0.0, 0.0), (deg(230), deg(3))) == 0
