"""新手摘要：最掉桿的三件事與趨勢（虛構的 Null Island 座標）。"""

from coach import coach_report

YD_PER_DEG = 111_194.93 / 0.9144


def deg(yards: float) -> float:
    return yards / YD_PER_DEG


def _event(event_id, north_yd, code="1W", category="wood", kind="club", uid="04AA0001"):
    return {
        "id": event_id,
        "tag_uid": uid,
        "tag_kind": kind,
        "tag_name": code if kind == "club" else "罰桿",
        "club_code": code if kind == "club" else None,
        "club_category": category if kind == "club" else None,
        "current_lat": deg(north_yd),
        "current_lon": 0.0,
        "accuracy_m": 4,
    }


def _card(round_id, holes):
    events, hole_rows = [], []
    for number, hole_events in enumerate(holes, start=1):
        events += hole_events
        putts = sum(1 for e in hole_events if e["club_category"] == "putter")
        hole_rows.append(
            {
                "hole_number": number,
                "par": 4,
                "route": [[0.0, 0.0], [deg(400), 0.0]],
                "greens": [{"label": "single", "lat": deg(400), "lon": 0.0}],
                "strokes": len(hole_events),
                "putts": putts,
                "event_ids": [e["id"] for e in hole_events],
            }
        )
    total = sum(h["strokes"] for h in hole_rows)
    return {
        "round_id": round_id,
        "started_at": "2026-01-01T00:00:00Z",
        "events": events,
        "holes": hole_rows,
        "pending_suggestions": [],
        "summary": {
            "total": {
                "holes_played": len(hole_rows),
                "strokes": total,
                "putts": sum(h["putts"] for h in hole_rows),
                "penalties": 0,
                "to_par": total - 4 * len(hole_rows),
            }
        },
    }


def test_leaks_are_ranked_and_scaled_to_18_holes():
    hole = [
        _event(1, 0),
        _event(2, 0, kind="penalty"),
        _event(3, 200, "7I", "iron"),
        _event(4, 370, "SW", "wedge"),
        _event(5, 385, "SW", "wedge"),
        _event(6, 392, "SW", "wedge"),
        _event(7, 398, "PT", "putter"),
        _event(8, 399, "PT", "putter"),
        _event(9, 400, "PT", "putter"),
    ]

    # 同一洞打六次湊成一場（洞數要夠才會下結論）
    holes = [[{**e, "id": e["id"] + 10 * n} for e in hole] for n in range(6)]
    report = coach_report([_card("r-1", holes)])

    assert (report["rounds_used"], report["holes_used"]) == (1, 6)
    assert [leak["code"] for leak in report["leaks"]] == ["short_game", "tee_penalty", "three_putt"]
    assert report["leaks"][0] == {"code": "short_game", "strokes_per_18": 36.0, "count": 6}
    assert report["trend"][0]["strokes"] == 54


def test_no_rounds_gives_an_empty_report():
    assert coach_report([]) == {
        "rounds_used": 0,
        "holes_used": 0,
        "rounds_played": 0,
        "min_holes": 6,
        "leaks": [],
        "trend": [],
    }


def _putts_hole(first_id, putts=3):
    return [_event(first_id, 0)] + [_event(first_id + i, 399, "PT", "putter") for i in range(1, putts + 1)]


def test_short_rounds_give_no_leaks_and_no_trend():
    one_hole = _card("r-1", [_putts_hole(1)])
    two_holes = _card("r-2", [_putts_hole(10), _putts_hole(20)])

    report = coach_report([one_hole, two_holes])

    assert (report["rounds_played"], report["rounds_used"], report["holes_used"]) == (2, 0, 0)
    assert report["leaks"] == [] and report["trend"] == []


def test_short_rounds_are_left_out_when_mixed_with_full_ones():
    full = _card("full", [_putts_hole(100 + 10 * n, putts=2) for n in range(9)])
    short = _card("short", [_putts_hole(1, putts=5)])

    report = coach_report([full, short])

    assert [r["round_id"] for r in report["trend"]] == ["full"]
    assert (report["rounds_used"], report["holes_used"], report["rounds_played"]) == (1, 9, 2)
    assert "three_putt" not in [leak["code"] for leak in report["leaks"]]
