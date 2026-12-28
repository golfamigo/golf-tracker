"""新手摘要：最近幾場最掉桿的地方與進步趨勢（純計算）。"""

from __future__ import annotations

from statistics import median
from typing import Any, Mapping, Sequence

from map_store import meters_to_display_yards, spherical_distance_meters
from round_analysis import club_shots, hole_events, located
from tags_store import penalty_info

RECENT_ROUNDS = 5
MIN_HOLES = 6
TREND_ROUNDS = 10
SHORT_GAME_YARDS = 50
MISHIT_RATIO = 0.4
MISHIT_MIN_MEDIAN = 80
FULL_SWING = frozenset({"wood", "hybrid", "iron"})
LEAK_CODES = ("tee_penalty", "other_penalty", "three_putt", "short_game", "mishit")


def _is_putt(event: Mapping[str, Any]) -> bool:
    return event["tag_kind"] == "club" and event["club_category"] == "putter"


def _yards_to_green(event: Mapping[str, Any], greens: Sequence[Mapping[str, Any]]) -> int | None:
    """到最近那個果嶺中心的碼數（雙果嶺不取中間點）。"""
    if not greens or not located(event):
        return None
    return meters_to_display_yards(
        min(
            spherical_distance_meters(event["current_lat"], event["current_lon"], g["lat"], g["lon"])
            for g in greens
        )
    )


def _club_medians(shot_lists: Sequence[Sequence[Mapping[str, Any]]]) -> dict[str, float]:
    grouped: dict[str, list[int]] = {}
    for shots in shot_lists:
        for shot in shots:
            grouped.setdefault(shot["club_name"], []).append(shot["yards"])
    return {name: median(values) for name, values in grouped.items() if len(values) >= 3}


def _round_leaks(
    scorecard: Mapping[str, Any], shots: Sequence[Mapping[str, Any]], medians: Mapping[str, float]
) -> dict[str, list[int]]:
    """回傳 code -> [掉的桿數, 發生次數]。"""
    leaks = {code: [0, 0] for code in LEAK_CODES}
    shot_yards = {s["event_id"]: s for s in shots}

    def add(code: str, strokes: int) -> None:
        leaks[code][0] += strokes
        leaks[code][1] += 1

    for hole, events in hole_events(scorecard):
        if hole["strokes"] is None:
            continue
        greens = hole.get("greens") or []
        for index, event in enumerate(events):
            if event["tag_kind"] == "penalty":
                code = "tee_penalty" if index == 1 else "other_penalty"
                add(code, penalty_info(event["tag_uid"])[1])
        if (hole["putts"] or 0) >= 3:
            add("three_putt", hole["putts"] - 2)

        around = 0
        for event in events:
            if event["tag_kind"] != "club" or _is_putt(event):
                continue
            distance = _yards_to_green(event, greens)
            if distance is not None and distance <= SHORT_GAME_YARDS:
                around += 1
                continue
            shot = shot_yards.get(event["id"])
            if (
                shot is not None
                and event["club_category"] in FULL_SWING
                and medians.get(shot["club_name"], 0) >= MISHIT_MIN_MEDIAN
                and shot["yards"] < medians[shot["club_name"]] * MISHIT_RATIO
            ):
                add("mishit", 1)
        if around > 1:
            add("short_game", around - 1)
    return leaks


def coach_report(scorecards: Sequence[Mapping[str, Any]]) -> dict[str, Any]:
    """scorecards 須依時間舊到新。掉桿數換算成每 18 洞。

    不足 MIN_HOLES 洞的場次不列入掉桿摘要與趨勢（放大成 18 洞會失真），
    只計入 rounds_played 讓畫面說明「紀錄還不夠」。
    """
    played = [s for s in scorecards if s["summary"]["total"]["holes_played"] > 0]
    enough = [s for s in played if s["summary"]["total"]["holes_played"] >= MIN_HOLES]
    trend = []
    for card in enough[-TREND_ROUNDS:]:
        total = card["summary"]["total"]
        trend.append(
            {
                "round_id": card["round_id"],
                "started_at": card["started_at"],
                "holes_played": total["holes_played"],
                "strokes": total["strokes"],
                "putts": total["putts"],
                "penalty_strokes": total["penalties"],
                "to_par": total["to_par"],
            }
        )

    recent = enough[-RECENT_ROUNDS:]
    medians = _club_medians([club_shots(s) for s in played])
    totals = {code: [0, 0] for code in LEAK_CODES}
    holes = 0
    for card in recent:
        holes += card["summary"]["total"]["holes_played"]
        for code, (strokes, count) in _round_leaks(card, club_shots(card), medians).items():
            totals[code][0] += strokes
            totals[code][1] += count

    leaks = [
        {"code": code, "strokes_per_18": round(strokes * 18 / holes, 1), "count": count}
        for code, (strokes, count) in totals.items()
        if strokes > 0 and holes
    ]
    leaks.sort(key=lambda item: (-item["strokes_per_18"], LEAK_CODES.index(item["code"])))
    return {
        "rounds_used": len(recent),
        "holes_used": holes,
        "rounds_played": len(played),
        "min_holes": MIN_HOLES,
        "leaks": leaks[:3],
        "trend": trend,
    }
