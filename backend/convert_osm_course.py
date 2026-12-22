"""將 osm-hole-test（唯讀）球場資料轉換為 shared/course_schema.json v1.0 匯入檔。

安全與隱私護欄：
- 嚴格唯讀來源目錄（不修改 osm-hole-test 內任何檔案）。
- 嚴禁將轉換結果寫入公開版本庫內（自動檢查並拒絕輸出至版本庫路徑）。
- 標準輸出與錯誤訊息絕不印出任何經緯度座標，僅回報 course_id、洞數、標準桿總和與驗證結果。
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import sys
from typing import Any

from import_courses import CourseImportError, validate_course_bundle

REPO_ROOT = Path(__file__).resolve().parents[1]


def _is_inside_repo(output_path: Path) -> bool:
    try:
        output_path.resolve().relative_to(REPO_ROOT.resolve())
        return True
    except ValueError:
        return False


def convert_osm_hole_test_dir(
    input_dir: str | Path,
    *,
    course_id: str = "yangsheng-18",
    course_name: str = "揚昇高爾夫鄉村俱樂部",
) -> dict[str, Any]:
    src = Path(input_dir)
    holes_path = src / "data" / "holes.json"
    greens_path = src / "data" / "greens.json"
    if not holes_path.is_file():
        raise CourseImportError("source holes.json not found")
    if not greens_path.is_file():
        raise CourseImportError("source greens.json not found")

    holes_doc = json.loads(holes_path.read_text(encoding="utf-8"))
    greens_doc = json.loads(greens_path.read_text(encoding="utf-8"))

    origin = holes_doc["origin"]
    k_xy = holes_doc["k"]
    la0, lo0 = float(origin[0]), float(origin[1])
    kx, ky = float(k_xy[0]), float(k_xy[1])

    source_desc = "OpenStreetMap 路線（ODbL）＋內政部國土測繪中心 PHOTO2（2024）人工判讀雙果嶺"
    attribution = "© OpenStreetMap 貢獻者"

    converted_holes: list[dict[str, Any]] = []
    for raw_hole in sorted(holes_doc["holes"], key=lambda h: int(h["hole"])):
        h_num = int(raw_hole["hole"])
        par = int(raw_hole["par"])
        route = [
            [round(float(pt[0]), 6), round(float(pt[1]), 6)]
            for pt in raw_hole["route_latlon"]
        ]
        g_entry = greens_doc.get(str(h_num)) or greens_doc.get(h_num)
        if not isinstance(g_entry, dict) or not g_entry:
            raise CourseImportError(f"missing greens entry for hole {h_num}")

        greens_list: list[dict[str, Any]] = []
        for label in ("left", "right", "single"):
            if label in g_entry:
                gx, gy = float(g_entry[label][0]), float(g_entry[label][1])
                glat = round(la0 + gy / ky, 6)
                glon = round(lo0 + gx / kx, 6)
                greens_list.append(
                    {
                        "label": label,
                        "lat": glat,
                        "lon": glon,
                        "source": "內政部國土測繪中心 PHOTO2（2024）人工判讀",
                        "confidence": "medium",
                    }
                )
        if not greens_list:
            raise CourseImportError(f"hole {h_num} has no valid green labels")

        hole_source = f"OSM way {raw_hole.get('way', 'unknown')}"
        edited = str(raw_hole.get("edited", "")).strip()
        if edited:
            hole_source = f"{hole_source} (edited {edited})"

        converted_holes.append(
            {
                "hole": h_num,
                "par": par,
                "route": route,
                "greens": greens_list,
                "source": hole_source,
                "confidence": "medium",
            }
        )

    bundle = {
        "schema_version": "1.0",
        "courses": [
            {
                "course_id": course_id,
                "name": course_name,
                "hole_count": len(converted_holes),
                "source": source_desc,
                "attribution": attribution,
                "confidence": "medium",
                "holes": converted_holes,
            }
        ],
    }
    # 立即以 course_schema 驗證，確保格式完全合法（絕不印出座標）
    validate_course_bundle(bundle)
    return bundle


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="將 osm-hole-test（唯讀）球場資料轉成 course_schema v1.0 格式並輸出至版本庫外。",
    )
    parser.add_argument(
        "--input-dir",
        required=True,
        help="唯讀來源目錄（例如 E:\\gitHub\\GOLF\\osm-hole-test）",
    )
    parser.add_argument(
        "--output",
        required=True,
        help="輸出 JSON 路徑（必須位於公開版本庫之外）",
    )
    parser.add_argument(
        "--course-id",
        default="yangsheng-18",
        help="輸出球場 course_id（預設 yangsheng-18）",
    )
    parser.add_argument(
        "--course-name",
        default="揚昇高爾夫鄉村俱樂部",
        help="輸出球場顯示名稱",
    )
    args = parser.parse_args(argv)

    out_path = Path(args.output)
    if _is_inside_repo(out_path):
        print("ERROR: output path must be outside the public git repository", file=sys.stderr)
        return 2

    try:
        bundle = convert_osm_hole_test_dir(
            args.input_dir,
            course_id=args.course_id,
            course_name=args.course_name,
        )
    except CourseImportError as exc:
        print(f"CONVERT_ERROR: {exc}", file=sys.stderr)
        return 1

    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(
        json.dumps(bundle, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )

    c = bundle["courses"][0]
    par_total = sum(int(h["par"]) for h in c["holes"])
    print(
        f"CONVERT_OK course_id={c['course_id']} holes={c['hole_count']} "
        f"par_total={par_total} validation=PASS"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
