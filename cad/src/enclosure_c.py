"""Parametric Plan C enclosure generator (ME-2, build123d).

All dimensional parameters are read directly from ``shared/enclosure_dims.json``
(v2.1.x, Plan C). No geometric constants are hardcoded in this module.

Coordinate convention (matching ``hardware/G3/ME2-envelope.step``):
- STEP right-handed ``(X, Y, Z)`` <-> contract ``(x, -y, z)``:
  - ``+X``: right (PCB ``0 .. 44``)
  - ``+Y``: zenith / sky (contract ``-y``; PCB ``0 .. -68``)
  - ``+Z``: outward NFC face (``Z = 0`` is PCB front top; ``-Z`` is waist/clip)

Run from the repository root:
    cad/.venv/Scripts/python.exe cad/src/enclosure_c.py
"""
from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Any

from build123d import (
    Box,
    Circle,
    Compound,
    Part,
    Pos,
    RectangleRounded,
    export_step,
    export_stl,
    extrude,
    import_step,
)

REPO_ROOT = Path(__file__).resolve().parents[2]
DIMS_PATH = REPO_ROOT / "shared" / "enclosure_dims.json"
OUTPUT_DIR = REPO_ROOT / "cad" / "output"


def load_enclosure_dims(path: Path = DIMS_PATH) -> dict[str, Any]:
    """Load and validate shared/enclosure_dims.json; reject v1 or unversioned files."""
    dim = json.loads(path.read_text(encoding="utf-8"))
    version = str(dim.get("version", ""))
    parts = version.split(".")
    if len(parts) != 3 or not all(p.isdigit() for p in parts):
        raise ValueError(
            f"Unsupported or unversioned enclosure_dims.json ({version!r}); "
            "refusing to fall back to v1 dimensions."
        )
    major, minor, _ = (int(p) for p in parts)
    if major != 2 or minor < 1:
        raise ValueError(
            f"enclosure_c.py requires enclosure_dims v2.1.x (got {version!r}); "
            "refusing to fall back to older dimensions."
        )
    if dim.get("variant") != "C" or dim.get("units") != "mm":
        raise ValueError(
            f"Expected variant='C' and units='mm', got variant={dim.get('variant')!r}, "
            f"units={dim.get('units')!r}"
        )
    if "enclosure_features" not in dim:
        raise KeyError("Missing 'enclosure_features' block in enclosure_dims.json")
    wt = dim["nfc"]["window_thickness"]
    if not (wt["nominal"] > 0 and wt["nominal"] + wt["tolerance_and_finish_max"] <= wt["finished_max"]):
        raise ValueError(f"Invalid NFC window_thickness budget: {wt}")
    return dim


def box_contract(x0: float, x1: float, y0: float, y1: float, z0: float, z1: float) -> Part:
    """Create an axis-aligned box specified in contract (x, y, z) mapped to STEP (x, -y, z)."""
    dx, dy, dz = x1 - x0, y1 - y0, z1 - z0
    if dx <= 0 or dy <= 0 or dz <= 0:
        raise ValueError(f"Non-positive box extents: dx={dx}, dy={dy}, dz={dz}")
    cx = (x0 + x1) / 2.0
    cy_step = -(y0 + y1) / 2.0
    cz = (z0 + z1) / 2.0
    return Pos(cx, cy_step, cz) * Box(dx, dy, dz)


def rrect_prism_contract(
    x0: float, x1: float, y0: float, y1: float, z0: float, z1: float, radius: float
) -> Part:
    """Create a Z-extruded rounded rectangle prism specified in contract (x, y, z)."""
    dx, dy, dz = x1 - x0, y1 - y0, z1 - z0
    if dx <= 0 or dy <= 0 or dz <= 0:
        raise ValueError(f"Non-positive prism extents: dx={dx}, dy={dy}, dz={dz}")
    cx = (x0 + x1) / 2.0
    cy_step = -(y0 + y1) / 2.0
    return Pos(cx, cy_step, z0) * extrude(RectangleRounded(dx, dy, radius), amount=dz)


def cyl_contract(cx: float, cy: float, radius: float, z0: float, z1: float) -> Part:
    """Create a Z-axis cylinder specified in contract (x, y, z) mapped to STEP (x, -y, z)."""
    dz = z1 - z0
    if radius <= 0 or dz <= 0:
        raise ValueError(f"Non-positive cylinder: r={radius}, dz={dz}")
    return Pos(cx, -cy, z0) * extrude(Circle(radius), amount=dz)


def build_enclosure(dim: dict[str, Any]) -> dict[str, Part]:
    """Build parametric Plan C upper_shell, lower_shell, and sw1_button solids."""
    ef = dim["enclosure_features"]
    m = ef["cad_export"]["boolean_clearance_margin"]

    ox0, ox1 = dim["outer"]["x_bounds"]
    oy0, oy1 = dim["outer"]["y_bounds"]
    oz0, oz1 = dim["outer"]["z_bounds"]
    r_out = dim["corner_radius"]["outer"]

    cx0, cx1 = dim["cavity"]["x_bounds"]
    cy0, cy1 = dim["cavity"]["y_bounds"]
    cz0, cz1 = dim["cavity"]["z_bounds"]
    r_in = dim["corner_radius"]["inner"]

    px0, px1 = dim["pcb"]["x_bounds"]
    py0, _ = dim["pcb"]["y_bounds"]
    cut_x0, cut_x1 = dim["pcb"]["top_cutout"]["x"]

    z_split = ef["split_plane_z"]

    lj = ef["lap_joint"]
    lip_h = lj["lip_height"]
    lip_w = lj["lip_width"]
    r_clr = lj["radial_clearance"]
    z_clr = lj["z_clearance"]
    ov = lj["step_overlap_margin"]

    es = ef["edge_support"]
    inward_w = es["inward_bearing_width"]
    low_top_z = es["lower_ledge_top_z"]
    low_thk = es["lower_ledge_thickness"]
    up_bot_z = es["upper_clamp_bottom_z"]

    nfc = dim["nfc"]
    nfc_cx, nfc_cy = nfc["center"]["x"], nfc["center"]["y"]
    nfc_r = nfc["keepout_radius"]
    nfc_nom = nfc["window_thickness"]["nominal"]
    groove = ef["nfc_tactile_groove"]

    usb_if = dim["interfaces"]["usb_c"]
    usb_cy = usb_if["mating_center_y"]
    usb = ef["usb_port"]

    sk = ef["side_key"]
    sk_cy, sk_cz = sk["center_y"], sk["center_z"]

    bz = ef["buzzer_port"]

    gp = dim["gnss_pocket"]
    ant_x, ant_y, ant_z = gp["antenna_body_check_xyz"]
    gc = ef["gnss_cradle"]
    pz0, pz1 = gc["pocket_z_bounds"]
    ant_cz = gc["antenna_center_z"]
    gc_w = gc["wall_thickness"]
    gc_gap = gc["pcb_cutout_gap"]
    gc_clr = gc["end_clearance"]
    radome_t = gc["radome_wall_thickness"]
    coax_exit_y0, _ = gc["coax_exit_y_bounds"]
    tab_wx = gc["rear_stop_tab_width_x"]

    # Derived GNSS cradle coordinates (all from SSOT fields)
    y_radome = oy0 + radome_t
    y_ant_min = y_radome + gc_clr
    y_ant_max = y_ant_min + ant_y
    y_rear_in = y_ant_max + gc_clr
    y_rear_out = y_rear_in + gc_w
    gc_xl_out = cut_x0 + gc_gap
    gc_xl_in = gc_xl_out + gc_w
    gc_xr_out = cut_x1 - gc_gap
    gc_xr_in = gc_xr_out - gc_w
    z_ant_min = ant_cz - ant_z / 2.0
    z_ant_max = ant_cz + ant_z / 2.0
    z_cradle_floor_top = z_ant_min - gc_clr
    z_cradle_roof_bot = z_ant_max + gc_clr

    # Lap-joint skip windows around SW1 (left), USB-C (right), and GNSS radome (top)
    sw1_skip_y0 = sk_cy - sk["skirt_recess_width_y"] / 2.0
    sw1_skip_y1 = sk_cy + sk["skirt_recess_width_y"] / 2.0
    usb_skip_y0 = usb_cy - usb["plug_recess_width_y"] / 2.0
    usb_skip_y1 = usb_cy + usb["plug_recess_width_y"] / 2.0

    # =========================================================================
    # 1. UPPER SHELL (+Z NFC side, Z in [z_split, oz1])
    # =========================================================================
    upper = rrect_prism_contract(ox0, ox1, oy0, oy1, z_split, oz1, r_out)
    upper = upper - rrect_prism_contract(cx0, cx1, cy0, cy1, z_split - m, cz1, r_in)

    # Matching rabbet groove on upper shell lower rim (skipped at SW1, USB-C, GNSS)
    rabbet_ring = rrect_prism_contract(
        cx0 - lip_w - r_clr,
        cx1 + lip_w + r_clr,
        cy0 - lip_w - r_clr,
        cy1 + lip_w + r_clr,
        z_split - m,
        z_split + lip_h + z_clr,
        r_in + lip_w + r_clr,
    ) - rrect_prism_contract(
        cx0 + m, cx1 - m, cy0 + m, cy1 - m, z_split - m - m, z_split + lip_h + z_clr + m, r_in - m
    )
    rabbet_z0 = z_split - m - m
    rabbet_z1 = z_split + lip_h + z_clr + m
    rabbet_ring = rabbet_ring - box_contract(ox0 - m, cx0 + m, sw1_skip_y0, sw1_skip_y1, rabbet_z0, rabbet_z1)
    rabbet_ring = rabbet_ring - box_contract(cx1 - m, ox1 + m, usb_skip_y0, usb_skip_y1, rabbet_z0, rabbet_z1)
    rabbet_ring = rabbet_ring - box_contract(cut_x0, cut_x1, oy0 - m, cy0 + m, rabbet_z0, rabbet_z1)
    upper = upper - rabbet_ring

    # NFC inner thinned window (finished_max <= 1.5 mm, nominal = nfc_nom)
    upper = upper - cyl_contract(nfc_cx, nfc_cy, nfc_r, cz1 - m, oz1 - nfc_nom)

    # NFC outer blind-touch tactile groove (strictly outside R=nfc_r, recessed inward)
    groove_ring = cyl_contract(
        nfc_cx, nfc_cy, groove["outer_radius"], oz1 - groove["depth"], oz1 + m
    ) - cyl_contract(
        nfc_cx, nfc_cy, groove["inner_radius"], oz1 - groove["depth"] - m, oz1 + m + m
    )
    upper = upper - groove_ring

    # USB-C through opening + outer silicone-plug recess step on right (+X) wall
    upper = upper - box_contract(
        cx1 - m,
        ox1 + m,
        usb_cy - usb["opening_width_y"] / 2.0,
        usb_cy + usb["opening_width_y"] / 2.0,
        usb["center_z"] - usb["opening_height_z"] / 2.0,
        usb["center_z"] + usb["opening_height_z"] / 2.0,
    )
    upper = upper - box_contract(
        ox1 - usb["plug_recess_depth"],
        ox1 + m,
        usb_cy - usb["plug_recess_width_y"] / 2.0,
        usb_cy + usb["plug_recess_width_y"] / 2.0,
        usb["center_z"] - usb["plug_recess_height_z"] / 2.0,
        usb["center_z"] + usb["plug_recess_height_z"] / 2.0,
    )

    # SW1 side-key through aperture + outer splash-skirt recess on left (-X) wall
    upper = upper - box_contract(
        ox0 - m,
        cx0 + m,
        sk_cy - sk["aperture_width_y"] / 2.0,
        sk_cy + sk["aperture_width_y"] / 2.0,
        sk_cz - sk["aperture_height_z"] / 2.0,
        sk_cz + sk["aperture_height_z"] / 2.0,
    )
    upper = upper - box_contract(
        ox0 - m,
        ox0 + sk["skirt_recess_depth"],
        sk_cy - sk["skirt_recess_width_y"] / 2.0,
        sk_cy + sk["skirt_recess_width_y"] / 2.0,
        sk_cz - sk["skirt_recess_height_z"] / 2.0,
        sk_cz + sk["skirt_recess_height_z"] / 2.0,
    )

    # Buzzer acoustic through-hole + inner waterproof membrane counterbore on +Z wall
    upper = upper - cyl_contract(
        bz["center_x"], bz["center_y"], bz["hole_diameter"] / 2.0, cz1 - m, oz1 + m
    )
    upper = upper - cyl_contract(
        bz["center_x"],
        bz["center_y"],
        bz["membrane_recess_diameter"] / 2.0,
        cz1 - m,
        cz1 + bz["membrane_recess_depth"],
    )

    # GNSS radome inner thinning on top (-y) wall inside pocket
    upper = upper - box_contract(gc_xl_in, gc_xr_in, y_radome, cy0 + ov, z_split - m, pz1)

    # Upper insulated edge-support clamping ribs (y <= 52, strictly clear of PCB keepout)
    for y_a, y_b in es["left_segments_y"]:
        upper = upper + box_contract(cx0 - ov, px0 + inward_w, y_a, y_b, up_bot_z, cz1 + ov)
    for y_a, y_b in es["right_segments_y"]:
        upper = upper + box_contract(px1 - inward_w, cx1 + ov, y_a, y_b, up_bot_z, cz1 + ov)
    for x_a, x_b in es["top_ear_segments_x"]:
        upper = upper + box_contract(x_a, x_b, cy0 - ov, py0 + inward_w, up_bot_z, cz1 + ov)

    # GNSS upper cradle: right retaining wall, left front post (rear open for coax exit),
    # roof corner retainers, and front +Z coax routing guide rib
    upper = upper + box_contract(gc_xr_in, gc_xr_out, cy0 - ov, y_rear_out, z_split + z_clr, cz1 + ov)
    upper = upper + box_contract(gc_xl_out, gc_xl_in, cy0 - ov, coax_exit_y0, z_split + z_clr, cz1 + ov)
    upper = upper + box_contract(
        gc_xl_out, gc_xl_out + tab_wx, cy0 - ov, coax_exit_y0, z_cradle_roof_bot, cz1 + ov
    )
    upper = upper + box_contract(
        gc_xr_out - tab_wx, gc_xr_out, cy0 - ov, coax_exit_y0, z_cradle_roof_bot, cz1 + ov
    )
    fg_x0, fg_x1 = gc["coax_front_guide_x_bounds"]
    fg_y0, fg_y1 = gc["coax_front_guide_y_bounds"]
    fg_z0, fg_z1 = gc["coax_front_guide_z_range"]
    upper = upper + box_contract(fg_x0, fg_x1, fg_y0, fg_y1, fg_z0, fg_z1 + ov)

    # =========================================================================
    # 2. LOWER SHELL (-Z waist/clip side, Z in [oz0, z_split] + lip + clip)
    # =========================================================================
    lower = rrect_prism_contract(ox0, ox1, oy0, oy1, oz0, z_split, r_out)
    lower = lower - rrect_prism_contract(cx0, cx1, cy0, cy1, cz0, z_split + m, r_in)

    # GNSS radome inner thinning on lower top (-y) wall inside pocket
    lower = lower - box_contract(gc_xl_in, gc_xr_in, y_radome, cy0 + ov, pz0, z_split + m)

    # Upward stepped lap-joint lip on lower shell perimeter (relieved at SW1, USB-C, GNSS)
    lower_lip = rrect_prism_contract(
        cx0 - lip_w,
        cx1 + lip_w,
        cy0 - lip_w,
        cy1 + lip_w,
        z_split - ov,
        z_split + lip_h,
        r_in + lip_w,
    ) - rrect_prism_contract(
        cx0, cx1, cy0, cy1, z_split - ov - m, z_split + lip_h + m, r_in
    )
    lip_cut_z0 = z_split - ov - m
    lip_cut_z1 = z_split + lip_h + m
    lower_lip = lower_lip - box_contract(
        ox0 - m, cx0 + m, sw1_skip_y0 - r_clr, sw1_skip_y1 + r_clr, lip_cut_z0, lip_cut_z1
    )
    lower_lip = lower_lip - box_contract(
        cx1 - m, ox1 + m, usb_skip_y0 - r_clr, usb_skip_y1 + r_clr, lip_cut_z0, lip_cut_z1
    )
    lower_lip = lower_lip - box_contract(
        cut_x0 - r_clr, cut_x1 + r_clr, oy0 - m, cy0 + m, lip_cut_z0, lip_cut_z1
    )
    lower = lower + lower_lip

    # Lower insulated edge-support bearing ledges (top face at z = low_top_z = -1.85)
    for y_a, y_b in es["left_segments_y"]:
        lower = lower + box_contract(cx0 - ov, px0 + inward_w, y_a, y_b, low_top_z - low_thk, low_top_z)
    for y_a, y_b in es["right_segments_y"]:
        lower = lower + box_contract(px1 - inward_w, cx1 + ov, y_a, y_b, low_top_z - low_thk, low_top_z)
    for x_a, x_b in es["top_ear_segments_x"]:
        lower = lower + box_contract(x_a, x_b, cy0 - ov, py0 + inward_w, low_top_z - low_thk, low_top_z)

    # GNSS lower cradle: solid pedestal floor, side walls, and split rear corner stops
    # (center rear stays open for AP.12F coax exit)
    lower = lower + box_contract(gc_xl_out, gc_xr_out, cy0 - ov, y_rear_out, cz0 - ov, z_cradle_floor_top)
    lower = lower + box_contract(gc_xl_out, gc_xl_in, cy0 - ov, y_rear_out, cz0 - ov, z_split)
    lower = lower + box_contract(gc_xr_in, gc_xr_out, cy0 - ov, y_rear_out, cz0 - ov, z_split)
    lower = lower + box_contract(gc_xl_out, gc_xl_out + tab_wx, y_rear_in, y_rear_out, cz0 - ov, z_split)
    lower = lower + box_contract(gc_xr_out - tab_wx, gc_xr_out, y_rear_in, y_rear_out, cz0 - ov, z_split)

    # Battery positioning fences (strictly Z <= battery_fences.top_z = -4.5, clear of worst-case back SMDs)
    bf = ef["battery_fences"]
    bf_top = bf["top_z"]
    bat_y0, bat_y1 = dim["battery_envelope"]["window_y"]
    es_t = bf["end_stop_thickness"]
    lower = lower + box_contract(
        bf["left_fence_x"][0], bf["left_fence_x"][1],
        bf["left_fence_y_span"][0], bf["left_fence_y_span"][1],
        cz0 - ov, bf_top,
    )
    lower = lower + box_contract(
        bf["right_fence_x"][0], bf["right_fence_x"][1],
        bf["right_fence_y_span"][0], bf["right_fence_y_span"][1],
        cz0 - ov, bf_top,
    )
    lower = lower + box_contract(
        bf["top_end_stop_x_span"][0], bf["top_end_stop_x_span"][1],
        bat_y0 - es_t, bat_y0,
        cz0 - ov, bf_top,
    )
    lower = lower + box_contract(
        bf["bottom_end_stop_x_span"][0], bf["bottom_end_stop_x_span"][1],
        bat_y1, bat_y1 + es_t,
        cz0 - ov, bf_top,
    )

    # Integrated belt clip on -Z face (anchored on perimeter side pillars bypassing LiPo cell)
    bc = ef["belt_clip"]
    z_clip_ext = dim["clip"]["z_extreme_est"]
    anc_y0, anc_y1 = bc["anchor_y_bounds"]
    pillar_w = bc["side_pillar_width_x"]
    bridge_t = bc["bridge_thickness_z"]
    arm_cx = bc["arm_center_x"]
    arm_w = bc["arm_width_x"]
    arm_t = bc["arm_thickness_z"]
    hook_y0, hook_y1 = bc["hook_y_bounds"]
    hook_h = bc["hook_height_z"]

    lower = lower + box_contract(ox0, ox0 + pillar_w, anc_y0, anc_y1, z_clip_ext, oz0 + ov)
    lower = lower + box_contract(ox1 - pillar_w, ox1, anc_y0, anc_y1, z_clip_ext, oz0 + ov)
    lower = lower + box_contract(ox0, ox1, anc_y0, anc_y1, z_clip_ext, z_clip_ext + bridge_t)
    lower = lower + box_contract(
        arm_cx - arm_w / 2.0, arm_cx + arm_w / 2.0,
        anc_y0, bc["y_bounds"][1],
        z_clip_ext, z_clip_ext + arm_t,
    )
    lower = lower + box_contract(
        arm_cx - arm_w / 2.0, arm_cx + arm_w / 2.0,
        hook_y0, hook_y1,
        z_clip_ext + arm_t - ov, z_clip_ext + arm_t + hook_h,
    )

    # =========================================================================
    # 3. SW1 SIDE-KEY PLUNGER (flush at outer -X wall, captive inner flange)
    # =========================================================================
    btn_cap = box_contract(
        sk["button_outer_x"],
        sk["button_flange_x_outer"] + ov,
        sk_cy - sk["button_cap_width_y"] / 2.0,
        sk_cy + sk["button_cap_width_y"] / 2.0,
        sk_cz - sk["button_cap_height_z"] / 2.0,
        sk_cz + sk["button_cap_height_z"] / 2.0,
    )
    btn_flange = box_contract(
        sk["button_flange_x_outer"],
        sk["button_flange_x_inner"],
        sk_cy - sk["button_flange_width_y"] / 2.0,
        sk_cy + sk["button_flange_width_y"] / 2.0,
        sk_cz - sk["button_flange_height_z"] / 2.0,
        sk_cz + sk["button_flange_height_z"] / 2.0,
    )
    btn_nib = box_contract(
        sk["button_flange_x_inner"] - ov,
        sk["button_nib_x_tip"],
        sk_cy - sk["button_nib_width_y"] / 2.0,
        sk_cy + sk["button_nib_width_y"] / 2.0,
        sk_cz - sk["button_nib_height_z"] / 2.0,
        sk_cz + sk["button_nib_height_z"] / 2.0,
    )
    sw1_button = btn_cap + btn_flange + btn_nib

    return {
        "upper_shell": upper,
        "lower_shell": lower,
        "sw1_button": sw1_button,
    }


def export_and_verify(dim: dict[str, Any], parts: dict[str, Part], out_dir: Path = OUTPUT_DIR) -> None:
    """Export STEP/STL files and perform round-trip CAD geometry & NFC wall checks."""
    out_dir.mkdir(parents=True, exist_ok=True)
    stl_tol = dim["enclosure_features"]["cad_export"]["stl_tolerance"]
    file_map = {
        "upper_shell": "enclosure_c_upper",
        "lower_shell": "enclosure_c_lower",
        "sw1_button": "enclosure_c_button",
    }

    reloaded: dict[str, Part] = {}
    for key, stem in file_map.items():
        part = parts[key]
        assert part.is_valid, f"{key} solid is invalid!"
        solids = part.solids()
        assert len(solids) == 1, f"{key} expected 1 solid, got {len(solids)}"

        step_path = out_dir / f"{stem}.step"
        stl_path = out_dir / f"{stem}.stl"
        export_step(part, step_path)
        if not export_stl(part, stl_path, tolerance=stl_tol):
            raise RuntimeError(f"STL export failed for {key}")
        assert step_path.stat().st_size > 0 and stl_path.stat().st_size > 0

        loaded = import_step(step_path)
        assert loaded.is_valid and len(loaded.solids()) == 1
        assert math.isclose(loaded.volume, part.volume, rel_tol=1e-6)
        reloaded[key] = loaded
        bb = loaded.bounding_box()
        print(
            f"[EXPORT] {stem}: vol={loaded.volume:.2f} mm^3 | "
            f"bbox X=[{bb.min.X:.2f},{bb.max.X:.2f}] Y=[{bb.min.Y:.2f},{bb.max.Y:.2f}] "
            f"Z=[{bb.min.Z:.2f},{bb.max.Z:.2f}] | "
            f"STEP={step_path.stat().st_size}B STL={stl_path.stat().st_size}B"
        )

    asm = Compound(children=[parts["upper_shell"], parts["lower_shell"], parts["sw1_button"]])
    asm_path = out_dir / "enclosure_c_assembly.step"
    export_step(asm, asm_path)
    asm_loaded = import_step(asm_path)
    assert len(asm_loaded.solids()) == 3
    asm_bb = asm_loaded.bounding_box()
    print(
        f"[EXPORT] enclosure_c_assembly.step: solids=3 | "
        f"bbox X=[{asm_bb.min.X:.2f},{asm_bb.max.X:.2f}] ({asm_bb.size.X:.2f}) "
        f"Y=[{asm_bb.min.Y:.2f},{asm_bb.max.Y:.2f}] ({asm_bb.size.Y:.2f}) "
        f"Z=[{asm_bb.min.Z:.2f},{asm_bb.max.Z:.2f}] ({asm_bb.size.Z:.2f}) | "
        f"STEP={asm_path.stat().st_size}B"
    )

    # Verify outer envelope dimensions match SSOT exactly
    assert math.isclose(asm_bb.size.X, dim["outer"]["width"], abs_tol=1e-4)
    assert math.isclose(asm_bb.size.Y, dim["outer"]["length"], abs_tol=1e-4)
    assert math.isclose(asm_bb.size.Z, dim["clip"]["total_thickness_with_clip_est"], abs_tol=1e-4)
    shell_z_max = reloaded["upper_shell"].bounding_box().max.Z
    assert math.isclose(shell_z_max, dim["outer"]["z_bounds"][1], abs_tol=1e-4)
    shell_only_thk = shell_z_max - dim["outer"]["z_bounds"][0]
    assert math.isclose(shell_only_thk, dim["outer"]["thickness"], abs_tol=1e-4)

    # Volumetric measurement of NFC window thickness across full R=keepout_radius disk
    nfc = dim["nfc"]
    nfc_r = nfc["keepout_radius"]
    nfc_nom = nfc["window_thickness"]["nominal"]
    nfc_max = nfc["window_thickness"]["finished_max"]
    probe_z0 = dim["cavity"]["z_bounds"][1] - dim["wall"]
    probe_z1 = dim["outer"]["z_bounds"][1] + dim["wall"]
    nfc_probe = cyl_contract(nfc["center"]["x"], nfc["center"]["y"], nfc_r, probe_z0, probe_z1)
    nfc_thk_measured = (reloaded["upper_shell"] & nfc_probe).volume / (math.pi * nfc_r * nfc_r)
    assert math.isclose(nfc_thk_measured, nfc_nom, abs_tol=1e-4)
    assert nfc_thk_measured + nfc["window_thickness"]["tolerance_and_finish_max"] <= nfc_max + 1e-9
    print(
        f"[CAD-MEASURE] NFC window thickness (full R={nfc_r:.1f} mm disk) = "
        f"{nfc_thk_measured:.4f} mm nominal (<= {nfc_max:.2f} mm finished max with "
        f"+{nfc['window_thickness']['tolerance_and_finish_max']:.2f} mm budget)"
    )

    # Verify upper/lower/button pairwise non-interference (zero intersection volume)
    for a_name, b_name in (
        ("upper_shell", "lower_shell"),
        ("upper_shell", "sw1_button"),
        ("lower_shell", "sw1_button"),
    ):
        vol = (reloaded[a_name] & reloaded[b_name]).volume
        dist = reloaded[a_name].distance(reloaded[b_name])
        assert vol < 1e-6, f"Self-interference between {a_name} and {b_name}: vol={vol}"
        print(f"[CAD-MEASURE] {a_name} <-> {b_name}: intersect_vol={vol:.6f} mm^3, min_dist={dist:.4f} mm")


def main() -> None:
    dim = load_enclosure_dims()
    print(f"[SSOT] Loaded {DIMS_PATH.name} v{dim['version']} ({dim['status']}, variant={dim['variant']})")
    parts = build_enclosure(dim)
    export_and_verify(dim, parts)
    print("[PASS] Plan C parametric enclosure CAD generated and verified.")


if __name__ == "__main__":
    main()
