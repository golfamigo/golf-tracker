"""Read-only contract, geometry, retirement, and link audit for Plan C (ME-1/ME-1a/ME-2).

Run with Python 3.10+ from the repository root:
    python -I cad/verify_me1.py
"""
import json
import math
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def rect_dist_to_circle(rx, ry, cx, cy, r):
    px = min(max(cx, rx[0]), rx[1])
    py = min(max(cy, ry[0]), ry[1])
    return math.hypot(px - cx, py - cy) - r


def rects_overlap(a, b, eps=1e-9):
    (ax0, ax1), (ay0, ay1) = a
    (bx0, bx1), (by0, by1) = b
    return (min(ax1, bx1) - max(ax0, bx0) > eps) and (min(ay1, by1) - max(ay0, by0) > eps)


def rect_min_gap(a, b):
    (ax0, ax1), (ay0, ay1) = a
    (bx0, bx1), (by0, by1) = b
    dx = max(0.0, max(ax0 - bx1, bx0 - ax1))
    dy = max(0.0, max(ay0 - by1, by0 - ay1))
    return math.hypot(dx, dy)


def main():
    # 1. CI contract check (mirrors .github/workflows/checks.yml)
    for name in ("event_schema", "api_contract", "health_schema", "hardware_pins", "enclosure_dims"):
        p = ROOT / "shared" / f"{name}.json"
        obj = json.loads(p.read_text(encoding="utf8"))
        assert isinstance(obj, dict), f"{name} not dict"
    print("[PASS] All 5 shared/*.json parse as valid JSON objects")

    d = json.loads((ROOT / "shared/enclosure_dims.json").read_text(encoding="utf8"))

    # 2. Core metadata & arithmetic invariants (v2.1.0 Plan C; outer & hardware fields unchanged from 2.0.0)
    assert d["version"] == "2.1.0"
    assert d["status"] == "rev1-c-me2-draft"
    assert d["variant"] == "C"
    assert d["units"] == "mm"
    assert d["data_basis"] == "datasheet_estimate"
    assert d["t9_gate"] == "required_untested"

    w = d["wall"]
    outer, cav, clr, pcb, clip = d["outer"], d["cavity"], d["clearance"], d["pcb"], d["clip"]
    assert outer["width"] == outer["x_bounds"][1] - outer["x_bounds"][0] == 50.0
    assert outer["length"] == outer["y_bounds"][1] - outer["y_bounds"][0] == 85.0
    assert outer["thickness"] == outer["z_bounds"][1] - outer["z_bounds"][0] == 24.0
    assert cav["width"] == cav["x_bounds"][1] - cav["x_bounds"][0] == 46.0
    assert cav["length"] == cav["y_bounds"][1] - cav["y_bounds"][0] == 81.0
    assert cav["height"] == cav["z_bounds"][1] - cav["z_bounds"][0] == 20.0
    assert outer["width"] == cav["width"] + 2 * w
    assert outer["length"] == cav["length"] + 2 * w
    assert outer["thickness"] == cav["height"] + 2 * w
    assert d["corner_radius"]["inner"] == d["corner_radius"]["outer"] - w == 2.0

    wifi = d["wifi_keepout"]
    overhang = wifi["antenna_overhang"]
    assert cav["width"] == clr["left"] + pcb["width"] + clr["right"]
    assert cav["length"] == clr["top"] + pcb["length"] + overhang["overhang_nominal"] + clr["tail_from_antenna_nominal_tip"]
    assert clip["total_thickness_with_clip_est"] == outer["thickness"] + clip["protrusion_est"] == 30.0
    assert clip["z_extreme_est"] == outer["z_bounds"][0] - clip["protrusion_est"] == -21.5
    assert pcb["net_area_mm2_est"] == pcb["length"] * pcb["width"] - pcb["top_cutout"]["width"] * pcb["top_cutout"]["depth"] == 2864.0

    # Corner clearance check: inner wall R=2 at (1,1), PCB outer corner R=1.5 at (1.5,1.5)
    r_in, r_pcb = d["corner_radius"]["inner"], pcb["corner_radius_min"]
    pcb_corner_pt = (r_pcb - r_pcb / math.sqrt(2), r_pcb - r_pcb / math.sqrt(2))
    radial_clear = r_in - math.hypot(pcb_corner_pt[0] - 1.0, pcb_corner_pt[1] - 1.0)
    assert radial_clear > 1.2, f"corner clearance too small: {radial_clear}"

    # NFC & Z-stack invariants
    nfc = d["nfc"]
    wt = nfc["window_thickness"]
    assert math.isclose(wt["nominal"] + wt["tolerance_and_finish_max"], wt["finished_max"])
    assert wt["finished_max"] <= 1.5
    front_nfc_stack = nfc["under_window_component_height_max"] + nfc["assembly_gap_min"] + nfc["coil_and_adhesive_thickness_budget"]
    assert math.isclose(front_nfc_stack, 4.9) and front_nfc_stack < cav["z_bounds"][1]

    bat = d["battery_envelope"]
    back_stack = (
        pcb["thickness_max"]
        + bat["adhesion_and_isolation_thickness"]
        + bat["pack_max_est"]["thickness"]
        + bat["swelling_allowance_est"]
        + bat["probe_insulation_gap_budget"]
    )
    assert math.isclose(back_stack, 12.4) and back_stack < abs(cav["z_bounds"][0])

    # Wi-Fi inner-wall nominal clearances
    wc = wifi["clearances_to_inner_wall"]
    assert wc["left_neg_x"]["nominal"] == overhang["x"][0] - cav["x_bounds"][0] == 14.0
    assert wc["right_pos_x"]["nominal"] == cav["x_bounds"][1] - overhang["x"][1] == 14.0
    assert wc["tail_pos_y"]["nominal"] == cav["y_bounds"][1] - overhang["y_nominal"][1] == 6.0
    assert wc["upper_neg_y_to_cutoff"]["nominal"] == overhang["y_nominal"][0] - wifi["non_wifi_y_max"] == 16.0
    assert wc["front_pos_z"]["nominal"] == cav["z_bounds"][1] - overhang["z"][1] == 5.5
    assert wc["back_neg_z"]["nominal"] == overhang["z"][0] - cav["z_bounds"][0] == 13.5
    print(f"[PASS] All X/Y/Z arithmetic, Z-stack (front={front_nfc_stack:.1f}, back={back_stack:.1f}), and corner clearance ({radial_clear:.3f} mm) verified")

    # 3. HW-3 specific revision checks (HW3-01, HW3-02, HW3-03 — preserved verbatim in 2.1.0)
    iface = d["interfaces"]
    j2 = iface["battery_connector"]
    assert j2["proposed_y"] == [38.0, 48.0] and (j2["proposed_y"][1] - j2["proposed_y"][0]) == 10.0
    assert j2["extraction_clear_y"] == [39.0, 47.0] and (j2["extraction_clear_y"][1] - j2["extraction_clear_y"][0]) == 8.0
    assert j2["height_max"] == 5.8
    assert j2["wire_pass_notch_proposed"]["y"][1] <= bat["window_y"][1]

    sw1 = iface["power_key"]
    assert sw1["x"] == [0.0, 5.0] and sw1["y"] == [29.5, 38.0]
    assert sw1["mounting_type"] == "side_actuated_smd"
    assert sw1["travel_min"] >= 0.25 and sw1["operating_force_nominal_n"] == 1.6

    gnss = d["gnss_pocket"]
    assert gnss["coax_routing"]["primary_path"] == "front_pos_z_direct_from_top_cutout_to_j5"
    assert gnss["coax_routing"]["prohibit_crossing_1mm_side_gap"] is True
    assert gnss["coax_channel_back"]["purpose"] == "slack_storage_only"
    assert gnss["coax_channel_back"]["prohibit_crossing_1mm_side_gap"] is True
    assert gnss["coax_routing"]["coax_od_max"] > clr["left"]
    print("[PASS] HW3-01, HW3-02, HW3-03 hardware-signed constraints preserved verbatim in v2.1.0")

    # 4. 2D Front-side non-overlap & NFC circle clearance audit
    front_zones = {
        "gnss_cutout": (pcb["top_cutout"]["x"], pcb["top_cutout"]["y"]),
        "J1_usb_c": (iface["usb_c"]["x"], iface["usb_c"]["y"]),
        "BZ1_buzzer": (iface["buzzer"]["x"], iface["buzzer"]["y"]),
        "J2_body": (j2["proposed_x"], j2["proposed_y"]),
        "J2_extract": (j2["extraction_clear_x"], j2["extraction_clear_y"]),
        "J2_notch": (j2["wire_pass_notch_proposed"]["x"], j2["wire_pass_notch_proposed"]["y"]),
        "SW1_key": (sw1["x"], sw1["y"]),
        "J5_coax": (iface["gnss_coax"]["x"], iface["gnss_coax"]["y"]),
        "J4_nfc_pads": (iface["nfc_coil_pads"]["proposed_x"], iface["nfc_coil_pads"]["proposed_y"]),
        "U7_body": (wifi["module_body_on_pcb"]["x"], wifi["module_body_on_pcb"]["y"]),
    }
    names = list(front_zones.keys())
    for i in range(len(names)):
        for j in range(i + 1, len(names)):
            a, b = names[i], names[j]
            assert not rects_overlap(front_zones[a], front_zones[b]), f"OVERLAP: {a} vs {b}"

    sw1_to_j2_ext = rect_min_gap(front_zones["SW1_key"], front_zones["J2_extract"])
    j2_to_u7 = rect_min_gap(front_zones["J2_body"], front_zones["U7_body"])
    j2_to_j4 = rect_min_gap(front_zones["J2_body"], front_zones["J4_nfc_pads"])
    assert sw1_to_j2_ext >= 1.0 and j2_to_u7 >= 0.5 and j2_to_j4 >= 1.0

    cx, cy, r = nfc["center"]["x"], nfc["center"]["y"], nfc["keepout_radius"]
    for name, (rx, ry) in front_zones.items():
        dist = rect_dist_to_circle(rx, ry, cx, cy, r)
        assert dist >= 1.0, f"NFC R=13 clearance < 1.0 mm for {name}: {dist:.3f} mm"
    assert iface["usb_c"]["back_anchor_x_min"] >= bat["window_x"][1]
    print("[PASS] Zero pairwise 2D overlap among all front zones and >= 1.0 mm clearance to NFC R=13")

    # 5. ME-2 enclosure_features SSOT arithmetic invariants
    ef = d["enclosure_features"]
    assert ef["split_plane_z"] < pcb["z_bounds_max_tol"][0]
    es = ef["edge_support"]
    assert es["inward_bearing_width"] < pcb["mounting"]["edge_support_keepout_width"]
    assert all(seg[1] <= wifi["non_wifi_y_max"] for seg in es["left_segments_y"] + es["right_segments_y"])
    assert ef["nfc_tactile_groove"]["inner_radius"] > nfc["keepout_radius"]
    gc = ef["gnss_cradle"]
    cradle_span_x = 2.0 * (gc["pcb_cutout_gap"] + gc["wall_thickness"] + gc["end_clearance"]) + gnss["antenna_body_check_xyz"][0]
    assert math.isclose(cradle_span_x, pcb["top_cutout"]["width"], abs_tol=1e-6)
    sk = ef["side_key"]
    pre_gap = sk["switch_face_x_ref"] - sk["button_nib_x_tip"]
    assert pre_gap > 0.0 and sk["actuation_stroke"] >= sw1["travel_min"]
    assert sk["button_flange_x_inner"] + pre_gap + sk["actuation_stroke"] < pcb["x_bounds"][0]
    bf = ef["battery_fences"]
    deepest_back_smd_z = -(pcb["thickness_max"] + d["z_height_limits"]["back_neg_z_from_pcb_bottom"]["right_strip_and_top_ears_hard_max"])
    assert bf["top_z"] < deepest_back_smd_z
    bc = ef["belt_clip"]
    assert bc["y_bounds"][1] <= clip["y_max"]
    assert outer["x_bounds"][0] + bc["side_pillar_width_x"] < bat["window_x"][0]
    assert outer["x_bounds"][1] - bc["side_pillar_width_x"] > bat["window_x"][1]
    print("[PASS] ME-2 enclosure_features SSOT invariants verified")

    # 6. Legacy v1 reader rejection + explicit retirement of Scope A scripts & artifacts
    hello_err = None
    try:
        _ = d["units"] == "mm" and 0 < d["nfc_face"] <= 1.5
    except Exception as exc:
        hello_err = f"{type(exc).__name__}: {exc}"
    assert hello_err is not None

    encl_err = None
    try:
        _ = d["pcb"]["length"] + 2 * d["clearance"]
    except Exception as exc:
        encl_err = f"{type(exc).__name__}: {exc}"
    assert encl_err is not None

    for legacy in (ROOT / "cad/hello.py", ROOT / "cad/src/hello_enclosure.py"):
        proc = subprocess.run([sys.executable, "-I", str(legacy)], capture_output=True, text=True)
        assert proc.returncode != 0 and "[RETIRED]" in (proc.stderr + proc.stdout), (
            f"Legacy script did not fail with retirement notice: {legacy}"
        )
    for obsolete in (ROOT / "cad/output/test_box.step", ROOT / "cad/output/test_box.stl"):
        assert not obsolete.exists(), f"Obsolete v1 CAD output still exists: {obsolete}"
    expected_outputs = (
        "enclosure_c_upper.step",
        "enclosure_c_upper.stl",
        "enclosure_c_lower.step",
        "enclosure_c_lower.stl",
        "enclosure_c_button.step",
        "enclosure_c_button.stl",
        "enclosure_c_assembly.step",
    )
    for fname in expected_outputs:
        p = ROOT / "cad/output" / fname
        assert p.exists() and p.stat().st_size > 0, f"Missing or empty Plan C CAD output: {p}"
    print(f"[PASS] Legacy v1 scripts retired & reject fallback; {len(expected_outputs)} Plan C STEP/STL outputs present")

    # 7. Relative markdown links & zero local/private paths across cad/*.md and cad Python scripts
    md_files = [
        ROOT / "cad/README.md",
        ROOT / "cad/CR-ENCLOSURE.md",
        ROOT / "cad/ME-1-LAYOUT-BOUNDARIES.md",
        ROOT / "cad/ME-2-INTERFERENCE.md",
        ROOT / "cad/HANDOFF.md",
    ]
    py_files = [
        ROOT / "cad/hello.py",
        ROOT / "cad/src/hello_enclosure.py",
        ROOT / "cad/src/enclosure_c.py",
        ROOT / "cad/check_interference.py",
    ]
    link_re = re.compile(r"\[[^\]]+\]\(([^)]+)\)")
    priv_re = re.compile(r"(?i)(?:[A-Z]:\\|/Users/|[A-Z]:/Users/)")
    for md in md_files:
        text = md.read_text(encoding="utf8")
        assert not priv_re.search(text), f"Private/local path found in {md.name}"
        for target in link_re.findall(text):
            if target.startswith(("http://", "https://", "#")):
                continue
            rel = target.split("#", 1)[0]
            resolved = (md.parent / rel).resolve()
            assert resolved.exists(), f"Broken link in {md.name}: {target} -> {resolved}"
    for py in py_files:
        text = py.read_text(encoding="utf8")
        assert not priv_re.search(text), f"Private/local path found in {py.name}"
    print("[PASS] All relative links valid and zero local/private paths across cad/ docs & scripts")


if __name__ == "__main__":
    main()
