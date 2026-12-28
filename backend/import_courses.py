"""第 5 步球場資料驗證與匯入 CLI（course_revisions，Append-Only）。

安全與隱私護欄：
- 嚴格依 shared/course_schema.json（與容器內複本 backend/course_schema.json）驗證格式與幾何規則。
- 所有錯誤訊息與日誌嚴禁印出任何經緯度座標或原始幾何數值。
- 內容與資料庫最新現行版相同時不重複新增列。
- 支援 --check-only（只檢查格式，不連線也不寫入資料庫）。
"""

from __future__ import annotations

import argparse
import json
import math
import os
from pathlib import Path
import re
import sys
from typing import Any

from jsonschema import Draft202012Validator
from sqlalchemy import create_engine, text
from sqlalchemy.engine import Connection, make_url

from hole_assigner import parse_course_geometry
from map_store import spherical_distance_meters

_COURSE_ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")
_VALID_SCHEMA_VERSIONS = frozenset({"1.0", "1.1"})
_VALID_CONFIDENCES = frozenset({"high", "medium", "low"})
_VALID_GREEN_LABELS = frozenset({"single", "left", "right"})

VALID_OUTLINE_KINDS = frozenset(
    {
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
    }
)
LINE_OUTLINE_KINDS = frozenset({"path", "unsure"})
MAX_OUTLINES_PER_COURSE = 1500
MAX_OUTLINES_PER_HOLE = 100
MAX_OUTLINE_POINTS = 1000
MAX_OUTLINE_DISTANCE_FROM_ROUTE_M = 500.0
_METERS_PER_DEG_LAT = 111_320.0

_SCHEMA_CACHE: dict[str, Any] | None = None


class CourseImportError(ValueError):
    """Raised when a course bundle fails schema or semantic validation (never includes coordinates)."""


def _load_course_schema() -> dict[str, Any]:
    global _SCHEMA_CACHE
    if _SCHEMA_CACHE is not None:
        return _SCHEMA_CACHE
    here = Path(__file__).resolve().parent
    candidates = [
        here / "course_schema.json",
        here.parent / "shared" / "course_schema.json",
    ]
    for path in candidates:
        if path.is_file():
            _SCHEMA_CACHE = json.loads(path.read_text(encoding="utf-8"))
            return _SCHEMA_CACHE
    raise RuntimeError("course_schema.json not found")


def _reject_non_finite(token: str) -> Any:
    raise CourseImportError(f"JSON contains non-finite numeric constant ({token})")


def _format_schema_path(path_parts: Any) -> str:
    tokens: list[str] = []
    for part in path_parts:
        if isinstance(part, int):
            tokens.append(f"[{part}]")
        else:
            if tokens:
                tokens.append(f".{part}")
            else:
                tokens.append(str(part))
    return "".join(tokens) or "$"


def _sanitize_schema_error(err: Any) -> str:
    """產出絕不含座標數值的 JSON Schema 錯誤摘要。"""
    loc = _format_schema_path(err.absolute_path)
    validator = str(getattr(err, "validator", "schema"))
    return f"schema violation at {loc} (rule={validator})"


def _point_to_route_distance_m(lat: float, lon: float, route: list[list[float]]) -> float:
    """計算一點到球洞路線折線的最短距離（公尺）。先以球面距離快篩，近距離改用平面線段投影。"""
    min_vertex_d = min(
        spherical_distance_meters(lat, lon, float(pt[0]), float(pt[1])) for pt in route
    )
    if min_vertex_d > 5000.0:
        return min_vertex_d

    cos_lat = max(0.01, math.cos(math.radians(lat)))
    best = min_vertex_d
    for a, b in zip(route, route[1:]):
        ax = (float(a[1]) - lon) * cos_lat * _METERS_PER_DEG_LAT
        ay = (float(a[0]) - lat) * _METERS_PER_DEG_LAT
        bx = (float(b[1]) - lon) * cos_lat * _METERS_PER_DEG_LAT
        by = (float(b[0]) - lat) * _METERS_PER_DEG_LAT
        dx = bx - ax
        dy = by - ay
        seg_len_sq = dx * dx + dy * dy
        if seg_len_sq <= 1e-12:
            d = math.hypot(ax, ay)
        else:
            t = max(0.0, min(1.0, -(ax * dx + ay * dy) / seg_len_sq))
            px = ax + t * dx
            py = ay + t * dy
            d = math.hypot(px, py)
        if d < best:
            best = d
    return best


def _canonicalize_outline(raw: dict[str, Any]) -> dict[str, Any]:
    item: dict[str, Any] = {
        "hole": int(raw["hole"]),
        "kind": str(raw["kind"]),
        "certain": bool(raw["certain"]),
        "points": [[float(pt[0]), float(pt[1])] for pt in raw["points"]],
    }
    if "est_error_m" in raw and raw["est_error_m"] is not None:
        item["est_error_m"] = float(raw["est_error_m"])
    if "width" in raw and raw["width"] is not None:
        item["width"] = float(raw["width"])
    return item


def _outline_sort_key(item: dict[str, Any]) -> tuple[Any, ...]:
    return (
        int(item["hole"]),
        str(item["kind"]),
        bool(item["certain"]),
        float(item["est_error_m"]) if "est_error_m" in item else -1.0,
        float(item["width"]) if "width" in item else -1.0,
        tuple((float(p[0]), float(p[1])) for p in item["points"]),
    )


def _canonicalize_course(course: dict[str, Any]) -> dict[str, Any]:
    """正規化單座球場結構（洞號升冪、果嶺與外框排序固定），供比對是否與資料庫現行版相同。"""
    holes_out: list[dict[str, Any]] = []
    for raw_hole in sorted(course["holes"], key=lambda h: int(h["hole"])):
        greens_sorted = sorted(
            raw_hole["greens"],
            key=lambda g: (str(g["label"]), float(g["lat"]), float(g["lon"])),
        )
        greens_out: list[dict[str, Any]] = []
        for g in greens_sorted:
            g_item: dict[str, Any] = {
                "label": str(g["label"]),
                "lat": float(g["lat"]),
                "lon": float(g["lon"]),
            }
            if "source" in g and g["source"] is not None:
                g_item["source"] = str(g["source"]).strip()
            if "confidence" in g and g["confidence"] is not None:
                g_item["confidence"] = str(g["confidence"])
            greens_out.append(g_item)

        h_item: dict[str, Any] = {
            "hole": int(raw_hole["hole"]),
            "par": int(raw_hole["par"]),
            "route": [[float(pt[0]), float(pt[1])] for pt in raw_hole["route"]],
            "greens": greens_out,
            "confidence": str(raw_hole["confidence"]),
        }
        if "source" in raw_hole and raw_hole["source"] is not None:
            h_item["source"] = str(raw_hole["source"]).strip()
        if "notes" in raw_hole and raw_hole["notes"] is not None:
            h_item["notes"] = str(raw_hole["notes"])
        holes_out.append(h_item)

    result: dict[str, Any] = {
        "course_id": str(course["course_id"]).strip(),
        "name": str(course["name"]).strip(),
        "hole_count": int(course["hole_count"]),
        "source": str(course["source"]).strip(),
        "attribution": str(course["attribution"]).strip(),
        "confidence": str(course["confidence"]),
        "holes": holes_out,
    }
    if "notes" in course and course["notes"] is not None:
        result["notes"] = str(course["notes"])
    if "outlines" in course and course["outlines"] is not None:
        canonical_outlines = [_canonicalize_outline(o) for o in course["outlines"]]
        canonical_outlines.sort(key=_outline_sort_key)
        result["outlines"] = canonical_outlines
    return result


def validate_course_bundle(bundle: Any) -> list[dict[str, Any]]:
    """驗證多座球場匯入 JSON，回傳正規化後的球場清單。錯誤訊息絕不含座標。"""
    if not isinstance(bundle, dict):
        raise CourseImportError("course bundle must be a JSON object")

    schema = _load_course_schema()
    validator = Draft202012Validator(schema)
    errors = sorted(validator.iter_errors(bundle), key=lambda e: list(e.absolute_path))
    if errors:
        summary = "; ".join(_sanitize_schema_error(e) for e in errors[:5])
        raise CourseImportError(summary)

    schema_version = str(bundle.get("schema_version", ""))
    if schema_version not in _VALID_SCHEMA_VERSIONS:
        raise CourseImportError("unsupported schema_version")

    seen_course_ids: set[str] = set()
    normalized_courses: list[dict[str, Any]] = []

    for idx, raw_course in enumerate(bundle["courses"]):
        cid = str(raw_course["course_id"]).strip()
        if not _COURSE_ID_RE.match(cid):
            raise CourseImportError(f"courses[{idx}].course_id has invalid format")
        if cid in seen_course_ids:
            raise CourseImportError(f"duplicate course_id '{cid}' in bundle")
        seen_course_ids.add(cid)

        if schema_version == "1.0" and "outlines" in raw_course:
            raise CourseImportError(f"course '{cid}' schema_version 1.0 must not include outlines")

        for field, max_len in (("name", 80), ("source", 200), ("attribution", 200)):
            val = str(raw_course[field]).strip()
            if not (1 <= len(val) <= max_len):
                raise CourseImportError(
                    f"course '{cid}' field '{field}' must be 1..{max_len} non-whitespace chars"
                )

        if raw_course["confidence"] not in _VALID_CONFIDENCES:
            raise CourseImportError(f"course '{cid}' has invalid confidence")

        hole_count = int(raw_course["hole_count"])
        raw_holes = raw_course["holes"]
        if len(raw_holes) != hole_count:
            raise CourseImportError(
                f"course '{cid}' hole_count ({hole_count}) does not match holes length ({len(raw_holes)})"
            )

        seen_holes: set[int] = set()
        for h_idx, hole in enumerate(raw_holes):
            h_num = int(hole["hole"])
            if h_num in seen_holes:
                raise CourseImportError(f"course '{cid}' has duplicate hole number {h_num}")
            seen_holes.add(h_num)

            route = hole["route"]
            for pt_idx, pt in enumerate(route):
                lat_v, lon_v = float(pt[0]), float(pt[1])
                if not (math.isfinite(lat_v) and math.isfinite(lon_v)):
                    raise CourseImportError(
                        f"course '{cid}' hole {h_num} route[{pt_idx}] contains non-finite coordinate"
                    )
                if not (-90.0 <= lat_v <= 90.0 and -180.0 <= lon_v <= 180.0):
                    raise CourseImportError(
                        f"course '{cid}' hole {h_num} route[{pt_idx}] coordinate out of WGS84 range"
                    )

            greens = hole["greens"]
            green_labels: list[str] = []
            for g_idx, g in enumerate(greens):
                lbl = str(g["label"])
                if lbl not in _VALID_GREEN_LABELS:
                    raise CourseImportError(
                        f"course '{cid}' hole {h_num} greens[{g_idx}] has invalid label"
                    )
                green_labels.append(lbl)
                glat, glon = float(g["lat"]), float(g["lon"])
                if not (math.isfinite(glat) and math.isfinite(glon)):
                    raise CourseImportError(
                        f"course '{cid}' hole {h_num} greens[{g_idx}] contains non-finite coordinate"
                    )
                if not (-90.0 <= glat <= 90.0 and -180.0 <= glon <= 180.0):
                    raise CourseImportError(
                        f"course '{cid}' hole {h_num} greens[{g_idx}] coordinate out of WGS84 range"
                    )
            if len(greens) == 2 and set(green_labels) != {"left", "right"}:
                raise CourseImportError(
                    f"course '{cid}' hole {h_num} with 2 greens must have labels 'left' and 'right'"
                )
            if len(greens) == 1 and green_labels[0] != "single":
                raise CourseImportError(
                    f"course '{cid}' hole {h_num} with 1 green must have label 'single'"
                )

            if "source" in hole and hole["source"] is not None:
                if not (1 <= len(str(hole["source"]).strip()) <= 200):
                    raise CourseImportError(f"course '{cid}' hole {h_num} source must be 1..200 chars")

        expected_sets = (
            {tuple(range(1, 10)), tuple(range(10, 19))}
            if hole_count == 9
            else {tuple(range(1, 19))}
        )
        if tuple(sorted(seen_holes)) not in expected_sets:
            raise CourseImportError(
                f"course '{cid}' hole numbers must be contiguous 1..9, 10..18, or 1..18"
            )

        routes_by_hole = {int(h["hole"]): h["route"] for h in raw_holes}
        if "outlines" in raw_course and raw_course["outlines"] is not None:
            raw_outlines = raw_course["outlines"]
            if not isinstance(raw_outlines, list) or len(raw_outlines) < 1:
                raise CourseImportError(f"course '{cid}' outlines must be a non-empty array")
            if len(raw_outlines) > MAX_OUTLINES_PER_COURSE:
                raise CourseImportError(
                    f"course '{cid}' outlines count ({len(raw_outlines)}) exceeds max {MAX_OUTLINES_PER_COURSE}"
                )
            per_hole_counts: dict[int, int] = {}
            for o_idx, shape in enumerate(raw_outlines):
                o_hole = int(shape["hole"])
                if o_hole not in seen_holes:
                    raise CourseImportError(
                        f"course '{cid}' outlines[{o_idx}] references non-existent hole {o_hole}"
                    )
                per_hole_counts[o_hole] = per_hole_counts.get(o_hole, 0) + 1
                if per_hole_counts[o_hole] > MAX_OUTLINES_PER_HOLE:
                    raise CourseImportError(
                        f"course '{cid}' hole {o_hole} outlines exceed max {MAX_OUTLINES_PER_HOLE}"
                    )

                o_kind = str(shape["kind"])
                if o_kind not in VALID_OUTLINE_KINDS:
                    raise CourseImportError(
                        f"course '{cid}' outlines[{o_idx}] has invalid kind"
                    )
                if not isinstance(shape["certain"], bool):
                    raise CourseImportError(
                        f"course '{cid}' outlines[{o_idx}] certain must be boolean"
                    )

                pts = shape["points"]
                min_pts = 2 if o_kind in LINE_OUTLINE_KINDS else 3
                if len(pts) < min_pts or len(pts) > MAX_OUTLINE_POINTS:
                    raise CourseImportError(
                        f"course '{cid}' hole {o_hole} outlines[{o_idx}] ({o_kind}) points count out of range"
                    )

                if "est_error_m" in shape and shape["est_error_m"] is not None:
                    ev = shape["est_error_m"]
                    if isinstance(ev, bool) or not math.isfinite(float(ev)) or not (0.0 <= float(ev) <= 500.0):
                        raise CourseImportError(
                            f"course '{cid}' hole {o_hole} outlines[{o_idx}] est_error_m out of range"
                        )
                if "width" in shape and shape["width"] is not None:
                    wv = shape["width"]
                    if isinstance(wv, bool) or not math.isfinite(float(wv)) or not (0.0 < float(wv) <= 50.0):
                        raise CourseImportError(
                            f"course '{cid}' hole {o_hole} outlines[{o_idx}] width out of range"
                        )

                hole_route = routes_by_hole[o_hole]
                distinct_pts: set[tuple[float, float]] = set()
                for pt_idx, pt in enumerate(pts):
                    lat_v, lon_v = float(pt[0]), float(pt[1])
                    if not (math.isfinite(lat_v) and math.isfinite(lon_v)):
                        raise CourseImportError(
                            f"course '{cid}' hole {o_hole} outlines[{o_idx}].points[{pt_idx}] non-finite"
                        )
                    if not (-90.0 <= lat_v <= 90.0 and -180.0 <= lon_v <= 180.0):
                        raise CourseImportError(
                            f"course '{cid}' hole {o_hole} outlines[{o_idx}].points[{pt_idx}] out of WGS84 range"
                        )
                    distinct_pts.add((lat_v, lon_v))
                    dist_m = _point_to_route_distance_m(lat_v, lon_v, hole_route)
                    if dist_m > MAX_OUTLINE_DISTANCE_FROM_ROUTE_M:
                        raise CourseImportError(
                            f"course '{cid}' hole {o_hole} outlines[{o_idx}] ({o_kind}) "
                            f"exceeds maximum allowed distance from hole route"
                        )

                if o_kind not in LINE_OUTLINE_KINDS and len(distinct_pts) < 3:
                    raise CourseImportError(
                        f"course '{cid}' hole {o_hole} outlines[{o_idx}] ({o_kind}) "
                        f"polygon requires at least 3 distinct vertices"
                    )

        canonical = _canonicalize_course(raw_course)
        try:
            parse_course_geometry(canonical)
        except ValueError as exc:
            raise CourseImportError(f"course '{cid}' geometry invalid ({exc})") from None

        normalized_courses.append(canonical)

    return normalized_courses


def load_and_validate_course_file(file_path: str | Path) -> list[dict[str, Any]]:
    path = Path(file_path)
    if not path.is_file():
        raise CourseImportError("course file does not exist")
    try:
        raw_text = path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError) as exc:
        raise CourseImportError(f"failed to read course file ({type(exc).__name__})") from None
    try:
        bundle = json.loads(raw_text, parse_constant=_reject_non_finite)
    except CourseImportError:
        raise
    except (json.JSONDecodeError, ValueError) as exc:
        raise CourseImportError(f"invalid JSON syntax ({exc.msg if hasattr(exc, 'msg') else type(exc).__name__})") from None
    return validate_course_bundle(bundle)


_LOCK_COURSE_SQL = text("SELECT pg_advisory_xact_lock(hashtextextended(:lock_key, 0))")

_LATEST_COURSE_REV_SQL = text(
    """
    SELECT
        id,
        name,
        hole_count,
        source,
        attribution,
        confidence,
        course_json,
        is_active
    FROM course_revisions
    WHERE course_id = :course_id
    ORDER BY id DESC
    LIMIT 1
    """
)

_INSERT_COURSE_REV_SQL = text(
    """
    INSERT INTO course_revisions (
        course_id,
        name,
        hole_count,
        source,
        attribution,
        confidence,
        course_json,
        is_active
    )
    VALUES (
        :course_id,
        :name,
        :hole_count,
        :source,
        :attribution,
        :confidence,
        CAST(:course_json AS JSONB),
        true
    )
    RETURNING id
    """
)


def course_exists_in_tx(conn: Connection, course_id: str) -> bool:
    return conn.execute(_LATEST_COURSE_REV_SQL, {"course_id": course_id}).first() is not None


def import_courses_in_tx(
    conn: Connection,
    courses: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """將已驗證球場寫入 course_revisions；內容相同時不重複新增。不自行 commit。"""
    results: list[dict[str, Any]] = []
    for course in courses:
        cid = course["course_id"]
        conn.execute(_LOCK_COURSE_SQL, {"lock_key": f"course_revision:{cid}"})
        latest = conn.execute(_LATEST_COURSE_REV_SQL, {"course_id": cid}).first()

        par_total = sum(int(h["par"]) for h in course["holes"])
        if latest is not None and bool(latest.is_active):
            existing_json = latest.course_json
            if isinstance(existing_json, str):
                existing_json = json.loads(existing_json)
            if (
                str(latest.name) == course["name"]
                and int(latest.hole_count) == int(course["hole_count"])
                and str(latest.source) == course["source"]
                and str(latest.attribution) == course["attribution"]
                and str(latest.confidence) == course["confidence"]
                and isinstance(existing_json, dict)
                and _canonicalize_course(existing_json) == course
            ):
                results.append(
                    {
                        "course_id": cid,
                        "hole_count": int(course["hole_count"]),
                        "par_total": par_total,
                        "status": "unchanged",
                        "revision_id": int(latest.id),
                    }
                )
                continue

        new_id = conn.execute(
            _INSERT_COURSE_REV_SQL,
            {
                "course_id": cid,
                "name": course["name"],
                "hole_count": int(course["hole_count"]),
                "source": course["source"],
                "attribution": course["attribution"],
                "confidence": course["confidence"],
                "course_json": json.dumps(course, ensure_ascii=False, separators=(",", ":")),
            },
        ).scalar_one()

        results.append(
            {
                "course_id": cid,
                "hole_count": int(course["hole_count"]),
                "par_total": par_total,
                "status": "inserted",
                "revision_id": int(new_id),
            }
        )
    return results


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="驗證並匯入符合 shared/course_schema.json 的球場 JSON 至 course_revisions。",
    )
    parser.add_argument("file", help="球場 JSON 檔案路徑")
    parser.add_argument(
        "--check-only",
        "--dry-run",
        dest="check_only",
        action="store_true",
        help="只驗證格式與幾何規則，不連線也不寫入資料庫",
    )
    args = parser.parse_args(argv)

    try:
        courses = load_and_validate_course_file(args.file)
    except CourseImportError as exc:
        print(f"VALIDATION_ERROR: {exc}", file=sys.stderr)
        return 1

    if args.check_only:
        for c in courses:
            par_total = sum(int(h["par"]) for h in c["holes"])
            outline_suffix = f" outlines={len(c['outlines'])}" if "outlines" in c else ""
            print(
                f"CHECK_OK course_id={c['course_id']} holes={c['hole_count']} "
                f"par_total={par_total} confidence={c['confidence']}{outline_suffix}"
            )
        return 0

    db_url = os.getenv("DATABASE_URL", "").strip()
    if not db_url:
        print("ERROR: DATABASE_URL is not set", file=sys.stderr)
        return 2

    target = make_url(db_url).set(drivername="postgresql+psycopg")
    engine = create_engine(target, connect_args={"connect_timeout": 5})
    try:
        with engine.connect() as conn:
            conn.exec_driver_sql("SET LOCAL statement_timeout = '15s'")
            results = import_courses_in_tx(conn, courses)
            conn.commit()
    except Exception as exc:
        print(f"DB_ERROR: {type(exc).__name__}", file=sys.stderr)
        return 3
    finally:
        engine.dispose()

    for r in results:
        print(
            f"IMPORT_{r['status'].upper()} course_id={r['course_id']} "
            f"holes={r['hole_count']} par_total={r['par_total']} revision_id={r['revision_id']}"
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
