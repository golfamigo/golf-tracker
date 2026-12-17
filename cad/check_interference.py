"""Full 3D worst-case enclosure interference & probe accessibility audit (ME-2).

Reads all enclosure dimensions from ``shared/enclosure_dims.json`` (v2.1.x),
loads exported Plan C STEP solids from ``cad/output/`` and G3 board solids
from ``hardware/G3/ME2-envelope.step``, applies worst-case PCB thickness
(1.8 mm) and back-side component shift (-0.20 mm), audits all mechanical
interfaces, probes, coax bend radius, and executes a mandatory fault-injection
test confirming that an intentional collision is detected and rejected.

Coordinate convention (per ``hardware/G3/README.md``):
- STEP right-handed ``(X, Y, Z)`` <-> contract ``(x, -y, z)``.

Run from the repository root:
    cad/.venv/Scripts/python.exe cad/check_interference.py
"""
from __future__ import annotations

import csv
import math
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from build123d import (
    Circle,
    Edge,
    Part,
    Plane,
    Pos,
    Solid,
    Vector,
    Wire,
    import_step,
    sweep,
)

REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT / "cad" / "src"))

from enclosure_c import (  # noqa: E402
    OUTPUT_DIR,
    box_contract,
    cyl_contract,
    load_enclosure_dims,
)

G3_DIR = REPO_ROOT / "hardware" / "G3"
G3_STEP = G3_DIR / "ME2-envelope.step"
G3_ENV_CSV = G3_DIR / "envelopes.csv"
G3_CPL_CSV = G3_DIR / "CPL.csv"
G3_PROBE_CSV = G3_DIR / "probe.csv"


@dataclass
class NamedSolid:
    name: str
    solid: Solid
    side: str  # "pcb", "front", "back"
    bb_min: tuple[float, float, float]
    bb_max: tuple[float, float, float]


@dataclass
class CheckResult:
    item: str
    target: str
    min_clearance_mm: float
    intersect_vol_mm3: float
    requirement: str
    status: str
    note: str


def bbox_tuple(shape: Any) -> tuple[tuple[float, float, float], tuple[float, float, float]]:
    bb = shape.bounding_box()
    return (bb.min.X, bb.min.Y, bb.min.Z), (bb.max.X, bb.max.Y, bb.max.Z)


def aabb_distance(
    a_min: tuple[float, float, float],
    a_max: tuple[float, float, float],
    b_min: tuple[float, float, float],
    b_max: tuple[float, float, float],
) -> float:
    dx = max(0.0, a_min[0] - b_max[0], b_min[0] - a_max[0])
    dy = max(0.0, a_min[1] - b_max[1], b_min[1] - a_max[1])
    dz = max(0.0, a_min[2] - b_max[2], b_min[2] - a_max[2])
    return math.sqrt(dx * dx + dy * dy + dz * dz)


def pair_clearance(shape_a: Any, shape_b: Any) -> tuple[float, float]:
    """Return exact (min_distance_mm, intersect_volume_mm3) for two BREP shapes."""
    a_min, a_max = bbox_tuple(shape_a)
    b_min, b_max = bbox_tuple(shape_b)
    lb = aabb_distance(a_min, a_max, b_min, b_max)
    dist = float(shape_a.distance(shape_b))
    if lb <= 1e-4 or dist <= 1e-3:
        inter = shape_a & shape_b
        vol = float(inter.volume) if inter is not None else 0.0
    else:
        vol = 0.0
    return dist, vol


def min_clearance_against_list(
    probe_shape: Any, solids: list[NamedSolid], exclude_names: set[str] | None = None
) -> tuple[float, float, str]:
    """Exact branch-and-bound minimum BREP distance & max intersection volume vs solids."""
    excl = exclude_names or set()
    p_min, p_max = bbox_tuple(probe_shape)
    candidates: list[tuple[float, NamedSolid]] = []
    for ns in solids:
        if ns.name in excl:
            continue
        lb = aabb_distance(p_min, p_max, ns.bb_min, ns.bb_max)
        candidates.append((lb, ns))
    candidates.sort(key=lambda item: item[0])

    best_dist = float("inf")
    best_name = "none"
    total_vol = 0.0
    worst_vol_name = ""

    for lb, ns in candidates:
        if lb > best_dist + 1e-6 and lb > 1e-4:
            break
        dist = float(probe_shape.distance(ns.solid))
        if lb <= 1e-4 or dist <= 1e-3:
            inter = probe_shape & ns.solid
            vol = float(inter.volume) if inter is not None else 0.0
            if vol > 1e-6:
                total_vol += vol
                if not worst_vol_name:
                    worst_vol_name = ns.name
        if dist < best_dist:
            best_dist = dist
            best_name = ns.name

    return best_dist, total_vol, worst_vol_name or best_name


def load_g3_catalog() -> list[tuple[str, str, tuple[float, float, float, float, float]]]:
    """Load (ref, layer, (xmin, xmax, ymin_step, ymax_step, height)) from CPL + envelopes."""
    cpl: dict[str, tuple[float, float, str]] = {}
    with G3_CPL_CSV.open(encoding="utf-8-sig", newline="") as f:
        for row in csv.DictReader(f):
            mx = float(row["Mid X"].replace("mm", "").strip())
            my = float(row["Mid Y"].replace("mm", "").strip())
            cpl[row["Designator"].strip()] = (mx, my, row["Layer"].strip())

    catalog: list[tuple[str, str, tuple[float, float, float, float, float]]] = []
    with G3_ENV_CSV.open(encoding="utf-8-sig", newline="") as f:
        for row in csv.DictReader(f):
            ref = row["Ref"].strip()
            h = float(row["Height"])
            if h <= 0.0 or ref not in cpl:
                continue
            mx, my_step, layer = cpl[ref]
            cy_contract = -my_step
            xmin = mx + float(row["LeftRel"])
            xmax = mx + float(row["RightRel"])
            cy_min = cy_contract + float(row["TopRel"])
            cy_max = cy_contract + float(row["BottomRel"])
            # Contract [cy_min, cy_max] -> STEP [-cy_max, -cy_min]
            catalog.append((ref, layer, (xmin, xmax, -cy_max, -cy_min, h)))
    return catalog


def classify_and_shift_g3_step(
    dim: dict[str, Any],
) -> tuple[Solid, Solid, list[NamedSolid], list[NamedSolid], dict[str, NamedSolid]]:
    """Import ME2-envelope.step, verify coordinates, build worst-case PCB & shifted back parts."""
    g3_asm = import_step(G3_STEP)
    raw_solids = list(g3_asm.solids())
    pcb_nom_t = dim["pcb"]["thickness"]
    pcb_max_t = dim["pcb"]["thickness_max"]
    back_shift = dim["enclosure_features"]["probe_check"]["worst_case_back_shift"]
    assert math.isclose(pcb_max_t - pcb_nom_t, back_shift, abs_tol=1e-6)

    catalog = load_g3_catalog()
    used_refs: set[str] = set()

    pcb_nom: Solid | None = None
    front_solids: list[NamedSolid] = []
    back_solids: list[NamedSolid] = []
    by_name: dict[str, NamedSolid] = {}
    rt_tail_idx = 0

    for idx, s in enumerate(raw_solids):
        bmin, bmax = bbox_tuple(s)
        sx, sy, sz = bmax[0] - bmin[0], bmax[1] - bmin[1], bmax[2] - bmin[2]

        # Identify bare PCB solid
        if (
            abs(bmin[2] + pcb_nom_t) < 0.02
            and abs(bmax[2]) < 0.02
            and abs(sx - dim["pcb"]["width"]) < 0.1
            and abs(sy - dim["pcb"]["length"]) < 0.1
        ):
            pcb_nom = s
            continue

        # Identify U7-ANT-MAX overhang
        ov = dim["wifi_keepout"]["antenna_overhang"]
        if (
            abs(bmin[0] - ov["x"][0]) < 0.1
            and abs(bmax[0] - ov["x"][1]) < 0.1
            and abs(bmin[1] + ov["y_max"][1]) < 0.1
            and abs(bmax[1] + ov["y_max"][0]) < 0.1
        ):
            ns = NamedSolid("U7-ANT-MAX", s, "front", bmin, bmax)
            front_solids.append(ns)
            by_name[ns.name] = ns
            continue

        is_back = bmin[2] < -(pcb_nom_t + 0.001)
        side = "back" if is_back else "front"
        layer_code = "B" if is_back else "T"

        # Match ref from catalog by bounding-box center and height
        best_ref = None
        best_err = 0.25
        for ref, layer, (x0, x1, y0, y1, h) in catalog:
            if layer != layer_code or ref in used_refs:
                continue
            err = (
                abs(bmin[0] - x0)
                + abs(bmax[0] - x1)
                + abs(bmin[1] - y0)
                + abs(bmax[1] - y1)
                + abs(sz - h)
            )
            if err < best_err:
                best_err = err
                best_ref = ref

        if best_ref is not None:
            used_refs.add(best_ref)
            name = best_ref
        elif is_back and sx < 1.2 and sy < 1.2 and bmin[0] > 5.5 and bmax[0] < 10.5 and bmin[1] > -6.0:
            rt_tail_idx += 1
            name = f"RT_TAIL_{rt_tail_idx}"
        else:
            name = f"G3_{side.upper()}_{idx}"

        if is_back:
            shifted = Pos(0.0, 0.0, -back_shift) * s
            sbmin, sbmax = bbox_tuple(shifted)
            ns = NamedSolid(name, shifted, "back", sbmin, sbmax)
            back_solids.append(ns)
            by_name[ns.name] = ns
        else:
            ns = NamedSolid(name, s, "front", bmin, bmax)
            front_solids.append(ns)
            by_name[ns.name] = ns

    assert pcb_nom is not None, "Failed to identify bare PCB solid in ME2-envelope.step"

    # Verify STEP (X, Y, Z) <-> contract (x, -y, z) alignment on bare PCB
    pmin, pmax = bbox_tuple(pcb_nom)
    assert math.isclose(pmin[0], dim["pcb"]["x_bounds"][0], abs_tol=1e-3)
    assert math.isclose(pmax[0], dim["pcb"]["x_bounds"][1], abs_tol=1e-3)
    assert math.isclose(pmin[1], -dim["pcb"]["y_bounds"][1], abs_tol=1e-3)
    assert math.isclose(pmax[1], -dim["pcb"]["y_bounds"][0], abs_tol=1e-3)
    assert math.isclose(pmin[2], -pcb_nom_t, abs_tol=1e-3)
    assert math.isclose(pmax[2], 0.0, abs_tol=1e-3)

    # Worst-case 1.8 mm PCB preserves exact KiCad board outline, cutout, and notch fillets
    pcb_worst_part = pcb_nom + (Pos(0.0, 0.0, -back_shift) * pcb_nom)
    pcb_worst_solids = pcb_worst_part.solids()
    assert len(pcb_worst_solids) == 1
    pcb_worst = pcb_worst_solids[0]
    wmin, wmax = bbox_tuple(pcb_worst)
    assert math.isclose(wmin[2], -pcb_max_t, abs_tol=1e-3)
    assert math.isclose(wmax[2], 0.0, abs_tol=1e-3)

    return pcb_nom, pcb_worst, front_solids, back_solids, by_name


def build_spline_tube(
    waypoints_contract: list[list[float]], radius: float, sample_count: int = 400
) -> tuple[Part, float, float]:
    """Sweep circular tube along contract-frame waypoints; return (solid, length, min_bend_radius)."""
    pts_step = [Vector(p[0], -p[1], p[2]) for p in waypoints_contract]
    edge = Edge.make_spline(pts_step)
    length = float(edge.length)

    # Sample circumradius of consecutive points along edge to measure exact 3D bend radius
    pts = [edge.position_at(i / sample_count) for i in range(sample_count + 1)]
    r_min = float("inf")
    for i in range(1, sample_count):
        v1 = pts[i] - pts[i - 1]
        v2 = pts[i + 1] - pts[i]
        v3 = pts[i + 1] - pts[i - 1]
        a, b, c = v1.length, v2.length, v3.length
        cross_len = v1.cross(v3).length
        if cross_len > 1e-12:
            r_local = (a * b * c) / (2.0 * cross_len)
            if r_local < r_min:
                r_min = r_local

    start_plane = Plane(origin=edge.position_at(0.0), z_dir=edge.tangent_at(0.0))
    profile = start_plane * Circle(radius)
    tube = sweep(profile, path=Wire([edge]))
    return tube, length, r_min


def audit_probes(
    dim: dict[str, Any],
    lower_shell: Part,
    front_solids: list[NamedSolid],
    back_solids: list[NamedSolid],
    battery_swollen: Part,
) -> tuple[list[CheckResult], dict[str, Any]]:
    """Audit J3 (7 pads), J4 (2 pads), 55 front TPs, and 30 back TPs from probe.csv."""
    pc = dim["enclosure_features"]["probe_check"]
    j3_r = pc["j3_probe_diameter"] / 2.0
    tp_r = pc["tp_probe_diameter"] / 2.0
    p_len = pc["probe_length"]
    p_off = pc["probe_surface_offset"]
    pcb_max_t = dim["pcb"]["thickness_max"]

    rows: list[dict[str, str]] = []
    with G3_PROBE_CSV.open(encoding="utf-8-sig", newline="") as f:
        for row in csv.DictReader(f):
            rows.append(row)

    j3_min, j3_vol, j3_worst = float("inf"), 0.0, ""
    j4_min, j4_vol, j4_worst = float("inf"), 0.0, ""
    ft_min, ft_vol, ft_worst = float("inf"), 0.0, ""
    bt_min, bt_vol, bt_worst = float("inf"), 0.0, ""
    bt_bat_min, bt_bat_vol = float("inf"), 0.0
    counts = {"J3": 0, "J4": 0, "TP_T": 0, "TP_B": 0, "TP_B_in_bat_win": 0}

    bx0, bx1 = dim["battery_envelope"]["window_x"]
    by0, by1 = dim["battery_envelope"]["window_y"]

    for row in rows:
        ref = row["Ref"].strip()
        pad = row["Pad"].strip()
        layer = row["Layer"].strip()
        px, py = float(row["X"]), float(row["Y"])

        if ref == "J3":
            counts["J3"] += 1
            probe = cyl_contract(px, py, j3_r, p_off, p_off + p_len)
            d_f, v_f, n_f = min_clearance_against_list(probe, front_solids)
            d_l, v_l = pair_clearance(probe, lower_shell)
            d, v, n = (d_f, v_f + v_l, f"J3.{pad}->{n_f}") if d_f <= d_l else (d_l, v_f + v_l, f"J3.{pad}->lower_shell")
            j3_vol += v
            if d < j3_min:
                j3_min, j3_worst = d, n
        elif ref == "J4":
            counts["J4"] += 1
            # J4 hand-solder vertical access starts above J4 nominal 2.0 mm envelope
            j4_h = dim["enclosure_features"]["probe_check"]["probe_surface_offset"]
            j4_top = by_pad_top = 0.0
            for ns in front_solids:
                if ns.name == "J4":
                    by_pad_top = ns.bb_max[2]
                    break
            j4_top = by_pad_top + j4_h
            probe = cyl_contract(px, py, j3_r, j4_top, j4_top + p_len)
            d_f, v_f, n_f = min_clearance_against_list(probe, front_solids, exclude_names={"J4"})
            j4_vol += v_f
            if d_f < j4_min:
                j4_min, j4_worst = d_f, f"J4.{pad}->{n_f}"
        elif ref.startswith("TP") and layer == "T":
            counts["TP_T"] += 1
            probe = cyl_contract(px, py, tp_r, p_off, p_off + p_len)
            d_f, v_f, n_f = min_clearance_against_list(probe, front_solids)
            d_l, v_l = pair_clearance(probe, lower_shell)
            d, v, n = (d_f, v_f + v_l, f"{ref}->{n_f}") if d_f <= d_l else (d_l, v_f + v_l, f"{ref}->lower_shell")
            ft_vol += v
            if d < ft_min:
                ft_min, ft_worst = d, n
        elif ref.startswith("TP") and layer == "B":
            counts["TP_B"] += 1
            if bx0 <= px <= bx1 and by0 <= py <= by1:
                counts["TP_B_in_bat_win"] += 1
            z_top = -(pcb_max_t + p_off)
            probe = cyl_contract(px, py, tp_r, z_top - p_len, z_top)
            d_b, v_b, n_b = min_clearance_against_list(probe, back_solids)
            d_bat, v_bat = pair_clearance(probe, battery_swollen)
            bt_vol += v_b
            bt_bat_vol += v_bat
            if d_b < bt_min:
                bt_min, bt_worst = d_b, f"{ref}->{n_b}"
            if d_bat < bt_bat_min:
                bt_bat_min = d_bat

    results = [
        CheckResult(
            f"J3 UART0 probes ({counts['J3']} pads, D={pc['j3_probe_diameter']:.1f})",
            "front_solids + lower_shell (lid open)",
            j3_min,
            j3_vol,
            "vol==0, clear>0",
            "PASS" if j3_vol < 1e-6 and j3_min > 0.0 else "FAIL",
            f"closest: {j3_worst}",
        ),
        CheckResult(
            f"J4 NFC hand-solder access ({counts['J4']} pads)",
            "non-J4 front_solids (lid open)",
            j4_min,
            j4_vol,
            "vol==0, clear>0",
            "PASS" if j4_vol < 1e-6 and j4_min > 0.0 else "FAIL",
            f"closest: {j4_worst}",
        ),
        CheckResult(
            f"Front TPs ({counts['TP_T']} pads, D={pc['tp_probe_diameter']:.1f})",
            "front_solids + lower_shell (lid open)",
            ft_min,
            ft_vol,
            "vol==0, clear>0",
            "PASS" if ft_vol < 1e-6 and ft_min > 0.0 else "FAIL",
            f"closest: {ft_worst}",
        ),
        CheckResult(
            f"Back TPs ({counts['TP_B']} pads, D={pc['tp_probe_diameter']:.1f})",
            "shifted back_solids (bench flip)",
            bt_min,
            bt_vol,
            "vol==0, clear>0",
            "PASS" if bt_vol < 1e-6 and bt_min > 0.0 else "FAIL",
            f"closest: {bt_worst}; in_bat_win={counts['TP_B_in_bat_win']}",
        ),
        CheckResult(
            f"Back TPs ({counts['TP_B']} pads) vs battery",
            "battery_swollen (bench with pack)",
            bt_bat_min,
            bt_bat_vol,
            "vol==0, clear>0",
            "PASS" if bt_bat_vol < 1e-6 and bt_bat_min > 0.0 else "FAIL",
            f"{counts['TP_B_in_bat_win']}/{counts['TP_B']} under battery window",
        ),
    ]
    return results, counts


def run_audit() -> int:
    dim = load_enclosure_dims()
    ef = dim["enclosure_features"]
    print(f"[SSOT] enclosure_dims.json v{dim['version']} ({dim['status']}, variant={dim['variant']})")

    upper = import_step(OUTPUT_DIR / "enclosure_c_upper.step")
    lower = import_step(OUTPUT_DIR / "enclosure_c_lower.step")
    button = import_step(OUTPUT_DIR / "enclosure_c_button.step")

    _, pcb_worst, front_solids, back_solids, by_name = classify_and_shift_g3_step(dim)
    print(
        f"[G3] Imported ME2-envelope.step: 1 PCB (worst-case {dim['pcb']['thickness_max']:.1f} mm), "
        f"{len(front_solids)} front solids, {len(back_solids)} back solids "
        f"(shifted -{ef['probe_check']['worst_case_back_shift']:.2f} mm in Z)"
    )

    results: list[CheckResult] = []

    def add_pair(item: str, target: str, a: Any, b: Any, min_req: float = 0.0, note: str = "") -> None:
        dist, vol = pair_clearance(a, b)
        ok = (vol < 1e-6) and (dist >= min_req - 1e-6)
        req_str = f"vol==0, clear>={min_req:.2f}" if min_req > 0 else "vol==0"
        results.append(CheckResult(item, target, dist, vol, req_str, "PASS" if ok else "FAIL", note))

    def add_list(
        item: str,
        target: str,
        probe: Any,
        solids: list[NamedSolid],
        min_req: float = 0.0,
        exclude: set[str] | None = None,
        extra_note: str = "",
    ) -> None:
        dist, vol, closest = min_clearance_against_list(probe, solids, exclude_names=exclude)
        ok = (vol < 1e-6) and (dist >= min_req - 1e-6)
        req_str = f"vol==0, clear>={min_req:.2f}" if min_req > 0 else "vol==0, clear>0"
        note = f"closest: {closest}" + (f"; {extra_note}" if extra_note else "")
        results.append(CheckResult(item, target, dist, vol, req_str, "PASS" if ok else "FAIL", note))

    # 1. Shell vs worst-case PCB & all mounted G3 solids
    add_pair("upper_shell", "lower_shell (split seam)", upper, lower, 0.0, "flat Z=-1.85 contact")
    add_pair("upper_shell", "pcb_worst (1.8 mm)", upper, pcb_worst, 0.14, "clamp Z=+0.15 & cutout gap 0.15")
    add_pair("lower_shell", "pcb_worst (1.8 mm)", lower, pcb_worst, 0.04, "lower ledge Z=-1.85")
    add_list("upper_shell", "all 168 front solids", upper, front_solids, 0.25)
    add_list("lower_shell", "all 168 front solids", lower, front_solids, 0.25)
    add_list("lower_shell", "all 40 shifted back solids", lower, back_solids, 0.25)
    add_list("upper_shell", "all 40 shifted back solids", upper, back_solids, 0.25)

    # 2. U7 Wi-Fi antenna overhang keepout (directional + 3D BREP)
    u7_ant = by_name["U7-ANT-MAX"]
    wc = dim["wifi_keepout"]["clearances_to_inner_wall"]
    cx0, cx1 = dim["cavity"]["x_bounds"]
    cy0, cy1 = dim["cavity"]["y_bounds"]
    cz0, cz1 = dim["cavity"]["z_bounds"]
    u7_min, u7_max = u7_ant.bb_min, u7_ant.bb_max
    u7_dir_ok = (
        (u7_min[0] - cx0 >= wc["left_neg_x"]["budgeted"])
        and (cx1 - u7_max[0] >= wc["right_pos_x"]["budgeted"])
        and (cy1 - (-u7_min[1]) >= wc["tail_pos_y"]["budgeted"])
        and (cz1 - u7_max[2] >= wc["front_pos_z"]["budgeted"])
        and (u7_min[2] - cz0 >= wc["back_neg_z"]["budgeted"])
    )
    add_pair(
        "U7-ANT-MAX overhang",
        "upper_shell",
        u7_ant.solid,
        upper,
        wc["front_pos_z"]["budgeted"],
        f"tail +y={cy1 - (-u7_min[1]):.2f}, +z={cz1 - u7_max[2]:.2f}, dir_ok={u7_dir_ok}",
    )
    add_pair(
        "U7-ANT-MAX overhang",
        "lower_shell",
        u7_ant.solid,
        lower,
        wc["tail_pos_y"]["budgeted"],
        f"-x={u7_min[0] - cx0:.2f}, +x={cx1 - u7_max[0]:.2f}, -z={u7_min[2] - cz0:.2f}",
    )
    if not u7_dir_ok:
        results[-1].status = "FAIL"

    # 3. Battery swollen envelope (LP803040 + 1.0 mm swelling, behind 0.5 mm pad on 1.8 mm PCB)
    bat = dim["battery_envelope"]
    bx0, bx1 = bat["window_x"]
    by0, by1 = bat["window_y"]
    bat_cx = (bx0 + bx1) / 2.0
    bat_cy = (by0 + by1) / 2.0
    bw = bat["pack_max_est"]["width"]
    bl = bat["pack_max_est"]["length"]
    bt_swollen = bat["pack_max_est"]["thickness"] + bat["swelling_allowance_est"]
    bat_z_top = -(dim["pcb"]["thickness_max"] + bat["adhesion_and_isolation_thickness"])
    bat_z_bot = bat_z_top - bt_swollen
    battery_swollen = box_contract(
        bat_cx - bw / 2.0, bat_cx + bw / 2.0,
        bat_cy - bl / 2.0, bat_cy + bl / 2.0,
        bat_z_bot, bat_z_top,
    )
    add_pair(
        "battery_swollen (9.3 mm)",
        "pcb_worst (1.8 mm)",
        battery_swollen,
        pcb_worst,
        bat["adhesion_and_isolation_thickness"],
        f"Z=[{bat_z_bot:.2f},{bat_z_top:.2f}]",
    )
    add_list("battery_swollen (9.3 mm)", "all 40 shifted back solids", battery_swollen, back_solids, 0.50)
    add_pair(
        "battery_swollen (9.3 mm)",
        "lower_shell (fences & floor)",
        battery_swollen,
        lower,
        0.45,
        f"floor_gap={bat_z_bot - cz0:.2f} mm",
    )
    add_pair("battery_swollen (9.3 mm)", "upper_shell", battery_swollen, upper, 0.45)

    # 4. NFC worst-case lid-bonded coil (1.5 mm window + 0.8 mm coil/ferrite/adhesive)
    nfc = dim["nfc"]
    oz1 = dim["outer"]["z_bounds"][1]
    nfc_coil_z_top = oz1 - nfc["window_thickness"]["finished_max"]
    nfc_coil_z_bot = nfc_coil_z_top - nfc["coil_and_adhesive_thickness_budget"]
    nfc_coil_worst = cyl_contract(
        nfc["center"]["x"], nfc["center"]["y"],
        nfc["coil_diameter"] / 2.0,
        nfc_coil_z_bot, nfc_coil_z_top,
    )
    add_list(
        "NFC coil worst (1.5+0.8 mm)",
        "all 168 front solids",
        nfc_coil_worst,
        front_solids,
        nfc["assembly_gap_min"],
        extra_note=f"Z=[{nfc_coil_z_bot:.2f},{nfc_coil_z_top:.2f}]",
    )

    # 5. Side-key (SW1) rest and full-pressed stroke check
    sk = ef["side_key"]
    sw1_solid = by_name["SW1"]
    add_pair("sw1_button (rest)", "upper_shell", button, upper, 0.04, "0.05 mm flange gap")
    add_pair("sw1_button (rest)", "lower_shell", button, lower, 0.50)
    add_pair("sw1_button (rest)", "pcb_worst (1.8 mm)", button, pcb_worst, 0.35, "nib Z=+0.38 clears PCB edge")
    add_list("sw1_button (rest)", "all 168 front solids", button, front_solids, 0.09, extra_note="pre-gap to SW1")

    pre_gap = sk["switch_face_x_ref"] - sk["button_nib_x_tip"]
    full_press_dx = pre_gap + sk["actuation_stroke"]
    btn_pressed = Pos(full_press_dx, 0.0, 0.0) * button
    # Split pressed button body (cap + flange) vs nib: body must clear PCB & SW1; nib must engage SW1
    ov = ef["lap_joint"]["step_overlap_margin"]
    sk_cy, sk_cz = sk["center_y"], sk["center_z"]
    btn_body_pressed = Pos(full_press_dx, 0.0, 0.0) * (
        box_contract(
            sk["button_outer_x"], sk["button_flange_x_outer"] + ov,
            sk_cy - sk["button_cap_width_y"] / 2.0, sk_cy + sk["button_cap_width_y"] / 2.0,
            sk_cz - sk["button_cap_height_z"] / 2.0, sk_cz + sk["button_cap_height_z"] / 2.0,
        )
        + box_contract(
            sk["button_flange_x_outer"], sk["button_flange_x_inner"],
            sk_cy - sk["button_flange_width_y"] / 2.0, sk_cy + sk["button_flange_width_y"] / 2.0,
            sk_cz - sk["button_flange_height_z"] / 2.0, sk_cz + sk["button_flange_height_z"] / 2.0,
        )
    )
    add_pair(
        f"sw1_button body (pressed +{full_press_dx:.2f})",
        "pcb_worst (1.8 mm)",
        btn_body_pressed,
        pcb_worst,
        0.09,
        "flange clears PCB edge",
    )
    add_pair(
        f"sw1_button body (pressed +{full_press_dx:.2f})",
        "upper_shell",
        btn_body_pressed,
        upper,
        0.25,
    )
    add_list(
        f"sw1_button (pressed +{full_press_dx:.2f})",
        "non-SW1 front solids",
        btn_pressed,
        front_solids,
        0.50,
        exclude={"SW1"},
    )
    nib_engage_vol = float((btn_pressed & sw1_solid.solid).volume)
    expected_engage_vol = sk["actuation_stroke"] * sk["button_nib_width_y"] * sk["button_nib_height_z"]
    nib_ok = math.isclose(nib_engage_vol, expected_engage_vol, rel_tol=1e-3)
    results.append(
        CheckResult(
            f"sw1_button nib (pressed +{full_press_dx:.2f})",
            "SW1 actuator engagement",
            -sk["actuation_stroke"],
            nib_engage_vol,
            f"engage={sk['actuation_stroke']:.2f} mm ({expected_engage_vol:.3f} mm^3)",
            "PASS" if nib_ok else "FAIL",
            f"stroke={sk['actuation_stroke']:.2f} >= {dim['interfaces']['power_key']['travel_min']:.2f} min",
        )
    )

    # 6. Buzzer (BZ1) acoustic column unobstructed
    bz = ef["buzzer_port"]
    bz1_solid = by_name["BZ1"]
    bz_col = cyl_contract(
        bz["center_x"], bz["center_y"],
        bz["hole_diameter"] / 2.0 - ef["cad_export"]["boolean_clearance_margin"],
        bz1_solid.bb_max[2] + ef["probe_check"]["probe_surface_offset"],
        oz1,
    )
    add_pair("BZ1 acoustic column", "upper_shell (sound port)", bz_col, upper, 0.0, "unobstructed D3.0 port")
    add_pair("BZ1 body", "upper_shell", bz1_solid.solid, upper, 0.25, "Z & X edge clearance")

    # 7. J2 extraction corridor & dual-wire bundle through PCB harness notch
    j2_if = dim["interfaces"]["battery_connector"]
    j2_solid = by_name["J2"]
    j2_ext = box_contract(
        j2_if["extraction_clear_x"][0], j2_if["extraction_clear_x"][1],
        j2_if["extraction_clear_y"][0], j2_if["extraction_clear_y"][1],
        ef["probe_check"]["probe_surface_offset"], j2_solid.bb_max[2],
    )
    add_pair("J2 extraction corridor", "upper_shell", j2_ext, upper, 0.50)
    add_list("J2 extraction corridor", "non-J2 front solids", j2_ext, front_solids, 0.25, exclude={"J2"})

    bf = ef["battery_fences"]
    j2_wire_r = bf["wire_bundle_od_each"] / 2.0
    # Model dual-wire pair offset +/- wire_r in Y through the notch
    j2_w1, j2_len, j2_rmin = build_spline_tube(
        [[p[0], p[1] - j2_wire_r, p[2]] for p in bf["j2_wire_waypoints_contract"]], j2_wire_r
    )
    j2_w2, _, _ = build_spline_tube(
        [[p[0], p[1] + j2_wire_r, p[2]] for p in bf["j2_wire_waypoints_contract"]], j2_wire_r
    )
    j2_wires = j2_w1 + j2_w2
    add_pair(
        f"J2 dual wires (2xD{bf['wire_bundle_od_each']:.1f})",
        "pcb_worst (harness notch)",
        j2_wires,
        pcb_worst,
        0.50,
        f"L={j2_len:.1f} mm, Rmin={j2_rmin:.1f} mm",
    )
    add_pair("J2 dual wires", "upper_shell", j2_wires, upper, 0.50)
    add_pair("J2 dual wires", "lower_shell", j2_wires, lower, 0.50)
    add_list("J2 dual wires", "non-J2 front solids", j2_wires, front_solids, 0.50, exclude={"J2"})
    add_list("J2 dual wires", "all 40 shifted back solids", j2_wires, back_solids, 0.50)

    # 8. GNSS AP.12F antenna body & 3D swept coax cable + back slack channel
    gp = dim["gnss_pocket"]
    gc = ef["gnss_cradle"]
    ant_x, ant_y, ant_z = gp["antenna_body_check_xyz"]
    cut_x0, cut_x1 = dim["pcb"]["top_cutout"]["x"]
    ant_cx = (cut_x0 + cut_x1) / 2.0
    y_ant_min = dim["outer"]["y_bounds"][0] + gc["radome_wall_thickness"] + gc["end_clearance"]
    ant_cz = gc["antenna_center_z"]
    gnss_ant = box_contract(
        ant_cx - ant_x / 2.0, ant_cx + ant_x / 2.0,
        y_ant_min, y_ant_min + ant_y,
        ant_cz - ant_z / 2.0, ant_cz + ant_z / 2.0,
    )
    add_pair("GNSS AP.12F body", "upper_shell (cradle)", gnss_ant, upper, 0.24, "0.25 mm nominal cradle clr")
    add_pair("GNSS AP.12F body", "lower_shell (cradle)", gnss_ant, lower, 0.24, "0.25 mm nominal cradle clr")
    add_pair("GNSS AP.12F body", "pcb_worst (top cutout)", gnss_ant, pcb_worst, 1.00)

    coax_r = gp["coax_routing"]["coax_od_max"] / 2.0
    coax_tube, coax_len, coax_rmin = build_spline_tube(gc["coax_3d_waypoints_contract"], coax_r)
    coax_bb_min, _ = bbox_tuple(coax_tube)
    coax_len_nom = gp["coax_routing"]["cable_length_nominal"]
    coax_len_tol = gp["coax_routing"]["cable_length_tol"]
    coax_len_ok = abs(coax_len - coax_len_nom) <= coax_len_tol
    coax_r_ok = coax_rmin >= gc["coax_min_bend_radius"]
    coax_gap_ok = coax_bb_min[0] > dim["pcb"]["x_bounds"][0]
    results.append(
        CheckResult(
            "GNSS coax 3D geometry",
            "length, R_min, no 1mm gap cross",
            coax_rmin,
            0.0,
            f"L={coax_len_nom:.1f}+/-{coax_len_tol:.1f}, R>={gc['coax_min_bend_radius']:.1f}, X>0",
            "PASS" if (coax_len_ok and coax_r_ok and coax_gap_ok) else "FAIL",
            f"L={coax_len:.2f} mm, Rmin={coax_rmin:.2f} mm, minX={coax_bb_min[0]:.2f} mm",
        )
    )
    add_pair("GNSS coax 3D (D1.23)", "upper_shell", coax_tube, upper, 0.25)
    add_pair("GNSS coax 3D (D1.23)", "lower_shell", coax_tube, lower, 0.25)
    add_pair("GNSS coax 3D (D1.23)", "pcb_worst (1.8 mm)", coax_tube, pcb_worst, 0.25)
    add_pair("GNSS coax 3D (D1.23)", "GNSS AP.12F body", coax_tube, gnss_ant, 0.15)
    add_list("GNSS coax 3D (D1.23)", "non-J5 front solids", coax_tube, front_solids, 0.25, exclude={"J5"})
    add_list("GNSS coax 3D (D1.23)", "all 40 shifted back solids", coax_tube, back_solids, 0.50)

    # Back-left coax slack storage volume availability
    bs_x0, bs_x1 = gc["coax_back_slack_x_bounds"]
    bs_y0, bs_y1 = gc["coax_back_slack_y_bounds"]
    bs_z0, bs_z1 = gc["coax_back_slack_z_bounds"]
    coax_slack_box = box_contract(
        bs_x0 + ef["cad_export"]["boolean_clearance_margin"],
        bs_x1 - ef["cad_export"]["boolean_clearance_margin"],
        bs_y0, bs_y1, bs_z0, bs_z1,
    )
    add_pair("GNSS back slack channel", "lower_shell", coax_slack_box, lower, 0.0, "reserved -Z storage")
    add_pair("GNSS back slack channel", "battery_swollen", coax_slack_box, battery_swollen, 1.00)
    add_list("GNSS back slack channel", "all 40 shifted back solids", coax_slack_box, back_solids, 0.50)

    # 9. RT1/RT2 shifted tail leads & NTC harness corridor
    rt_tails = [ns for ns in back_solids if ns.name.startswith("RT_TAIL_")]
    assert len(rt_tails) == 4, f"Expected 4 RT1/RT2 tail lead solids, got {len(rt_tails)}"
    add_list("RT1/RT2 tails (shifted)", "lower_shell", lower, rt_tails, 1.00)
    add_list("RT1/RT2 tails (shifted)", "battery_swollen", battery_swollen, rt_tails, 2.00)

    ntc_corridor = box_contract(
        bf["ntc_route_x_bounds"][0], bf["ntc_route_x_bounds"][1],
        bf["ntc_route_y_bounds"][0], bf["ntc_route_y_bounds"][1],
        bf["ntc_route_z_bounds"][0], bf["ntc_route_z_bounds"][1],
    )
    add_pair("RT1/RT2 NTC corridor", "lower_shell", ntc_corridor, lower, 0.50)
    add_pair("RT1/RT2 NTC corridor", "battery_swollen", ntc_corridor, battery_swollen, 0.45)
    add_list("RT1/RT2 NTC corridor", "all 40 shifted back solids", ntc_corridor, back_solids, 1.00)

    # 10. J3, J4, front TPs, and back TPs probe accessibility
    probe_results, _ = audit_probes(dim, lower, front_solids, back_solids, battery_swollen)
    results.extend(probe_results)

    # 11. Mandatory fault-injection collision test (must be caught and rejected!)
    fi_dz = ef["fault_injection"]["injected_shift_z"]
    j2_injected = Pos(0.0, 0.0, fi_dz) * j2_solid.solid
    fi_dist, fi_vol = pair_clearance(j2_injected, upper)
    fi_caught = (fi_vol > 1.0) and (fi_dist < 1e-6)
    results.append(
        CheckResult(
            f"FAULT-INJECT J2 (+{fi_dz:.2f} mm Z)",
            "upper_shell (MUST REJECT)",
            fi_dist,
            fi_vol,
            "MUST DETECT vol>0",
            "PASS" if fi_caught else "FAIL",
            f"injected collision rejected (overlap={fi_vol:.2f} mm^3)" if fi_caught else "MISSED COLLISION!",
        )
    )

    # Print formatted Minimum Clearance Table
    print("\n=== ME-2 WORST-CASE MINIMUM CLEARANCE TABLE (CAD MEASUREMENT, mm / mm^3) ===")
    header = f"{'Item':<34} | {'Target':<34} | {'MinClr':>8} | {'IntVol':>9} | {'Status':<6} | Note"
    print(header)
    print("-" * len(header) + "-" * 30)
    failures = 0
    for r in results:
        if r.status != "PASS":
            failures += 1
        print(
            f"{r.item:<34} | {r.target:<34} | {r.min_clearance_mm:8.3f} | "
            f"{r.intersect_vol_mm3:9.4f} | {r.status:<6} | {r.note}"
        )

    print(f"\n[SUMMARY] Total checks: {len(results)} | Passed: {len(results) - failures} | Failed: {failures}")
    if failures > 0:
        print("[FAIL] Interference audit detected failures!")
        return 1
    print("[PASS] All worst-case interference, probe reachability, coax bend, and fault-injection checks passed.")
    return 0


if __name__ == "__main__":
    raise SystemExit(run_audit())
