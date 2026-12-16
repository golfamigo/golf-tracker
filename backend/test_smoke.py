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


def test_contract():
    shared = Path(__file__).resolve().parents[1] / "shared"
    event = json.loads((shared / "event_schema.json").read_text())
    api = json.loads((shared / "api_contract.json").read_text())
    for schema in (event, api["request"], api["response_200"]):
        Validator.check_schema(schema)
    registry = Registry().with_resource("event_schema.json", Resource.from_contents(event))
    request = Validator(api["request"], registry=registry, format_checker=Validator.FORMAT_CHECKER)
    key = dict(boot_id=1, seq=0)
    item = dict(**key, uptime_ms=3, utc_time=None, tag_uid="AABBCCDD",
                lat=None, lon=None, hdop=None, sats=0, battery_mv=3800)
    batch = dict(device_id="demo", events=[item])
    request.validate(batch)
    ack = Validator(api["response_200"])
    ack.validate(dict(device_id="demo", ack=[key]))
    assert not ack.is_valid(dict(device_id="demo", ack=[key, key]))
    item.update(lat=25)
    assert not request.is_valid(batch)
    item.update(lon=121, utc_time="2026-01-01T00:00:00Z")
    request.validate(batch)
    item.update(lat=91)
    assert not request.is_valid(batch)


@pytest.mark.skipif(not os.getenv("DATABASE_URL"), reason="DATABASE_URL missing")
def test_postgis():
    version, srid = spatial_probe(os.environ["DATABASE_URL"])
    assert srid == 4326
    response = get_health()
    assert response.status_code == 200
    assert response.json()["postgis_version"] == version
