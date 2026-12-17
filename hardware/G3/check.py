"""Offline HW-4 release checks. Python 3.10+, standard library only."""
import csv
import hashlib
import json
import math
import re
from collections import Counter, defaultdict
from itertools import combinations
from pathlib import Path
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parent
EPS = 0.0002


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def read_csv(file):
    with (ROOT / file).open(encoding="utf-8-sig", newline="") as stream:
        return list(csv.DictReader(stream))


def index(rows, key):
    result = {r[key]: r for r in rows}
    require(len(result) == len(rows), f"duplicate {key}")
    return result


def rect(x, y):
    return x[0], y[0], x[1], y[1]


def inside(box, boundary):
    return all(a >= b - EPS for a, b in zip(box[:2], boundary[:2])) and all(
        a <= b + EPS for a, b in zip(box[2:], boundary[2:]))


def overlap(a, b):
    return min(a[2], b[2]) - max(a[0], b[0]) > EPS and min(
        a[3], b[3]) - max(a[1], b[1]) > EPS


def check_enclosure(dim, cpl, bounds):
    version = dim["version"]
    require(isinstance(version, str) and re.fullmatch(r"2\.[0-9]+\.[0-9]+", version)
            and dim["variant"] == "C" and dim["units"] == "mm",
            "require C / enclosure_dims 2.x mm")
    pcb, it, wifi = dim["pcb"], dim["interfaces"], dim["wifi_keepout"]
    nfc, pack = dim["nfc"], dim["battery_envelope"]
    front = dim["z_height_limits"]["front_pos_z_from_pcb_top"]
    rear = dim["z_height_limits"]["back_neg_z_from_pcb_bottom"]
    require(pcb["top_cutout"]["x"] == [14,30] and pcb["top_cutout"]["y"] == [0,8]
            and pcb["top_cutout"]["inner_corner_radius_max"] >= .8
            and pcb["corner_radius_min"] <= 1.6, "top cutout or corner radius")
    require((pcb["width"], pcb["length"], pcb["thickness"]) == (44, 68, 1.6), "profile")
    mount = pcb["mounting"]["edge_support_keepout_width"]
    tail = wifi["non_wifi_y_max"]
    bat = rect(pack["window_x"], pack["window_y"])
    cut, plug = pcb["top_cutout"], it["battery_connector"]
    notch = plug["wire_pass_notch_proposed"]
    require(notch["x"] == [0,2.5] and notch["y"] == [44,50.5], "harness notch")
    extract = rect(plug["extraction_clear_x"], plug["extraction_clear_y"])
    voids = [(r["x"][0]-.5, r["y"][0]-.5, r["x"][1]+.5, r["y"][1]+.5)
             for r in (cut, notch)]
    require(set(cpl) == set(bounds) and len(cpl) == 289, "CPL coverage")
    body, pads = {}, {}
    for k, row in cpl.items():
        info = bounds[k]
        x, y = (float(row[a].removesuffix("mm")) for a in ("Ref X", "Ref Y"))
        require(row["Rotation"] == info["Rotation"], k + " envelope rotation")
        z, h = row["Layer"], float(info["Height"])
        require(z in ("T", "B") and info["Basis"] == "datasheet_estimate"
                and math.isfinite(h) and h >= 0, k + " height basis")
        require(h > 0 or k.startswith("TP") or k == "J3", k + " missing height")
        b = body[k] = tuple(v + float(info[a+"Rel"]) for a, v in
                            zip(("Left", "Top", "Right", "Bottom"), (x, -y, x, -y)))
        p = pads[k] = tuple(float(info["Pad"+a]) for a in ("Xmin","Ymin","Xmax","Ymax"))
        for region in (b, p):
            require(region[0] < region[2] and region[1] < region[3]
                    and inside(region, (0, 0, pcb["width"], pcb["length"])), k + " edge")
            require(not any(overlap(region, hole) for hole in voids), k + " notch/cutout")
            if k != "U7":
                require(region[3] <= tail + EPS, k + " Wi-Fi band")
            if k not in ("SW1", "J1"):
                require(inside(region, (mount, mount, pcb["width"]-mount, pcb["length"])),
                        k + " support")
            if z == "T":
                require(not overlap(region, extract), k + " plug extraction")
            else:
                require(not overlap(region, bat) and region[0] >= 3, k + " cell/coax")
        cx, cy = nfc["center"]["x"], nfc["center"]["y"]
        dist = math.hypot(max(b[0]-cx, 0, cx-b[2]), max(b[1]-cy, 0, cy-b[3]))
        if z == "T":
            cap = front["tall_connector_envelope_max" if k == "J2" else "general_non_nfc_max"]
            if dist < nfc["keepout_radius"]:
                cap = nfc["under_window_component_height_max"]
                require(not k.startswith(("J","SW")) and k not in ("U12","U7","BZ1"),
                        k + " metal or interface under NFC")
            if k.startswith("RT"):
                require(not overlap(p, bat), k + " through lead in battery")
        else:
            cap = rear["right_strip_and_top_ears_hard_max"]
            require(any(inside(b, window) and inside(p, window) for window in
                        [(35.5, 1.5, 42.5, 51), (3, 1.5, 13, 8), (31, 1.5, 42.5, 8)]),
                    k + " back strip/ear")
            # J1 row is front SMT. Only the two shell rows and locating holes reach back.
            for y_anchor in (23.675,32.325):
                require(not overlap(p,(36.19,y_anchor-.60,42.28,y_anchor+.60)), k+" J1 shell")
            for y_hole in (25.10,30.90):
                require(not overlap(p,(37.39,y_hole-.3,38.0,y_hole+.3)), k+" J1 locator")
        require(h <= cap + EPS, k + " height")
    for a, b in combinations(cpl, 2):
        if cpl[a]["Layer"] == cpl[b]["Layer"]:
            require(not overlap(body[a], body[b]), f"body collision {a} {b}")
    for spec in it.values():
        r = spec["ref"]
        require(cpl[r]["Layer"] == "T", r + " face")
        if "y_max" in spec:
            b = body[r]
            require(b[3] <= spec["y_max"] and
                    sorted([round(b[2]-b[0],3), round(b[3]-b[1],3)]) ==
                    sorted(spec["pad_strip_xy"]), "J3 access")
        else:
            require(inside(body[r], rect(spec.get("x",spec.get("proposed_x")),
                                         spec.get("y",spec.get("proposed_y")))), r + " interface")
            require(float(bounds[r]["Height"]) <= spec.get("height_max",
                    spec.get("mated_height_max",2 if r=="J4" else 0)) + EPS, r + " interface Z")
    mod, ant = wifi["module_body_on_pcb"], wifi["antenna_overhang"]
    require(inside(body["U7"],rect(mod["x"],mod["y"])) and
            float(bounds["U7"]["Height"]) <= mod["height_max"] and
            ant["y_max"][0] == pcb["length"] and ant["y_max"][1] == 74.5, "U7")
    require(body["U7"][1]-body["BZ1"][3] >= it["buzzer"]["min_gap_to_u7_y"], "BZ gap")
    require(pads["J1"][0] >= it["usb_c"]["back_anchor_x_min"]
            and abs(-float(cpl["J1"]["Ref Y"][:-2])-it["usb_c"]["mating_center_y"]) <= 1,
            "USB port")
    for k in ("U2","U5"):
        require(float(cpl[k]["Ref X"][:-2]) > pack["window_x"][1], k+" thermal centre")
    print("Envelope OK", len(body), "refs", Counter(r["Layer"] for r in cpl.values()),
          "body BZ1-U7 gap %.3f mm, pad projections %.3f mm" %
          (body["U7"][1]-body["BZ1"][3], pads["U7"][1]-pads["BZ1"][3]))


def project():
    with ZipFile(ROOT / "GolfRev1-C.epro2") as arc:
        require(arc.testzip() is None, "corrupt project")
        data = arc.read("GolfRev1.epru").decode()
    docs = {}
    for line in data.splitlines():
        head, body = map(json.loads, line.rstrip("|").split("||", 1))
        typ = head["type"]
        if typ == "DOCHEAD":
            doc = docs[body["uuid"]] = (body["docType"], defaultdict(dict))
        else:
            doc[1][typ][head["id"]] = body
    return docs


def check_board(cpl):
    docs = project()
    board, = [obj for kind, obj in docs.values() if kind == "PCB"]
    require({v["layerId"] for v in board["LAYER"].values()
             if v["layerType"] == "SIGNAL" and v["use"]} == {15,16}, "inner layers")
    require(len(board["POURED"]) == len(board["POUR"]) == 5, "repour before release")
    parts = defaultdict(dict)
    for a in board["ATTR"].values():
        parts[a["parentId"]][a["key"]] = a["value"]
    expected = {(r["Ref"],r["Pin"]):r["Net"] for r in read_csv("../G2/pins.csv")}
    actual, geom = {}, {}
    for oid, component in board["COMPONENT"].items():
        r = parts[oid]["Designator"]
        x, y, a, side = (component[key] for key in ("x","y","angle","layerId"))
        row = cpl[r]
        require(abs(float(row["Ref X"][:-2])-x*.0254) < EPS and
                abs(float(row["Ref Y"][:-2])-y*.0254) < EPS and
                int(row["Rotation"]) == a and row["Layer"] == {1:"T",2:"B"}[side],
                r + " board / CPL mismatch")
        footprint = docs[parts[oid]["Footprint"]][1]
        for pid, pad in footprint["PAD"].items():
            key = json.dumps(["PAD_NET",oid,pad["num"],pid],separators=(",",":"))
            net = board["PAD_NET"][key]["padNet"] or "-"
            require(expected.get((r,pad["num"])) == net, f"net {r}.{pad['num']} {net}")
            actual[r,pad["num"]] = net
            if r.startswith("TP") or r in ("J3","J4"):
                alpha = math.radians(a)
                dx, dy = pad["centerX"], pad["centerY"]
                geom[r,pad["num"]] = ((x+dx*math.cos(alpha)-dy*math.sin(alpha))*.0254,
                                       (y+dx*math.sin(alpha)+dy*math.cos(alpha))*.0254)
    require(actual == expected and len(parts) == len(cpl), "pad map")
    require(not any(t["layerId"] == 15 for t in board["LINE"].values()), "split L2")
    for t in board["VIA"].values():
        x,y = t["centerX"]*.0254, -t["centerY"]*.0254
        require(not ((6 < x < 33 and abs(y-10) < .689) or
                     (30.3+EPS < y < 48.1-EPS and 32.76 < x < 34.46)), "reference via")
    print("PCB OK",len(expected),"pin numbers",len(board["PAD_NET"]),"pads",
          len(set(actual.values())-{"-"}),"nets", len(board["VIA"]), "vias")
    return geom, actual


def check_fab(cpl, geom, actual):
    rows = read_csv("probe.csv")
    require(len(rows) == len(geom) == 94, "probe coverage")
    with ZipFile(ROOT/"Gerber-Drill.zip") as arc:
        def get(ext):
            filename, = [n for n in arc.namelist() if n.endswith("."+ext)]
            return arc.read(filename).decode("ascii")
        profile = get("GKO")
        for marker in ("X1400000Y-720000","X1480000Y-800000I80000","X3000000Y0",
                       "X4400000Y-6640000","X4240000Y-6800000I-160000",
                       "X0Y-5050000","X250000Y-4970000","X170000Y-4400000"):
            require(marker in profile, "outline mismatch "+marker)
        require(len(re.findall(r"^X",arc.read("Drill_PTH_Through.DRL").decode(),re.M)) == 495
                and len(re.findall(r"^X",arc.read("Drill_NPTH_Through.DRL").decode(),re.M)) == 4,
                "drill count")
        for ext in ["GTL","G1","G2","GBL","GKO"]:
            require("%FSLAX45Y45" in get(ext) and "M02*" in get(ext), ext)
        require(sum(t.endswith(".DRL") for t in arc.namelist()) == 2, "drill set")
        for side in ("T","B"):
            def flashes(layer):
                return [(int(x)/1e5,int(y)/1e5)
                        for x,y in re.findall(r"X(-?\d+)Y(-?\d+)D03",get("G"+side+layer))]
            mask, paste = flashes("S"), flashes("P")
            for p in rows:
                key = p["Ref"],p["Pad"]
                if cpl[key[0]]["Layer"] != side:
                    continue
                xy = geom[key]
                require(actual[key] == p["Net"] and p["Layer"] == side and
                        math.dist(xy,(float(p["X"]),-float(p["Y"]))) < .001, str(key))
                require(any(math.dist(xy, q) < .001 for q in mask)
                        and all(math.dist(xy, q) >= .001 for q in paste), "mask/paste "+str(key))
    bom = {k:(r["Fit"],r["Footprint"]) for r in read_csv("BOM.csv")
           if r["Fit"] != "EXTERNAL" for k in r["Designator"].split(",")}
    require(bom == {k:(r["Fit"],r["Footprint"]) for k,r in cpl.items()}, "BOM / CPL")
    print("Fabrication OK, 94 mask flashes, no matching paste flashes")


def main():
    dim = json.loads((ROOT/"../../shared/enclosure_dims.json").read_text("utf-8-sig"))
    cpl = index(read_csv("CPL.csv"),"Designator")
    check_enclosure(dim,cpl,index(read_csv("envelopes.csv"),"Ref"))
    check_fab(cpl,*check_board(cpl))
    report = json.loads((ROOT/"native.json").read_text("utf8"))
    for item in ("before","detailed"):
        r = report[item]
        require(r["state"] == "passed" and r["totalCount"] == r["failedItems"] == 0,
                "rerun native DRC")
    for name, digest in report["sha256"].items():
        require(hashlib.sha256((ROOT/name).read_bytes()).hexdigest() == digest,
                "refresh release evidence "+name)
    print("Recorded EasyEDA checks and exported hashes verified (not a new native DRC)")


if __name__ == "__main__":
    main()
