"""HW-8 body spacing in mm. Read-only. Run check.py first to verify the CPL."""
import argparse
import csv
import math
from collections import Counter
from itertools import combinations
from pathlib import Path

ROOT = Path(__file__).resolve().parent
MIN_MM = .40
EPS = 1e-9  # floating-point noise only


def rows(name):
    with (ROOT / name).open(encoding="utf-8-sig", newline="") as fp:
        return list(csv.DictReader(fp))


def index(data, key):
    result = {}
    for row in data:
        for ref in row[key].replace(",", " ").split():
            if ref in result:
                raise ValueError("duplicate " + ref)
            result[ref] = row
    return result


def rectangle(place, limit):
    """CPL local X/Y before rotation. Asymmetric origins have board-frame offsets."""
    rotation = int(place["Rotation"])
    locked = limit["RefRotation"]
    if rotation not in (0, 90, 180, 270) or (locked and rotation != int(locked)):
        raise ValueError("recheck orientation " + place["Designator"])
    x, y = (float(place["Ref " + k].removesuffix("mm")) for k in "XY")
    dx, dy = float(limit["DX_mm"]), float(limit["DY_mm"])
    w, h = float(limit["X0_mm"]), float(limit["Y0_mm"])
    if not all(map(math.isfinite, (x, y, dx, dy, w, h))) or min(w, h) <= 0:
        raise ValueError("invalid geometry " + place["Designator"])
    if (dx or dy) and not locked:
        raise ValueError("missing offset orientation")
    if rotation % 180:
        w, h = h, w
    return x + dx, -y + dy, w / 2, h / 2


def spacing(a, b):
    x, y, w, h = a
    u, v, r, s = b
    dx = abs(x - u) - w - r
    dy = abs(y - v) - h - s
    return math.hypot(max(0, dx), max(0, dy)), dx, dy


def scan(cpl, bom, limits):
    if set(cpl) != set(bom) or set(limits) != {k for k in bom if bom[k]["Fit"] != "PCB"}:
        raise ValueError("CPL / BOM / body reference mismatch")
    boxes = {}
    for ref, part in bom.items():
        place = cpl[ref]
        if place["Layer"] not in ("T", "B") or any(
                place[k] != part[k] for k in ("Fit", "Footprint")):
            raise ValueError("check CPL " + ref)
        if part["Fit"] == "PCB":
            continue  # exposed copper only
        limit = limits[ref]
        if (part["Fit"] not in ("FIT", "HAND", "DNP")
                or (part["Comment"], part["LCSC Part #"]) != (limit["MPN"], limit["JLC"])
                or not limit["Source"] or limit["Basis"] not in ("max", "family", "estimate", "lead")):
            raise ValueError("check body source " + ref)
        boxes[ref] = rectangle(place, limit)
    pairs = {}
    for a, b in combinations(sorted(boxes), 2):
        if cpl[a]["Layer"] != cpl[b]["Layer"]:
            continue
        gap, dx, dy = spacing(boxes[a], boxes[b])
        state = "DNP" if "DNP" in (cpl[a]["Fit"], cpl[b]["Fit"]) else "installed"
        pairs[a, b] = (gap, state, dx, dy)
    return pairs


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--strict", action="store_true",
                        help="fail even for documented exceptions or provisional dimensions")
    args = parser.parse_args()
    limits = index(rows("body-limits.csv"), "Refs")
    pairs = scan(index(rows("CPL.csv"), "Designator"),
                 index([r for r in rows("BOM.csv") if r["Fit"] != "EXTERNAL"],
                       "Designator"), limits)
    risks = {k: v for k, v in pairs.items() if v[0] < MIN_MM - EPS}
    notes = rows("spacing-exceptions.csv")
    listed = {(r["A"], r["B"]): r for r in notes}
    if len(notes) != len(listed):
        raise ValueError("duplicate exceptions")
    counts = Counter(r["Basis"] for r in limits.values())
    print(f"{len(limits)} bodies {dict(counts)}, {len(pairs)} same-side pairs")
    print(f"Below {MIN_MM:.2f} mm: {len(risks)}", dict(Counter(v[1] for v in risks.values())))
    print("pair        gap/mm    dx/mm    dy/mm  population  disposition")
    errors = []
    for key, (gap, state, dx, dy) in sorted(risks.items(), key=lambda p: p[1][0]):
        name = "-".join(key)
        note = listed.get(key, {})
        print(f"{name:11} {gap:7.5f} {dx:8.4f} {dy:8.4f}  {state:10}  {note.get('Status', 'NEW')}")
        if (gap <= EPS or note.get("Population") != state or not note.get("Reason", "").strip()
                or note.get("Gap_mm") != f"{gap:.5f}" or note.get("Status") != "PENDING"):
            errors.append(name)
    for key in (("Q2", "Q3"), ("Q4", "U3"), ("Q6", "U4"), ("F1", "U1")):
        print("-".join(key), f"{pairs[key][0]:.5f} mm")
        if pairs[key][0] < MIN_MM - EPS:
            errors.append("-".join(key))
    stale = sorted(set(listed) - set(risks))
    if errors or stale:
        raise SystemExit(f"contact, changed or undocumented: {errors}, stale: {stale}")
    # Separate advisory outside the task's universal 0.40 mm list.
    print("QFN neighbours within 1.00 mm (verify package category with DFM):")
    for key, (gap, state, _, _) in pairs.items():
        if gap < 1 - EPS and set(key) & {"U2", "U11"}:
            print("-".join(key), f"{gap:.5f} mm", state)
    print("Inventory matches. PENDING review, NOT assembly approval.")
    if args.strict and (risks or counts["estimate"] or counts["family"]):
        raise SystemExit("HOLD: resolve exceptions and provisional limits")


if __name__ == "__main__":
    main()
