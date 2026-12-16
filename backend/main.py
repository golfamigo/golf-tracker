import os
from contextlib import contextmanager

from fastapi import FastAPI
from fastapi.responses import JSONResponse
from geoalchemy2 import Geometry
from sqlalchemy import create_engine, func, select
from sqlalchemy.engine import make_url
from sqlalchemy.exc import SQLAlchemyError

app = FastAPI(title="Golf Tracker")


@app.get("/health")
def health():
    url = os.getenv("DATABASE_URL")
    result = {"message": "Hello Golf Tracker", "status": "degraded",
              "postgresql": "unconfigured", "postgis_version": None}
    if url:
        result["postgresql"] = "unavailable"
        try:
            with read_only(url) as conn:
                conn.execute(select(1)).scalar_one()
                result["postgresql"] = "connected"
                version = conn.execute(select(func.postgis_version())).scalar_one()
            if version:
                result.update(status="ok", postgis_version=version)
        except (SQLAlchemyError, ValueError):
            # Keep the last successful stage without exposing connection details.
            pass
    return JSONResponse(result, status_code=200 if result["status"] == "ok" else 503)


def spatial_query():
    point = func.ST_GeomFromText("POINT(121 25)", 4326,
                                 type_=Geometry("POINT", srid=4326))
    return select(func.postgis_version().label("version"), func.ST_SRID(point).label("srid"))


@contextmanager
def read_only(url):
    target = make_url(url).set(drivername="postgresql+psycopg")
    engine = create_engine(target, connect_args={"connect_timeout": 5})
    try:
        with engine.connect() as conn:
            conn.exec_driver_sql("SET TRANSACTION READ ONLY")
            conn.exec_driver_sql("SET LOCAL statement_timeout = '5s'")
            yield conn
    finally:
        engine.dispose()


def spatial_probe(url):
    with read_only(url) as conn:
        return conn.execute(spatial_query()).one()


if __name__ == "__main__":
    if not os.getenv("DATABASE_URL"):
        raise SystemExit("DATABASE_URL missing")
    try:
        version, srid = spatial_probe(os.environ["DATABASE_URL"])
    except Exception as error:
        raise SystemExit(f"Database probe failed ({type(error).__name__})") from None
    if srid != 4326:
        raise SystemExit("Unexpected SRID")
    print("PostGIS", version, "SRID", srid)
