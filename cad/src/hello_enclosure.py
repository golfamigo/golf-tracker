"""Open test shell. The outside NFC face lies flat at Z=0."""
import json
from math import isclose, pi
from pathlib import Path

from build123d import Circle, Pos, RectangleRounded, export_step, export_stl, extrude, import_step

cad = Path(__file__).resolve().parents[1]
d = json.loads((cad.parent / "shared/enclosure_dims.json").read_text())
pcb = d["pcb"]
x = pcb["length"] + 2 * d["clearance"]
y = pcb["width"] + 2 * d["clearance"]
w, h, r = d["wall"], d["internal_height"], d["corner_radius"]
face, radius = d["nfc_face"], d["nfc_diameter"] / 2
if not (d["units"] == "mm" and 0 < face <= 1.5 and face < w < r
        and 0 < radius < min(x, y) / 2 and h > pcb["thickness"]):
    raise ValueError("Invalid enclosure dimensions")

outer = extrude(RectangleRounded(x + 2*w, y + 2*w, r), amount=h+w)
cavity = Pos(Z=w) * extrude(RectangleRounded(x, y, r-w), amount=h+1)
recess = Pos(Z=face) * extrude(Circle(radius), amount=w)
shell = outer - cavity - recess

out = cad / "output"
out.mkdir(exist_ok=True)
step = out / "test_box.step"
stl = out / "test_box.stl"
export_step(shell, step)
if not export_stl(shell, stl, tolerance=0.02):
    raise RuntimeError("STL export failed")
for path in (step, stl):
    assert path.stat().st_size > 0
    print(path.name, path.stat().st_size, "bytes")

part = import_step(step)
assert part.is_valid and len(part.solids()) == 1
assert isclose(part.volume, shell.volume, rel_tol=1e-7)
# Measure the whole sensing disk and a reference patch of the surrounding floor.
for center, probe_radius, target in ((0, radius, face), ((radius + x/2)/2, 1, w)):
    probe = Pos(center, 0, -1) * extrude(Circle(probe_radius), amount=h+w+2)
    measured = (part & probe).volume / (pi * probe_radius**2)
    print("x=%g mm, thickness=%.4f mm" % (center, measured))
    assert isclose(measured, target, abs_tol=1e-5)
