"""將現有 v1.0 球場 JSON 與 GeoJSON 球道外框合併轉為 course_schema v1.1 JSON。

設計與安全護欄：
- 程式內不含任何真實球場座標。
- 讀取來源檔案一律唯讀；輸出檔須指定在版本庫之外。
- GeoJSON 座標為 [經度, 緯度]，轉換後一律轉為 [緯度, 經度]（與 route 相同）。
- 保留原檔所有洞號、標準桿、路線與果嶺，完全不改動，只允許 schema_version、來源標示與 outlines 異動。
- 寫入前強制通過 import_courses.validate_course_bundle() 驗證；所有訊息與日誌絕不印出座標。
"""

from __future__ import annotations

import argparse
import copy
import hashlib
import json
from pathlib import Path
import sys
from typing import Any

from import_courses import (
    CourseImportError,
    LINE_OUTLINE_KINDS,
    VALID_OUTLINE_KINDS,
    validate_course_bundle,
)

PHOTO2_ATTRIBUTION = "內政部國土測繪中心 PHOTO2"


def _convert_geojson_feature(feat: dict[str, Any], idx: int) -> dict[str, Any]:
    if not isinstance(feat, dict) or feat.get("type") != "Feature":
        raise CourseImportError(f"GeoJSON features[{idx}] is not a valid Feature")
    props = feat.get("properties")
    geom = feat.get("geometry")
    if not isinstance(props, dict) or not isinstance(geom, dict):
        raise CourseImportError(f"GeoJSON features[{idx}] missing properties or geometry")

    if "hole" not in props or "kind" not in props or "certain" not in props:
        raise CourseImportError(f"GeoJSON features[{idx}] missing required properties (hole/kind/certain)")

    hole_raw = props["hole"]
    if isinstance(hole_raw, bool) or not isinstance(hole_raw, int):
        raise CourseImportError(f"GeoJSON features[{idx}].properties.hole must be integer")
    kind = str(props["kind"])
    if kind not in VALID_OUTLINE_KINDS:
        raise CourseImportError(f"GeoJSON features[{idx}] has unsupported kind '{kind}'")
    certain = props["certain"]
    if not isinstance(certain, bool):
        raise CourseImportError(f"GeoJSON features[{idx}].properties.certain must be boolean")

    geom_type = geom.get("type")
    coords = geom.get("coordinates")
    is_line = kind in LINE_OUTLINE_KINDS

    if is_line:
        if geom_type != "LineString" or not isinstance(coords, list):
            raise CourseImportError(
                f"GeoJSON features[{idx}] kind '{kind}' requires LineString geometry"
            )
        raw_ring = coords
    else:
        if geom_type != "Polygon" or not isinstance(coords, list) or not coords or not isinstance(coords[0], list):
            raise CourseImportError(
                f"GeoJSON features[{idx}] kind '{kind}' requires Polygon geometry"
            )
        raw_ring = coords[0]

    points: list[list[float]] = []
    for pt_idx, pt in enumerate(raw_ring):
        if not isinstance(pt, (list, tuple)) or len(pt) < 2:
            raise CourseImportError(f"GeoJSON features[{idx}] coordinate[{pt_idx}] invalid")
        # GeoJSON 為 [lon, lat]，合約 v1.1 一律使用 [lat, lon]
        lon_v = float(pt[0])
        lat_v = float(pt[1])
        points.append([lat_v, lon_v])

    # 移除 Polygon 封閉重複尾點（若與首點相同且移除後仍至少 3 點）
    if not is_line and len(points) > 3 and points[0] == points[-1]:
        points = points[:-1]

    outline: dict[str, Any] = {
        "hole": hole_raw,
        "kind": kind,
        "certain": certain,
        "points": points,
    }
    if "est_error_m" in props and props["est_error_m"] is not None:
        outline["est_error_m"] = float(props["est_error_m"])
    if "width" in props and props["width"] is not None:
        outline["width"] = float(props["width"])
    return outline


def build_course_map_bundle(
    course_bundle: dict[str, Any],
    outlines_geojson: dict[str, Any],
    *,
    course_id: str | None = None,
    attribution: str | None = None,
    source: str | None = None,
) -> dict[str, Any]:
    """將 v1.0 球場 bundle 與 GeoJSON 外框合併產出已通過驗證的 v1.1 bundle。"""
    if not isinstance(course_bundle, dict) or not isinstance(course_bundle.get("courses"), list):
        raise CourseImportError("input course bundle must be a JSON object with 'courses' array")
    if not isinstance(outlines_geojson, dict) or outlines_geojson.get("type") != "FeatureCollection":
        raise CourseImportError("outlines input must be a GeoJSON FeatureCollection")
    features = outlines_geojson.get("features")
    if not isinstance(features, list) or not features:
        raise CourseImportError("outlines GeoJSON contains no features")

    courses = course_bundle["courses"]
    if course_id is not None:
        matched = [c for c in courses if isinstance(c, dict) and c.get("course_id") == course_id]
        if len(matched) != 1:
            raise CourseImportError(f"course_id '{course_id}' not uniquely found in input bundle")
        base_course = copy.deepcopy(matched[0])
    else:
        if len(courses) != 1:
            raise CourseImportError("input bundle has multiple courses; specify --course-id")
        base_course = copy.deepcopy(courses[0])

    original_holes_snapshot = copy.deepcopy(base_course["holes"])
    outlines = [_convert_geojson_feature(feat, i) for i, feat in enumerate(features)]

    if attribution is not None:
        base_course["attribution"] = attribution.strip()
    else:
        existing_attr = str(base_course.get("attribution", "")).strip()
        if PHOTO2_ATTRIBUTION not in existing_attr:
            base_course["attribution"] = (
                f"{existing_attr}；{PHOTO2_ATTRIBUTION}" if existing_attr else PHOTO2_ATTRIBUTION
            )

    if source is not None:
        base_course["source"] = source.strip()

    base_course["outlines"] = outlines

    # 確保原有洞號、標準桿、路線與果嶺完全未被更動
    if base_course["holes"] != original_holes_snapshot:
        raise CourseImportError("internal error: hole data unexpectedly mutated during conversion")

    output_bundle: dict[str, Any] = {
        "schema_version": "1.1",
        "courses": [base_course],
    }

    # 寫出前先走完整 v1.1 Schema 與語意驗證（絕不含座標）
    validate_course_bundle(output_bundle)
    return output_bundle


def verify_course_map_invariants(
    original_bundle: dict[str, Any],
    converted_bundle: dict[str, Any],
    *,
    expected_outlines: int | None = None,
) -> dict[str, Any]:
    """核對轉換前後洞號、標準桿、路線與果嶺完全相同，只允許 schema_version、來源標示與 outlines 不同。"""
    assert converted_bundle.get("schema_version") == "1.1"
    orig_c = original_bundle["courses"][0]
    conv_c = converted_bundle["courses"][0]

    for key in ("course_id", "name", "hole_count", "confidence"):
        assert orig_c.get(key) == conv_c.get(key), f"mismatch on course field '{key}'"
    assert orig_c.get("notes") == conv_c.get("notes"), "mismatch on course notes"

    allowed_diff_keys = {"source", "attribution", "outlines"}
    all_keys = set(orig_c.keys()) | set(conv_c.keys())
    for key in all_keys - allowed_diff_keys:
        assert orig_c.get(key) == conv_c.get(key), f"unexpected diff on course field '{key}'"

    orig_holes = sorted(orig_c["holes"], key=lambda h: int(h["hole"]))
    conv_holes = sorted(conv_c["holes"], key=lambda h: int(h["hole"]))
    assert len(orig_holes) == len(conv_holes), "hole count mismatch"
    for oh, ch in zip(orig_holes, conv_holes):
        for hkey in ("hole", "par", "route", "greens"):
            assert oh[hkey] == ch[hkey], f"hole {oh['hole']} field '{hkey}' changed"

    outlines = conv_c.get("outlines") or []
    if expected_outlines is not None:
        assert len(outlines) == expected_outlines, (
            f"outline count mismatch: got {len(outlines)}, expected {expected_outlines}"
        )

    return {
        "course_id": conv_c["course_id"],
        "hole_count": int(conv_c["hole_count"]),
        "par_total": sum(int(h["par"]) for h in conv_holes),
        "outline_count": len(outlines),
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="合併 v1.0 球場 JSON 與 GeoJSON 外框為 course_schema v1.1 JSON（輸出至版本庫外）。",
    )
    parser.add_argument("--course", required=True, help="現有 v1.0 球場 JSON 路徑（唯讀）")
    parser.add_argument("--outlines", required=True, help="GeoJSON 外框路徑（唯讀，座標為 [lon, lat]）")
    parser.add_argument("--output", required=True, help="輸出 v1.1 JSON 路徑（版本庫外）")
    parser.add_argument("--course-id", default=None, help="當輸入含多座球場時指定 course_id")
    parser.add_argument("--attribution", default=None, help="覆寫球場 attribution 文字")
    parser.add_argument("--source", default=None, help="覆寫球場 source 文字")
    args = parser.parse_args(argv)

    course_path = Path(args.course)
    outlines_path = Path(args.outlines)
    output_path = Path(args.output)

    try:
        orig_bundle = json.loads(course_path.read_text(encoding="utf-8"))
        outlines_geo = json.loads(outlines_path.read_text(encoding="utf-8"))
        result_bundle = build_course_map_bundle(
            orig_bundle,
            outlines_geo,
            course_id=args.course_id,
            attribution=args.attribution,
            source=args.source,
        )
        summary = verify_course_map_invariants(orig_bundle, result_bundle)
    except (OSError, json.JSONDecodeError, CourseImportError, AssertionError, ValueError) as exc:
        print(f"CONVERT_ERROR: {exc}", file=sys.stderr)
        return 1

    output_path.parent.mkdir(parents=True, exist_ok=True)
    serialized = json.dumps(result_bundle, ensure_ascii=False, indent=2) + "\n"
    output_path.write_text(serialized, encoding="utf-8")
    digest = hashlib.sha256(output_path.read_bytes()).hexdigest()

    print(
        f"CONVERT_OK course_id={summary['course_id']} holes={summary['hole_count']} "
        f"par_total={summary['par_total']} outlines={summary['outline_count']} sha256={digest}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
