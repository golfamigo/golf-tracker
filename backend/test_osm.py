"""OpenStreetMap 球場解析（虛構的 Null Island 座標，不連線）。"""

import http.client
import json

import pytest

from import_courses import validate_course_bundle
from osm_courses import (
    ATTRIBUTION,
    OsmUnavailable,
    QueryGate,
    build_query,
    fetch_overpass,
    locate_course,
    nearby_courses,
    is_public_course,
    parse_overpass,
    shadowed_public_ids,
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


def test_gate_limits_rate_and_caches_a_cell_for_a_day(monkeypatch):
    now = [1_000.0]
    gate = QueryGate(clock=lambda: now[0])
    monkeypatch.setenv("OSM_DAILY_LIMIT", "2")
    assert gate.acquire() and not gate.acquire()
    now[0] += 5
    assert gate.acquire()
    now[0] += 5
    assert not gate.acquire()
    gate.remember(0.001, 0.001, [])
    assert gate.cached(0.002, 0.002) == []
    now[0] += 90_000
    assert gate.cached(0.002, 0.002) is None


class _Store:
    """假的球場資料表：只能追加。"""

    def __init__(self, *courses):
        self.courses = list(courses)
        self.saved = []

    def load(self):
        return [(c["course_id"], c["name"], [h["route"] for h in c["holes"]], c["attribution"]) for c in self.courses]

    def save(self, courses):
        self.saved.extend(c["course_id"] for c in courses)
        self.courses.extend(courses)


def _locate(store, lat, lon, elements, gate, calls):
    def fetch(query):
        calls.append(query)
        return {"elements": elements}

    return locate_course(lat, lon, load_routes=store.load, save_courses=store.save, gate=gate, fetch=fetch)


def test_a_stored_course_is_not_saved_again_from_next_door():
    # 甲場已匯入（自己的編號與來源）；查詢回來的是甲場（略有偏差）和東邊約 700 公尺的乙場
    [stored] = _parse(_nine(1000, 0.0))
    stored = {**stored, "course_id": "jia-9", "name": "甲場", "attribution": "虛構來源"}
    elements = _nine(3000, 0.00008) + _nine(2000, 0.0115)
    store, gate, calls = _Store(stored), QueryGate(min_interval_s=0), []

    result = _locate(store, 0.0015, 0.0115, elements, gate, calls)

    assert result["status"] == "ready"
    assert store.saved == ["osm-2000"], "只寫入還沒有的乙場"
    assert result["courses"][0]["course_id"] == "osm-2000"
    for hole in stored["holes"]:
        lat, lon = hole["route"][0]
        assert nearby_courses(store.load(), lat, lon)[0] == {
            "course_id": "jia-9",
            "name": "甲場",
            "attribution": "虛構來源",
        }
    # 在甲場上：直接用資料庫，不對外查
    assert _locate(store, 0.001, 0.0006, elements, QueryGate(min_interval_s=0), calls)["status"] == "ready"
    assert len(calls) == 1 and store.saved == ["osm-2000"]


def test_only_courses_near_the_position_are_saved_and_walking_in_finds_them():
    elements = _nine(2000, 0.0)
    store, gate, calls = _Store(), QueryGate(min_interval_s=0), []

    # 第 1 洞西邊約 900 公尺：太遠，不寫入
    assert _locate(store, 0.001, -0.0078, elements, gate, calls)["status"] == "not_found"
    assert store.saved == []
    # 走近（同一格查詢結果）：寫入，不用再查一次
    assert _locate(store, 0.001, -0.006, elements, gate, calls)["status"] == "ready"
    assert store.saved == ["osm-2000"] and len(calls) == 1


def test_broken_connection_is_reported_as_unavailable():
    def broken(request, timeout):
        raise http.client.IncompleteRead(b"partial")

    with pytest.raises(OsmUnavailable):
        fetch_overpass("q", opener=broken)
    store = _Store()
    result = locate_course(
        0.0,
        0.0,
        load_routes=store.load,
        save_courses=store.save,
        gate=QueryGate(min_interval_s=0),
        fetch=lambda query: fetch_overpass(query, opener=broken),
    )
    assert result == {"status": "unavailable", "courses": []}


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


def _outline(way_id, south, north, west, east, name):
    ring = [(south, west), (south, east), (north, east), (north, west), (south, west)]
    return _way(way_id, ring, leisure="golf_course", name=name)


def test_hole_just_outside_the_course_outline_stays_with_its_course():
    # 外框東緣比第 9 洞偏西約 30 公尺；另一洞只有發球台在框內
    elements = _nine(1000, 0.0)
    elements.append(_outline(6000, -0.001, 0.004, -0.001, 0.0045, "虛構球場"))

    [course] = _parse(elements)

    assert (course["name"], course["hole_count"]) == ("虛構球場", 9)

    partly = _nine(1000, 0.0)
    partly.append(_outline(6000, -0.001, 0.001, -0.001, 0.006, "虛構球場"))
    [course] = _parse(partly)
    assert (course["name"], course["hole_count"]) == ("虛構球場", 9)


def test_neighbour_course_holes_with_the_same_number_are_not_mixed_in():
    # 兩座球場緊鄰；乙場第 1 洞整洞落在兩框之間、比較靠近甲場
    west = _nine(1000, 0.0)
    east = _nine(2000, 0.0057)
    elements = west + east
    elements.append(_outline(6000, -0.001, 0.004, -0.001, 0.0053, "甲場"))
    elements.append(_outline(6001, -0.001, 0.004, 0.0062, 0.012, "乙場"))

    courses = {c["name"]: c for c in _parse(elements)}

    assert [courses[n]["hole_count"] for n in ("甲場", "乙場")] == [9, 9]
    assert courses["甲場"]["holes"][0]["source"] == "OSM way 1000"
    assert courses["乙場"]["holes"][0]["source"] == "OSM way 2000"


def test_only_openstreetmap_courses_are_public_and_private_ones_hide_their_copy():
    [osm] = _parse(_nine(2000, 0.0))
    routes = [h["route"] for h in osm["holes"]]
    assert is_public_course(osm["course_id"], osm["source"])
    assert not is_public_course("jia-9", osm["source"])
    assert not is_public_course(osm["course_id"], "虛構自建來源")
    # 擁有者：同一座球場有自建版本就用自建的；別處的 OSM 版照舊
    [far] = _parse(_nine(3000, 1.0))
    rows = [
        ("jia-9", "虛構自建來源", routes),
        (osm["course_id"], osm["source"], routes),
        (far["course_id"], far["source"], [h["route"] for h in far["holes"]]),
    ]
    assert shadowed_public_ids(rows) == {osm["course_id"]}
    # 只看得到公開球場的帳號：沒有自建版本可遮
    assert shadowed_public_ids(rows[1:]) == set()


def test_a_used_up_personal_quota_never_touches_the_shared_gate():
    store, gate, calls = _Store(), QueryGate(min_interval_s=0), []

    def fetch(query):
        calls.append(query)
        return {"elements": _nine(2000, 0.0)}

    result = locate_course(
        0.001, 0.0006, load_routes=store.load, save_courses=store.save, gate=gate, fetch=fetch,
        allow_query=lambda: False,
    )
    assert result == {"status": "unavailable", "courses": []} and calls == []
    assert gate._count == 0
