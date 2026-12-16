import json
from pathlib import Path

from build123d import Box, export_step, import_step

root = Path(__file__).resolve().parent
dims = json.loads((root.parent / "shared/enclosure_dims.json").read_text())
pcb = dims["pcb"]
assert dims["units"] == "mm" and 0 < dims["nfc_face"] <= 1.5
margin = 2 * (dims["wall"] + dims["clearance"])
envelope = Box(pcb["length"] + margin, pcb["width"] + margin,
               dims["internal_height"] + dims["wall"] + dims["nfc_face"])
out = root / "out" / "envelope.step"
out.parent.mkdir(exist_ok=True)
export_step(envelope, out)
assert abs(import_step(out).volume - envelope.volume) < 1e-5
print("Hello CAD", out, round(envelope.volume, 3), "mm^3")
