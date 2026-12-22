import asyncio
import json
import os
from pathlib import Path
from unittest.mock import MagicMock

import httpx
import pytest
from jsonschema import Draft202012Validator as Validator
from referencing import Registry, Resource

from sqlalchemy.dialects import postgresql
from sqlalchemy.exc import SQLAlchemyError

from main import app, spatial_probe, spatial_query


def test_spatial_sql():
    compiled = spatial_query().compile(
        dialect=postgresql.dialect(), compile_kwargs={"literal_binds": True}
    )
    fixture = Path(__file__).resolve().parents[1] / "scripts/spatial/probe.sql"
    assert str(compiled).strip() == fixture.read_text().strip()


def get_health():
    async def request():
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            return await client.get("/health")

    response = asyncio.run(request())
    schema = Path(__file__).resolve().parents[1] / "shared/health_schema.json"
    Validator(json.loads(schema.read_text())).validate(response.json())
    return response


def test_unconfigured(monkeypatch):
    monkeypatch.delenv("DATABASE_URL", raising=False)
    response = get_health()
    assert response.status_code == 503
    assert response.json()["postgresql"] == "unconfigured"


@pytest.mark.parametrize("stage", ["unavailable", "connected", "ok"])
def test_health(monkeypatch, stage):
    monkeypatch.setenv("DATABASE_URL", "postgresql://invalid.example/golf")
    connect = MagicMock()
    monkeypatch.setattr("main.read_only", connect)
    failure = SQLAlchemyError("private")
    if stage == "unavailable":
        connect.side_effect = failure
    else:
        conn = connect.return_value.__enter__.return_value
        version = MagicMock()
        version.scalar_one.return_value = "3.5"
        conn.execute.side_effect = [MagicMock(), version if stage == "ok" else failure]
    response = get_health()
    assert "private" not in response.text
    assert response.status_code == (200 if stage == "ok" else 503)
    assert response.json()["postgresql"] == ("unavailable" if stage == "unavailable" else "connected")
    assert response.json()["postgis_version"] == ("3.5" if stage == "ok" else None)


def _load_shared_json(name: str) -> dict:
    shared = Path(__file__).resolve().parents[1] / "shared"
    return json.loads((shared / name).read_text(encoding="utf-8"))


def _event_and_request_validators():
    event = _load_shared_json("event_schema.json")
    api = _load_shared_json("api_contract.json")
    for schema in (event, api["request"], api["response_200"]):
        Validator.check_schema(schema)
    registry = Registry().with_resource("event_schema.json", Resource.from_contents(event))
    event_validator = Validator(event, format_checker=Validator.FORMAT_CHECKER)
    request_validator = Validator(
        api["request"], registry=registry, format_checker=Validator.FORMAT_CHECKER
    )
    ack_validator = Validator(api["response_200"], format_checker=Validator.FORMAT_CHECKER)
    return api, event_validator, request_validator, ack_validator


def test_contract():
    api, event_validator, request, ack = _event_and_request_validators()
    assert api["version"] == "1.2"
    assert api["batch_limits"]["max_items"] == 100
    assert api["device_identity"]["phone_web"]["boot_id"] == 0
    assert any("Authorization" in item for item in api["auth_any_of"])
    assert any("X-API-Key" in item for item in api["auth_any_of"])
    assert any("Cookie" in item for item in api["auth_any_of"])
    for code in ("400", "401", "409", "503"):
        assert code in api["errors"]

    # 1. 硬體未定位（未鎖定衛星時間與座標，但有整數 uptime_ms、sats、battery_mv）→ 通過
    hw_unfixed = dict(
        boot_id=1, seq=0, uptime_ms=3000, utc_time=None, tag_uid="AABBCCDD",
        lat=None, lon=None, hdop=None, sats=0, battery_mv=3800,
    )
    event_validator.validate(hw_unfixed)
    request.validate(dict(device_id="demo", events=[hw_unfixed]))

    # 2. 硬體有定位（無 accuracy_m）→ 通過
    hw_fixed = dict(
        boot_id=1, seq=1, uptime_ms=5000, utc_time="2026-12-20T01:00:00Z", tag_uid="AABBCCDD",
        lat=25.0, lon=121.0, hdop=1.2, sats=8, battery_mv=3820,
    )
    event_validator.validate(hw_fixed)
    request.validate(dict(device_id="demo", events=[hw_unfixed, hw_fixed]))

    # 3. 手機有定位（uptime_ms/hdop/sats/battery_mv 為 null，帶 accuracy_m）→ 通過
    phone_device_id = "phone-11111111-2222-4333-8444-555555555555"
    phone_fixed = dict(
        boot_id=0, seq=1, uptime_ms=None, utc_time="2026-12-20T01:00:00.123Z",
        tag_uid="04AABBCCDDEE01", lat=25.0, lon=121.0, accuracy_m=8.4,
        hdop=None, sats=None, battery_mv=None,
    )
    event_validator.validate(phone_fixed)
    request.validate(dict(device_id=phone_device_id, events=[phone_fixed]))

    # 4. 手機無定位（accuracy_m 為 null 或省略皆可）→ 通過
    phone_no_loc_null = dict(
        boot_id=0, seq=2, uptime_ms=None, utc_time="2026-12-20T01:00:05Z",
        tag_uid="04AABBCCDDEE01", lat=None, lon=None, accuracy_m=None,
        hdop=None, sats=None, battery_mv=None,
    )
    phone_no_loc_omitted = dict(
        boot_id=0, seq=3, uptime_ms=None, utc_time="2026-12-20T01:00:10Z",
        tag_uid="04AABBCCDDEE01", lat=None, lon=None,
        hdop=None, sats=None, battery_mv=None,
    )
    event_validator.validate(phone_no_loc_null)
    event_validator.validate(phone_no_loc_omitted)
    request.validate(dict(device_id=phone_device_id, events=[phone_no_loc_null, phone_no_loc_omitted]))

    # 5. 拒絕案例：完全沒有時間（uptime_ms 與 utc_time 皆為 null）
    no_time = {**phone_no_loc_null, "utc_time": None}
    assert not event_validator.is_valid(no_time)
    assert not request.is_valid(dict(device_id=phone_device_id, events=[no_time]))

    # 6. 拒絕案例：無座標卻有誤差（包含正數與 0）
    no_coord_with_acc = {**phone_no_loc_null, "accuracy_m": 12.5}
    no_coord_with_zero_acc = {**phone_no_loc_null, "accuracy_m": 0}
    assert not event_validator.is_valid(no_coord_with_acc)
    assert not event_validator.is_valid(no_coord_with_zero_acc)

    # 7. 拒絕案例：只有半個座標（只有 lat 或只有 lon）
    only_lat = {**phone_fixed, "lon": None}
    only_lon = {**phone_fixed, "lat": None}
    assert not event_validator.is_valid(only_lat)
    assert not event_validator.is_valid(only_lon)

    # 8. 拒絕案例：多餘欄位（例如手機本機用的 location_status 或其他未定義欄位）
    with_location_status = {**phone_fixed, "location_status": "ok"}
    with_extra_field = {**hw_fixed, "extra": 1}
    assert not event_validator.is_valid(with_location_status)
    assert not event_validator.is_valid(with_extra_field)

    # 9. 依 device_id 強制檢查（依審核裁定採納韌體意見）：
    #    硬體 sats、battery_mv 各自（或同時）為 null 可通過，但欄位缺少被拒；硬體 uptime_ms 為 null 被拒
    hw_with_time = {**hw_fixed}
    for nullable_hw_field in ("sats", "battery_mv"):
        hw_with_null = {**hw_with_time, nullable_hw_field: None}
        event_validator.validate(hw_with_null)
        request.validate(dict(device_id="hw-aabbccddeeff-12345678", events=[hw_with_null]))
        hw_missing_field = dict(hw_with_time)
        hw_missing_field.pop(nullable_hw_field)
        assert not event_validator.is_valid(hw_missing_field), (
            f"硬體缺少 {nullable_hw_field} 欄位應被拒絕"
        )
        assert not request.is_valid(dict(device_id="demo", events=[hw_missing_field]))

    hw_both_null = {**hw_with_time, "sats": None, "battery_mv": None}
    request.validate(dict(device_id="hw-aabbccddeeff-12345678", events=[hw_both_null]))

    hw_null_uptime = {**hw_with_time, "uptime_ms": None}
    assert not request.is_valid(dict(device_id="demo", events=[hw_null_uptime]))
    assert not request.is_valid(dict(device_id="hw-aabbccddeeff-12345678", events=[hw_null_uptime]))
    hw_missing_uptime = dict(hw_with_time)
    hw_missing_uptime.pop("uptime_ms")
    assert not request.is_valid(dict(device_id="demo", events=[hw_missing_uptime]))

    # 10. 依 device_id 強制檢查：手機 boot_id 非 0 被拒
    phone_nonzero_boot = {**phone_fixed, "boot_id": 1}
    assert not request.is_valid(dict(device_id=phone_device_id, events=[phone_nonzero_boot]))

    # 11. 依 device_id 強制檢查：格式不正確的 phone- 識別碼歸類為硬體，搭配 uptime_ms=null 被拒
    for malformed_phone_id in (
        "phone-",
        "phone-12345",
        "phone-not-a-uuid",
        "phone-11111111-2222-4333-8444-55555555555g",
    ):
        assert not request.is_valid(dict(device_id=malformed_phone_id, events=[phone_fixed])), (
            f"無效手機識別碼 {malformed_phone_id} 搭配 uptime_ms=null 應被拒絕"
        )

    # 12. 確認硬體裝置識別與綁定規則欄位存在
    hw_identity = api["device_identity"]["hardware"]
    assert "hw-<mac12>-<gen8>" in hw_identity["device_id_composition"]
    assert "0" in hw_identity["seq"]
    assert "event_device_binding" in api["device_identity"]

    # 13. 整數上限 9007199254740991（MAX_SAFE_INTEGER）：上限值可通過，超過上限被拒
    max_safe_int = 9007199254740991
    assert api["batch_limits"]["integer_maximum"] == max_safe_int
    for field in ("boot_id", "seq", "uptime_ms", "sats", "battery_mv"):
        at_max = {**hw_fixed, field: max_safe_int}
        above_max = {**hw_fixed, field: max_safe_int + 1}
        event_validator.validate(at_max)
        request.validate(dict(device_id="demo", events=[at_max]))
        assert not event_validator.is_valid(above_max), f"{field} 超過上限應被拒絕"
        assert not request.is_valid(dict(device_id="demo", events=[above_max]))

    # 14. 確認規則欄位存在（送出順序、內容不可變、同批重複鍵、數值相等比對）
    assert "seq" in api["batch_ordering"]
    assert "derived" in api["immutability"]
    assert "same_batch_duplicate_key" in api["equivalence_rules"]
    assert "numeric_fields" in api["equivalence_rules"]

    # 15. 其他邊界拒絕：負誤差、缺必填欄位、超界座標、非 Z 時區、單批超過 100 筆、重複 ACK
    assert not event_validator.is_valid({**phone_fixed, "accuracy_m": -0.1})
    assert not event_validator.is_valid({**phone_fixed, "lat": 91})
    assert not event_validator.is_valid({**phone_fixed, "utc_time": "2026-12-20T09:00:00+08:00"})
    missing_sats = dict(phone_fixed)
    missing_sats.pop("sats")
    assert not event_validator.is_valid(missing_sats)

    batch_100 = [dict(phone_no_loc_omitted, seq=i) for i in range(100)]
    batch_101 = [dict(phone_no_loc_omitted, seq=i) for i in range(101)]
    request.validate(dict(device_id=phone_device_id, events=batch_100))
    assert not request.is_valid(dict(device_id=phone_device_id, events=batch_101))
    assert not request.is_valid(dict(device_id=phone_device_id, events=[]))

    key = dict(boot_id=1, seq=0)
    ack.validate(dict(device_id="demo", ack=[key]))
    assert not ack.is_valid(dict(device_id="demo", ack=[key, key]))
    assert not ack.is_valid(dict(device_id="demo", ack=[dict(boot_id=0, seq=max_safe_int + 1)]))


def test_club_catalog_contract_and_backend_copy():
    shared_path = Path(__file__).resolve().parents[1] / "shared/club_catalog.json"
    backend_copy = Path(__file__).resolve().parent / "club_catalog.json"
    shared_text = shared_path.read_text(encoding="utf-8")
    backend_text = backend_copy.read_text(encoding="utf-8")
    assert json.loads(backend_text) == json.loads(shared_text), (
        "backend/club_catalog.json must match shared/club_catalog.json"
    )

    catalog = json.loads(shared_text)
    assert set(catalog["categories"]) == {"wood", "hybrid", "iron", "wedge", "putter"}
    clubs = catalog["clubs"]
    codes = [c["code"] for c in clubs]
    assert len(codes) == len(set(codes))
    orders = [int(c["sort_order"]) for c in clubs]
    assert orders == sorted(orders) and len(orders) == len(set(orders))

    required_codes = {
        "1W", "3W", "5W", "7W",
        "2H", "3H", "4H", "5H", "6H",
        "3I", "4I", "5I", "6I", "7I", "8I", "9I",
        "PW", "AW", "SW", "LW",
        "PT",
    }
    assert required_codes.issubset(set(codes))
    by_code = {c["code"]: c for c in clubs}
    assert by_code["PT"]["category"] == "putter"
    for w in ("PW", "AW", "SW", "LW"):
        assert by_code[w]["category"] == "wedge"
    for club in clubs:
        assert club["category"] in catalog["categories"]
        assert isinstance(club["name"], str) and 1 <= len(club["name"]) <= 20


def test_web_api_contract():
    web = _load_shared_json("web_api_contract.json")
    assert web["version"] == "1.4"
    assert web["cache_control"] == "no-store"
    assert web["cookie"]["ttl_days"] == 90
    assert web["cookie"]["max_age_seconds"] == 7776000
    assert set(web["disabled_endpoints"]) >= {"/docs", "/redoc", "/openapi.json"}
    assert set(web["cookie"]["attributes"]) >= {
        "HttpOnly",
        "Secure",
        "SameSite=Strict",
        "Max-Age=7776000",
    }

    endpoints = web["endpoints"]
    assert "id DESC" in endpoints["events_list"]["ordering"]
    assert "received_at" not in endpoints["events_list"]["ordering"]
    assert "device_id_pattern" in endpoints["events_list"]["source_classification"]
    login_req = Validator(endpoints["login"]["request"], format_checker=Validator.FORMAT_CHECKER)
    login_res = Validator(endpoints["login"]["response_200"], format_checker=Validator.FORMAT_CHECKER)
    logout_res = Validator(endpoints["logout"]["response_200"], format_checker=Validator.FORMAT_CHECKER)
    list_query = Validator(endpoints["events_list"]["query"], format_checker=Validator.FORMAT_CHECKER)
    list_res = Validator(endpoints["events_list"]["response_200"], format_checker=Validator.FORMAT_CHECKER)
    tags_res = Validator(endpoints["tags_list"]["response_200"], format_checker=Validator.FORMAT_CHECKER)
    tag_save_req = Validator(endpoints["tag_save"]["request"], format_checker=Validator.FORMAT_CHECKER)
    tag_save_res = Validator(endpoints["tag_save"]["response_200"], format_checker=Validator.FORMAT_CHECKER)
    tag_deact_res = Validator(endpoints["tag_deactivate"]["response_200"], format_checker=Validator.FORMAT_CHECKER)
    tag_react_res = Validator(endpoints["tag_reactivate"]["response_200"], format_checker=Validator.FORMAT_CHECKER)
    map_days_res = Validator(endpoints["map_days"]["response_200"], format_checker=Validator.FORMAT_CHECKER)
    map_day_detail_res = Validator(endpoints["map_day_detail"]["response_200"], format_checker=Validator.FORMAT_CHECKER)
    adj_req = Validator(endpoints["event_adjustment_create"]["request"], format_checker=Validator.FORMAT_CHECKER)
    adj_res = Validator(endpoints["event_adjustment_create"]["response_200"], format_checker=Validator.FORMAT_CHECKER)

    for schema in (
        endpoints["login"]["request"],
        endpoints["login"]["response_200"],
        endpoints["logout"]["response_200"],
        endpoints["events_list"]["query"],
        endpoints["events_list"]["response_200"],
        endpoints["tags_list"]["response_200"],
        endpoints["tag_save"]["request"],
        endpoints["tag_save"]["response_200"],
        endpoints["tag_deactivate"]["response_200"],
        endpoints["tag_reactivate"]["response_200"],
        endpoints["map_days"]["response_200"],
        endpoints["map_day_detail"]["response_200"],
        endpoints["event_adjustment_create"]["request"],
        endpoints["event_adjustment_create"]["response_200"],
        endpoints["course_maps_list"]["response_200"],
        endpoints["course_map_detail"]["response_200"],
    ):
        Validator.check_schema(schema)

    login_req.validate(dict(password="synthetic-test-only"))
    assert not login_req.is_valid(dict(password=""))
    assert not login_req.is_valid(dict(password="synthetic-test-only", extra=True))

    login_res.validate(dict(authenticated=True))
    assert not login_res.is_valid(dict(authenticated=False))

    logout_res.validate(dict(authenticated=False))
    assert not logout_res.is_valid(dict(authenticated=True))

    list_query.validate(dict(limit=50))
    list_query.validate(dict(limit=20, before_id=10))
    assert not list_query.is_valid(dict(limit=0))
    assert not list_query.is_valid(dict(limit=101))
    assert not list_query.is_valid(dict(before_id=0))

    list_res.validate(
        dict(
            total=2,
            next_before_id=1,
            items=[
                dict(
                    id=2,
                    device_id="phone-11111111-2222-4333-8444-555555555555",
                    source="phone",
                    boot_id=0,
                    seq=2,
                    received_at="2026-12-20T01:01:00Z",
                    utc_time="2026-12-20T01:00:58Z",
                    uptime_ms=None,
                    tag_uid="04AABBCCDDEE01",
                    tag_name="7 號鐵",
                    tag_kind="club",
                    club_category="iron",
                    tag_disabled=False,
                    lat=None,
                    lon=None,
                    accuracy_m=None,
                    hdop=None,
                    sats=None,
                    battery_mv=None,
                ),
                dict(
                    id=1,
                    device_id="hw-demo-01",
                    source="hardware",
                    boot_id=3,
                    seq=0,
                    received_at="2026-12-20T01:00:10Z",
                    utc_time=None,
                    uptime_ms=4200,
                    tag_uid="AABBCCDD",
                    tag_name=None,
                    tag_kind=None,
                    club_category=None,
                    tag_disabled=None,
                    lat=None,
                    lon=None,
                    accuracy_m=None,
                    hdop=None,
                    sats=0,
                    battery_mv=3800,
                ),
            ],
        )
    )
    assert not list_res.is_valid(dict(total=0, next_before_id=None, items=[], extra=1))

    tag_save_req.validate(dict(binding_type="club", club_code="7I"))
    tag_save_req.validate(
        dict(
            binding_type="club",
            custom_name="小雞腿",
            club_category="hybrid",
            deactivate_tag_uids=["04AABBCCDD"],
        )
    )
    tag_save_req.validate(dict(binding_type="penalty"))
    tag_save_req.validate(dict(binding_type="unbind"))
    assert not tag_save_req.is_valid(dict(binding_type="unbind", deactivate_tag_uids=["04AA"]))
    assert not tag_save_req.is_valid(dict(binding_type="club", club_code="7I", custom_name="bad"))

    sample_tag = dict(
        tag_uid="04AABBCCDD",
        status="active",
        tag_kind="club",
        club_code="7I",
        display_name="7 號鐵",
        club_category="iron",
        event_count=3,
        updated_at="2026-12-20T06:00:00Z",
    )
    tags_res.validate(dict(tags=[sample_tag]))
    tag_save_res.validate(dict(tag=sample_tag, deactivated_tag_uids=[], changed=True))
    tag_deact_res.validate(dict(tag={**sample_tag, "status": "disabled"}, changed=True))
    tag_react_res.validate(dict(tag=sample_tag, changed=True))

    sample_map_event = dict(
        id=10,
        device_id="phone-11111111-2222-4333-8444-555555555555",
        source="phone",
        boot_id=0,
        seq=5,
        received_at="2026-12-21T01:00:05Z",
        utc_time="2026-12-21T01:00:00Z",
        tag_uid="04AABBCCDD",
        tag_name="1 號木",
        tag_kind="club",
        club_category="wood",
        tag_disabled=False,
        original_lat=24.88032,
        original_lon=121.15704,
        current_lat=24.88040,
        current_lon=121.15710,
        has_location=True,
        is_moved=True,
        is_hidden=False,
        accuracy_m=5.0,
        hdop=None,
        position_updated_at="2026-12-21T02:00:00Z",
        visibility_updated_at=None,
    )
    map_days_res.validate(
        dict(
            timezone="Asia/Taipei",
            days=[
                dict(
                    date="2026-12-21",
                    total_events=5,
                    plottable_events=3,
                    hidden_events=1,
                    no_location_events=1,
                    unknown_time_events=0,
                )
            ],
        )
    )
    map_day_detail_res.validate(
        dict(
            date="2026-12-21",
            timezone="Asia/Taipei",
            events=[sample_map_event],
            unknown_time_events=[],
            segments=[
                dict(
                    from_event_id=10,
                    to_event_id=11,
                    distance_yards=235,
                    distance_m=214.88,
                )
            ],
        )
    )
    adj_req.validate(dict(action="move", lat=24.8804, lon=121.1571))
    adj_req.validate(dict(action="reset"))
    adj_req.validate(dict(action="reset", lat=None, lon=None))
    adj_req.validate(dict(action="hide"))
    adj_req.validate(dict(action="show"))
    assert not adj_req.is_valid(dict(action="move", lat=24.88))
    assert not adj_req.is_valid(dict(action="move", lat=95, lon=121))
    assert not adj_req.is_valid(dict(action="reset", lat=24.88, lon=121.15))
    assert not adj_req.is_valid(dict(action="hide", extra=True))
    adj_res.validate(
        dict(
            event=sample_map_event,
            adjustment_id=1,
            action="move",
            changed=True,
        )
    )

    # 第 5 步成績卡合約（v1.3）驗證
    assert "scorecard_rules" in web
    rules = web["scorecard_rules"]
    assert "401" in rules["compatibility"]
    assert "© OpenStreetMap 貢獻者" in rules["attribution"]
    # 確認 PR #20 審核退件 4 項關鍵規則均明確載明於合約
    assert "Last-Write-Wins" in rules["backfill_stability"]
    assert "changed=false" in rules["scoring_formula"]
    assert "min(80.0, 0.35 * route_length_m)" in rules["suggestions"]
    assert "round-wide chronological order" in rules["suggestions"]
    assert "resolved_suggestions is always generated directly from persisted suggestion_resolutions" in rules["suggestions"]
    assert "effective status is 'rejected'" in rules["suggestions"]
    assert "repeated_holes" in rules["provisional_status"]

    rounds_list_res = Validator(endpoints["rounds_list"]["response_200"], format_checker=Validator.FORMAT_CHECKER)
    scorecard_res = Validator(endpoints["round_scorecard"]["response_200"], format_checker=Validator.FORMAT_CHECKER)
    hole_ov_req = Validator(endpoints["event_hole_override"]["request"], format_checker=Validator.FORMAT_CHECKER)
    hole_ov_res = Validator(endpoints["event_hole_override"]["response_200"], format_checker=Validator.FORMAT_CHECKER)
    strokes_req = Validator(endpoints["round_hole_strokes"]["request"], format_checker=Validator.FORMAT_CHECKER)
    strokes_res = Validator(endpoints["round_hole_strokes"]["response_200"], format_checker=Validator.FORMAT_CHECKER)
    sugg_req = Validator(endpoints["suggestion_resolve"]["request"], format_checker=Validator.FORMAT_CHECKER)
    sugg_res = Validator(endpoints["suggestion_resolve"]["response_200"], format_checker=Validator.FORMAT_CHECKER)

    for schema in (
        endpoints["rounds_list"]["response_200"],
        endpoints["round_scorecard"]["response_200"],
        endpoints["event_hole_override"]["request"],
        endpoints["event_hole_override"]["response_200"],
        endpoints["round_hole_strokes"]["request"],
        endpoints["round_hole_strokes"]["response_200"],
        endpoints["suggestion_resolve"]["request"],
        endpoints["suggestion_resolve"]["response_200"],
    ):
        Validator.check_schema(schema)

    for ep_name in (
        "rounds_list",
        "round_scorecard",
        "event_hole_override",
        "round_hole_strokes",
        "suggestion_resolve",
    ):
        assert "hardware API keys" in endpoints[ep_name]["auth"]
        assert "401" in endpoints[ep_name]["errors"]

    sample_reason = dict(
        code="missing_holes",
        label="缺少 17 洞紀錄",
        count=17,
        holes=list(range(2, 19)),
        event_ids=[],
        tag_uids=[],
    )
    rounds_list_res.validate(
        dict(
            timezone="Asia/Taipei",
            session_gap_seconds=10800,
            unknown_time_event_count=0,
            rounds=[
                dict(
                    round_id="e10",
                    started_at="2026-12-22T01:00:00Z",
                    ended_at="2026-12-22T05:10:00Z",
                    local_date="2026-12-22",
                    spans_multiple_days=False,
                    course_id="demo-fictional-18",
                    course_name="示範虛構高爾夫球場（測試與示範用）",
                    course_status="matched",
                    course_message=None,
                    course_hole_count=18,
                    holes_played=1,
                    total_strokes=4,
                    total_putts=2,
                    total_penalties=0,
                    played_par=4,
                    to_par=0,
                    event_count=4,
                    visible_event_count=4,
                    pending_count=0,
                    is_provisional=True,
                    provisional_reasons=[sample_reason],
                ),
                dict(
                    round_id="e50",
                    started_at="2026-12-22T14:30:00Z",
                    ended_at="2026-12-22T18:10:00Z",
                    local_date="2026-12-22",
                    spans_multiple_days=True,
                    course_id=None,
                    course_name=None,
                    course_status="unknown_course",
                    course_message="沒有這座球場的資料",
                    course_hole_count=None,
                    holes_played=0,
                    total_strokes=None,
                    total_putts=None,
                    total_penalties=None,
                    played_par=None,
                    to_par=None,
                    event_count=3,
                    visible_event_count=3,
                    pending_count=3,
                    is_provisional=True,
                    provisional_reasons=[
                        dict(
                            code="unknown_course",
                            label="沒有這座球場的資料",
                            count=1,
                            holes=[],
                            event_ids=[],
                            tag_uids=[],
                        ),
                        dict(
                            code="repeated_holes",
                            label="同一場中有 9 洞重複擊球，桿數為多輪累加",
                            count=9,
                            holes=list(range(1, 10)),
                            event_ids=[],
                            tag_uids=[],
                        ),
                    ],
                ),
            ],
        )
    )
    assert not rounds_list_res.is_valid(
        dict(timezone="Asia/Taipei", session_gap_seconds=10800, unknown_time_event_count=0, rounds=[], extra=1)
    )

    sample_totals = dict(
        holes_played=1,
        strokes=4,
        putts=2,
        penalties=0,
        course_par=36,
        played_par=4,
        to_par=0,
    )
    empty_totals = dict(
        holes_played=0,
        strokes=None,
        putts=None,
        penalties=None,
        course_par=36,
        played_par=None,
        to_par=None,
    )
    scorecard_res.validate(
        dict(
            round_id="e10",
            timezone="Asia/Taipei",
            session_gap_seconds=10800,
            started_at="2026-12-22T01:00:00Z",
            ended_at="2026-12-22T01:15:00Z",
            local_date="2026-12-22",
            spans_multiple_days=False,
            course=dict(
                course_id="demo-fictional-18",
                name="示範虛構高爾夫球場（測試與示範用）",
                hole_count=18,
                source="虛構幾何資料",
                attribution="© OpenStreetMap 貢獻者",
                confidence="high",
            ),
            course_status="matched",
            course_message=None,
            is_provisional=True,
            provisional_reasons=[sample_reason],
            summary=dict(front9=sample_totals, back9=empty_totals, total={**sample_totals, "course_par": 72}),
            holes=[
                dict(
                    hole_number=1,
                    par=4,
                    route=[[0.0, -0.0004], [0.0032, -0.0004]],
                    greens=[dict(label="left", lat=0.00325, lon=-0.00058)],
                    has_record=True,
                    strokes=4,
                    club_strokes=4,
                    penalty_strokes=0,
                    putts=2,
                    manual_delta=0,
                    has_manual_adjustment=False,
                    to_par=0,
                    event_ids=[10],
                ),
                dict(
                    hole_number=2,
                    par=5,
                    route=[[0.0036, -0.0006], [0.0036, -0.0048]],
                    greens=[dict(label="single", lat=0.0036, lon=-0.0048)],
                    has_record=False,
                    strokes=None,
                    club_strokes=0,
                    penalty_strokes=0,
                    putts=None,
                    manual_delta=0,
                    has_manual_adjustment=False,
                    to_par=None,
                    event_ids=[],
                ),
            ],
            events=[
                {
                    **sample_map_event,
                    "club_code": "1W",
                    "auto_hole": 1,
                    "auto_status": "assigned",
                    "auto_confidence": 0.995,
                    "inferred_without_location": False,
                    "drift_guarded": False,
                    "manual_hole": None,
                    "is_hole_overridden": False,
                    "effective_hole": 1,
                    "counts_as_stroke": True,
                    "hole_override_updated_at": None,
                }
            ],
            pending_suggestions=[
                dict(
                    suggestion_type="club_switch",
                    target_event_id=10,
                    paired_event_id=11,
                    hole_number=1,
                    status="pending",
                    distance_m=3.2,
                    time_diff_seconds=25,
                    reason="2 分鐘內於相近位置換桿（1 號木 → 3 號木）",
                    updated_at=None,
                )
            ],
            resolved_suggestions=[
                dict(
                    suggestion_type="provisional_merge",
                    target_event_id=21,
                    paired_event_id=20,
                    hole_number=1,
                    status="rejected",
                    distance_m=1.8,
                    time_diff_seconds=45,
                    reason="疑似開球暫定球（1 號木連刷兩次，已於地圖頁還原顯示視為保留）",
                    updated_at="2026-12-22T02:10:00Z",
                )
            ],
            unbound_tags=[],
        )
    )

    # 確認 scorecard 亦接受 repeated_holes 暫定原因
    scorecard_res.validate(
        dict(
            round_id="e10",
            timezone="Asia/Taipei",
            session_gap_seconds=10800,
            started_at="2026-12-22T01:00:00Z",
            ended_at="2026-12-22T04:30:00Z",
            local_date="2026-12-22",
            spans_multiple_days=False,
            course=None,
            course_status="unknown_course",
            course_message="沒有這座球場的資料",
            is_provisional=True,
            provisional_reasons=[
                dict(
                    code="repeated_holes",
                    label="同一場中有 2 洞重複擊球，桿數為多輪累加",
                    count=2,
                    holes=[1, 2],
                    event_ids=[],
                    tag_uids=[],
                )
            ],
            summary=dict(front9=empty_totals, back9=empty_totals, total=empty_totals),
            holes=[],
            events=[],
            pending_suggestions=[],
            resolved_suggestions=[],
            unbound_tags=[],
        )
    )

    # 改洞號請求與回應驗證
    hole_ov_req.validate(dict(action="set", hole_number=0))
    hole_ov_req.validate(dict(action="set", hole_number=18))
    hole_ov_req.validate(dict(action="reset"))
    hole_ov_req.validate(dict(action="reset", hole_number=None))
    assert not hole_ov_req.is_valid(dict(action="set", hole_number=19))
    assert not hole_ov_req.is_valid(dict(action="set", hole_number=-1))
    assert not hole_ov_req.is_valid(dict(action="set"))
    assert not hole_ov_req.is_valid(dict(action="reset", hole_number=1))
    hole_ov_res.validate(
        dict(
            event_id=10,
            action="set",
            manual_hole=5,
            override_id=1,
            changed=True,
            updated_at="2026-12-22T02:00:00Z",
        )
    )

    # 手動加減桿請求與回應驗證（目標值 set / reset 冪等語意）
    strokes_req.validate(dict(action="set", manual_delta=1))
    strokes_req.validate(dict(action="set", manual_delta=-1))
    strokes_req.validate(dict(action="set", manual_delta=4))
    strokes_req.validate(dict(action="reset"))
    strokes_req.validate(dict(action="reset", manual_delta=None))
    # 舊版增量語意 adjust/delta、0 值與越界值皆須被拒
    assert not strokes_req.is_valid(dict(action="adjust", delta=1))
    assert not strokes_req.is_valid(dict(action="set", manual_delta=0))
    assert not strokes_req.is_valid(dict(action="set", manual_delta=21))
    assert not strokes_req.is_valid(dict(action="set", manual_delta=-11))
    assert not strokes_req.is_valid(dict(action="set"))
    assert not strokes_req.is_valid(dict(action="reset", manual_delta=1))
    strokes_res.validate(
        dict(
            round_id="e10",
            anchor_event_id=10,
            hole_number=6,
            action="set",
            manual_delta=4,
            strokes=4,
            adjustment_id=1,
            changed=True,
        )
    )
    # 相同目標值重送回傳 changed=False, adjustment_id=None
    strokes_res.validate(
        dict(
            round_id="e10",
            anchor_event_id=10,
            hole_number=6,
            action="set",
            manual_delta=4,
            strokes=4,
            adjustment_id=None,
            changed=False,
        )
    )
    strokes_res.validate(
        dict(
            round_id="e10",
            anchor_event_id=10,
            hole_number=6,
            action="reset",
            manual_delta=0,
            strokes=None,
            adjustment_id=2,
            changed=True,
        )
    )
    assert not strokes_res.is_valid(
        dict(
            round_id="e10",
            anchor_event_id=10,
            hole_number=6,
            action="set",
            delta=4,
            manual_delta=4,
            strokes=4,
            adjustment_id=1,
            changed=True,
        )
    )

    # 建議處理請求與回應驗證
    sugg_req.validate(
        dict(suggestion_type="club_switch", target_event_id=10, paired_event_id=11, action="accept")
    )
    sugg_req.validate(
        dict(suggestion_type="provisional_merge", target_event_id=21, paired_event_id=20, action="reject")
    )
    sugg_req.validate(
        dict(suggestion_type="provisional_merge", target_event_id=21, paired_event_id=20, action="reset")
    )
    assert not sugg_req.is_valid(
        dict(suggestion_type="unknown", target_event_id=10, paired_event_id=11, action="accept")
    )
    assert not sugg_req.is_valid(
        dict(suggestion_type="club_switch", target_event_id=0, paired_event_id=11, action="accept")
    )
    sugg_res.validate(
        dict(
            suggestion_type="club_switch",
            target_event_id=10,
            paired_event_id=11,
            status="accepted",
            action="accept",
            resolution_id=1,
            event_adjustment_id=2,
            changed=True,
        )
    )


def test_course_schema_and_demo_course():
    course_schema = _load_shared_json("course_schema.json")
    Validator.check_schema(course_schema)
    course_validator = Validator(course_schema, format_checker=Validator.FORMAT_CHECKER)

    demo_bundle = _load_shared_json("demo_course.json")
    course_validator.validate(demo_bundle)
    assert len(demo_bundle["courses"]) == 1
    demo = demo_bundle["courses"][0]
    assert demo["course_id"] == "demo-fictional-18"
    assert demo["hole_count"] == 18
    assert len(demo["holes"]) == 18
    assert sum(h["par"] for h in demo["holes"]) == 72
    assert sum(h["par"] for h in demo["holes"][:9]) == 36
    assert sum(h["par"] for h in demo["holes"][9:]) == 36

    # 確認虛構球場座標位於合成原點 (0, 0) 附近，不含任何真實球場座標
    for hole in demo["holes"]:
        for lat, lon in hole["route"]:
            assert -0.02 <= lat <= 0.02 and -0.02 <= lon <= 0.02
        for green in hole["greens"]:
            assert -0.02 <= green["lat"] <= 0.02 and -0.02 <= green["lon"] <= 0.02

    # 負向驗證：9 洞球場放 10 洞、果嶺 0 個或 3 個、無效 course_id 均須被拒
    bad_9hole = {
        "schema_version": "1.0",
        "courses": [{**demo, "hole_count": 9, "holes": demo["holes"][:10]}],
    }
    assert not course_validator.is_valid(bad_9hole)
    bad_greens_0 = {
        "schema_version": "1.0",
        "courses": [{**demo, "holes": [{**demo["holes"][0], "greens": []}, *demo["holes"][1:]]}],
    }
    assert not course_validator.is_valid(bad_greens_0)
    bad_greens_3 = {
        "schema_version": "1.0",
        "courses": [
            {
                **demo,
                "holes": [
                    {
                        **demo["holes"][0],
                        "greens": [
                            {"label": "left", "lat": 0.0, "lon": 0.0},
                            {"label": "right", "lat": 0.0, "lon": 0.0},
                            {"label": "single", "lat": 0.0, "lon": 0.0},
                        ],
                    },
                    *demo["holes"][1:],
                ],
            }
        ],
    }
    assert not course_validator.is_valid(bad_greens_3)
    bad_id = {"schema_version": "1.0", "courses": [{**demo, "course_id": "Invalid ID!"}]}
    assert not course_validator.is_valid(bad_id)


def _is_ignored_by_dockerignore(rel_posix_path: str, rules: list[str]) -> bool:
    """依 Docker .dockerignore 由上而下規則評估檔案是否被排除（含白名單 * 與 ! 放行規則）。"""
    from fnmatch import fnmatch

    parts = rel_posix_path.split("/")
    prefixes = ["/".join(parts[:i]) for i in range(1, len(parts) + 1)]
    ignored = False
    for raw_line in rules:
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        negated = line.startswith("!")
        pattern = line[1:].strip() if negated else line
        pattern = pattern.lstrip("/").rstrip("/")
        if not pattern:
            continue
        matched = any(fnmatch(prefix, pattern) for prefix in prefixes)
        if matched:
            ignored = not negated
    return ignored


def test_backend_dockerfile_copy_files_allowed_by_dockerignore():
    backend_dir = Path(__file__).resolve().parent
    dockerfile_lines = (backend_dir / "Dockerfile").read_text(encoding="utf-8").splitlines()
    dockerignore_lines = (backend_dir / ".dockerignore").read_text(encoding="utf-8").splitlines()

    copied_sources: list[str] = []
    for raw_line in dockerfile_lines:
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        tokens = line.split()
        if tokens[0].upper() != "COPY":
            continue
        args = [t for t in tokens[1:] if not t.startswith("--")]
        assert len(args) >= 2, f"Unexpected COPY syntax in backend/Dockerfile: {line}"
        copied_sources.extend(args[:-1])

    assert copied_sources, "backend/Dockerfile must have at least one COPY instruction"

    missing_files: list[str] = []
    ignored_files: list[str] = []

    for src in copied_sources:
        rel = src.lstrip("./")
        target = backend_dir / rel
        if not target.exists():
            missing_files.append(rel)
            continue
        if target.is_dir():
            dir_files = sorted(p for p in target.rglob("*") if p.is_file())
            assert dir_files, f"Copied directory in backend/Dockerfile is empty: {rel}"
            for file_path in dir_files:
                file_rel = file_path.relative_to(backend_dir).as_posix()
                if _is_ignored_by_dockerignore(file_rel, dockerignore_lines):
                    ignored_files.append(file_rel)
        else:
            file_rel = target.relative_to(backend_dir).as_posix()
            if _is_ignored_by_dockerignore(file_rel, dockerignore_lines):
                ignored_files.append(file_rel)

    assert not missing_files, f"Dockerfile COPY sources missing from backend/: {missing_files}"
    assert not ignored_files, (
        f"Dockerfile COPY files excluded by backend/.dockerignore: {ignored_files}"
    )


@pytest.mark.skipif(
    not os.getenv("DATABASE_URL") and os.getenv("REQUIRE_DB_TESTS") != "1",
    reason="DATABASE_URL missing",
)
def test_postgis():
    assert os.getenv("DATABASE_URL"), "REQUIRE_DB_TESTS=1 requires DATABASE_URL"
    version, srid = spatial_probe(os.environ["DATABASE_URL"])
    assert srid == 4326
    response = get_health()
    assert response.status_code == 200
    assert response.json()["postgis_version"] == version
