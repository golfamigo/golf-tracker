"""OpenStreetMap 球場解析（虛構的 Null Island 座標，不連線）。"""

import json

import pytest

from import_courses import validate_course_bundle
from osm_courses import (
    ATTRIBUTION,
    OsmUnavailable,
    QueryGate,
    build_query,
    fetch_overpass,
    nearby_courses,
    parse_overpass,
)


def _way(way_id, points, **tags):
    return {
        "type": "way",
        "id": way_id,
        "tags": tags,
        "geometry": [{"lat": lat, "lon": lon} for lat, lon in points],
    }


def _square(way_id, lat, lon, size=0.0001, **tags):
    ring = [
        (lat - size, lon - size),
        (lat - size, lon + size),
        (lat + size, lon + size),
        (lat + size, lon - size),
        (lat - size, lon - size),
    ]
    return _way(way_id, ring, **tags)


def _nine(first_id, lon, *, refs=range(1, 10), par="4", reverse=()):
    """九個南北向球洞並排，果嶺在每洞北端；相鄰洞的起終點靠近同一組。"""
    elements = []
    for index, ref in enumerate(refs):
        x = lon + index * 0.0006
        route = [(0.0, x), (0.003, x)]
        if ref in reverse:
            route.reverse()
        tags = {"golf": "hole", "ref": str(ref)}
        if par:
            tags["par"] = par
        elements.append(_way(first_id + index, route, **tags))
        elements.append(_square(first_id + 100 + index, 0.003, x, golf="green"))
    return elements


def _parse(elements):
    courses = parse_overpass({"elements": elements}, fetched_on="2026-01-01")
    if courses:
        validate_course_bundle({"schema_version": "1.1", "courses": courses})
    return courses


def test_nine_holes_become_a_valid_course_with_outlines():
    elements = _nine(1000, 0.0, reverse={3})
    elements.append(_square(5000, 0.0015, 0.0, golf="fairway"))
    elements.append(_square(5001, 0.0015, 0.05, golf="bunker"))  # 離任何球洞太遠
    elements.append(_square(6000, 0.0015, 0.002, size=0.004, leisure="golf_course", name="虛構球場"))

    [course] = _parse(elements)

    assert (course["course_id"], course["name"], course["hole_count"]) == ("osm-1000", "虛構球場", 9)
    assert course["attribution"] == ATTRIBUTION and course["confidence"] == "medium"
    third = course["holes"][2]
    assert third["route"][0][0] == 0.0, "畫反的路線轉回發球台到果嶺"
    assert third["greens"][0]["lat"] == pytest.approx(0.003)
    assert [(o["hole"], o["kind"]) for o in course["outlines"]].count((1, "fairway")) == 1
    assert not any(o["kind"] == "bunker" for o in course["outlines"])


def test_duplicate_refs_split_into_two_nines_and_missing_par_is_estimated():
    elements = _nine(1000, 0.0) + _nine(2000, 0.02, par=None)

    courses = _parse(elements)

    assert [c["hole_count"] for c in courses] == [9, 9]
    assert len({c["name"] for c in courses}) == 2
    by_id = {c["course_id"]: c for c in courses}
    assert by_id["osm-2000"]["confidence"] == "low"
    assert by_id["osm-2000"]["holes"][0]["par"] == 4


def test_incomplete_course_is_skipped():
    assert _parse(_nine(1000, 0.0, refs=range(1, 7))) == []
    assert _parse([]) == []


def test_eighteen_holes():
    [course] = _parse(_nine(1000, 0.0) + _nine(1200, 0.006, refs=range(10, 19)))

    assert course["hole_count"] == 18
    assert [h["hole"] for h in course["holes"]] == list(range(1, 19))


def test_nearby_courses_orders_by_distance():
    courses = [
        ("far", "遠", [[(1.0, 1.0), (1.003, 1.0)]]),
        ("b", "次近", [[(0.0, 0.003), (0.003, 0.003)]]),
        ("a", "最近", [[(0.0, 0.0), (0.003, 0.0)]]),
    ]
    assert [c["course_id"] for c in nearby_courses(courses, 0.001, 0.0005)] == ["a", "b"]


def test_query_only_carries_rounded_position():
    query = build_query(0.123456, 0.987654)
    assert "0.12,0.99" in query and "0.1234" not in query


def test_gate_limits_rate_and_remembers_missing(monkeypatch):
    now = [1_000.0]
    gate = QueryGate(clock=lambda: now[0])
    monkeypatch.setenv("OSM_DAILY_LIMIT", "2")
    assert gate.acquire() and not gate.acquire()
    now[0] += 5
    assert gate.acquire()
    now[0] += 5
    assert not gate.acquire()
    gate.remember_missing(0.001, 0.001)
    assert gate.known_missing(0.002, 0.002)
    now[0] += 90_000
    assert not gate.known_missing(0.002, 0.002)


class _Response:
    def __init__(self, body):
        self.body = body

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

    def read(self, limit):
        return self.body[:limit]


def test_overpass_error_remark_is_not_treated_as_empty():
    body = json.dumps({"elements": [], "remark": "runtime error: timed out"}).encode()
    with pytest.raises(OsmUnavailable):
        fetch_overpass("q", opener=lambda request, timeout: _Response(body))
