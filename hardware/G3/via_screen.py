"""Fixed-centre through-via screening for HW-5. Not a router or native DRC."""
import json
import math
import runpy
from collections import Counter, defaultdict
from itertools import combinations
from pathlib import Path

MM = .0254
EPS = 1e-5


def lands(docs, board):
    attrs = defaultdict(dict)
    for a in board["ATTR"].values():
        attrs[a["parentId"]][a["key"]] = a["value"]
    nets = {tuple(json.loads(key)[1:3]): a["padNet"] for key, a in board["PAD_NET"].items()}
    for oid, c in board["COMPONENT"].items():
        fp = docs[attrs[oid]["Footprint"]][1]
        angle = math.radians(c["angle"])
        co, si = math.cos(angle), math.sin(angle)

        def transform(u, v):
            return (c["x"] + u*co - v*si)*MM, (c["y"] + u*si + v*co)*MM

        for p in fp["PAD"].values():
            pad = p["defaultPad"]
            if "path" in pad:
                xy = [a for a in pad["path"] if not isinstance(a, str)]
                w, h = (max(axis)-min(axis) for axis in (xy[::2], xy[1::2]))
            else:
                w, h = pad["width"], pad["height"]
            if (c["angle"] + p["padAngle"]) % 180:
                w, h = h, w
            yield (nets[oid, p["num"]], "PTH" if p["layerId"] == 12 else "pad",
                   *transform(p["centerX"], p["centerY"]), w*MM/2, h*MM/2)
        for fill in fp["FILL"].values():
            if fill["layerId"] == 12:
                for shape, x, y, r in fill["path"]:
                    if shape != "CIRCLE":
                        raise ValueError("inspect non-circular NPTH")
                    yield ("", "NPTH", *transform(x, y), r*MM, r*MM)


def screen(board, pads, hole, diameter):
    vias = [(v["netName"], v["centerX"]*MM, v["centerY"]*MM)
            for v in board["VIA"].values()]
    traces = [(t["netName"], t["startX"]*MM, t["startY"]*MM,
               (t["endX"]-t["startX"])*MM, (t["endY"]-t["startY"])*MM,
               t["width"]*MM/2) for t in board["LINE"].values()]
    gap = max(diameter/2+.105, hole/2+.20) - EPS
    flags = defaultdict(set)
    for (i, (n, x, y)), (j, (m, u, v)) in combinations(enumerate(vias), 2):
        if math.hypot(x-u, y-v) < (diameter+.105 if n != m else hole+.25) - EPS:
            flags[i].add("via")
            flags[j].add("via")
    for i, (net, x, y) in enumerate(vias):
        for n, kind, u, v, w, h in pads:
            dist = math.hypot(max(0, abs(x-u)-w), max(0, abs(y-v)-h))
            if kind == "NPTH":
                if dist < gap+.21:
                    flags[i].add(kind)
            elif n != net and dist < gap:
                flags[i].add(kind)
            elif dist < hole/2+.13-EPS:
                flags[i].add("pad proximity")
        for n, u, v, dx, dy, radius in traces:
            if n == net or abs(x-u) > abs(dx)+radius+gap:
                continue
            frac = max(0, min(1, ((x-u)*dx+(y-v)*dy)/(dx*dx+dy*dy)))
            if math.hypot(x-u-frac*dx, y-v-frac*dy) < radius+gap:
                flags[i].add("track")
                break
    counts = Counter(k for group in flags.values() for k in group)
    print(f"{hole:.2f}/{diameter:.2f} mm: {len(flags)}/{len(vias)} flagged, "
          f"GND {sum(vias[i][0] == 'GND' for i in flags)}", dict(sorted(counts.items())))


if __name__ == "__main__":
    data = runpy.run_path(str(Path(__file__).with_name("check.py")))["project"]()
    pcb, = [d for kind, d in data.values() if kind == "PCB"]
    pads = list(lands(data, pcb))
    for drill, copper in ((.15, .35), (.20, .45)):
        screen(pcb, pads, drill, copper)
