"""Read-only audit of this Rev.1 EasyEDA Pro project and its review exports.

Run with Python 3.10+ from any directory. Supports the unrotated, named
single-segment nets in this revision. Reject other topologies explicitly.
"""
from collections import Counter, defaultdict
import csv
import hashlib
import json
import re
import runpy
from pathlib import Path
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parent
SOURCE = ROOT / "GolfRev1.epro2"


def require(condition, message):
    if not condition:
        raise ValueError(message)


def read_source():
    with ZipFile(SOURCE) as z:
        require(z.testzip() is None, "ZIP CRC")
        title = json.loads(z.read("project2.json"))["title"]
        data = z.read(title + ".epru").decode("utf8")
    docs = {}
    ticket = 0
    for line in data.splitlines():
        require(line.endswith("|"), "record delimiter")
        h, b = map(json.loads, line[:-1].split("||", 1))
        require(h["ticket"] > ticket, "ticket order")
        ticket = h["ticket"]
        if h["type"] == "DOCHEAD":
            key = b["uuid"]
            require(key not in docs, "duplicate document")
            rows = {}
            docs[key] = (b["docType"], rows)
        else:
            key = h["id"]
            require(key not in rows, "duplicate item")
            rows[key] = (h["type"], b)
    return docs


def attributes(rows):
    out = defaultdict(dict)
    for kind, a in rows.values():
        if kind == "ATTR":
            host = a["parentId"]
            if a["key"] == "NO_CONNECT":
                component, pin = host.split("-")
                require(rows[component][0] == "COMPONENT" and pin and a["value"] == "yes", host)
                require(not out[host], "duplicate NC")
                out[host]["NO_CONNECT"] = "yes"
                continue
            require(host in rows and a["key"] not in out[host], "orphan / duplicate attribute")
            out[host][a["key"]] = a["value"]
    return out


def extract(docs):
    symbols, devices, pages = {}, {}, []
    for key, (kind, rows) in docs.items():
        meta = rows["META"][1]
        if kind == "SYMBOL":
            attrs = attributes(rows)
            pins = {}
            for child, (t, b) in rows.items():
                if t == "PIN":
                    pid = b["partId"]
                    require(rows[pid][0] == "PART", "missing part")
                    num = attrs[child]["Pin Number"]
                    require(num not in pins, "duplicate physical pin")
                    pins[num] = (pid, attrs[child]["Pin Name"], b["x"], b["y"], child)
            symbols[key] = pins
        elif kind == "DEVICE":
            devices[key] = meta["attributes"]
        elif kind == "SCH_PAGE":
            require(docs[meta["schematic"]][0] == "SCH", "sheet owner")
            pages.append((meta["zIndex"], rows))
        elif kind == "SCH":
            require(docs[meta["board"]][0] == "BOARD", "board")
    require(sorted(i for i, _ in pages) == list(range(1, 11)), "page set")
    parts, terminals, nets = {}, {}, defaultdict(set)
    for i, rows in sorted(pages):
        attrs = attributes(rows)
        wire, endpoints, used = {}, set(), set()
        for kind, b in rows.values():
            if kind != "LINE":
                continue
            w = b["lineGroup"]
            require(rows[w][0] == "WIRE" and w not in used, "wire topology changed")
            used.add(w)
            x, y = b["startX"], b["startY"]
            ex, ey = b["endX"], b["endY"]
            require(y == ey and abs(x - ex) == 30 and not (x % 10 or ex % 10 or y % 10), "unexpected segment")
            points = {(p, y) for p in range(min(x, ex), max(x, ex) + 1)}
            require(endpoints.isdisjoint(points), "overlapping wires")
            endpoints.update(points)
            wire[x, y] = attrs[w]["NET"]
        require(len(used) == sum(t == "WIRE" for t, _ in rows.values()), "empty wire")
        pads = set()
        nc = {k for k, a in attrs.items() if "NO_CONNECT" in a}
        for child, (kind, b) in rows.items():
            if kind != "COMPONENT":
                continue
            a = attrs[child]
            ref = a["Designator"]
            require(ref not in parts and not b["isMirror"] and not b["rotation"], ref)
            dev = devices[a["Device"]]
            for k in ("Symbol", "Footprint", "Manufacturer Part", "Supplier Part", "Origin Footprint"):
                require(dev[k] == a[k], ref + " " + k)
            footprint = a["Footprint"]
            require(json.loads(b["attrs"]["FootprintName"])["uuid"] == footprint, ref)
            fkind, drawing = docs[footprint]
            require(fkind == "FOOTPRINT", ref + " missing footprint")
            require(drawing["META"][1]["title"] == a["Origin Footprint"], ref)
            pad_set = {pad["num"] for t, pad in drawing.values() if t == "PAD"}
            require(pad_set == set(symbols[a["Symbol"]]), ref + " footprint pin set")
            parts[ref] = (i, a)
            for pin, (pid, name, dx, dy, pin_id) in symbols[a["Symbol"]].items():
                pos = (b["x"] + dx, b["y"] + dy)
                require(pos not in pads and pid == b["partId"], ref + " pad " + pin)
                pads.add(pos)
                net = wire.pop(pos, "-")
                require(net != "-" or pos not in endpoints, "pin on segment")
                if net == "-":
                    key = child + "-" + pin_id
                    require(key in nc, ref + "." + pin + " missing NC")
                    nc.remove(key)
                label = ref + "." + pin
                terminals[label] = (str(i), ref, pin, name, net)
                if net != "-":
                    nets[net].add(label)
        require(not nc, "orphan NC")
        require(not wire, "unconnected wire on sheet " + str(i))
    for k, v in nets.items():
        require(len(v) > 1, "orphan net " + k)
    return parts, terminals, dict(nets)


def rows_csv(name):
    with (ROOT / name).open(encoding="utf-8-sig", newline="") as f:
        return list(csv.DictReader(f))


def check_protel(parts, nets):
    """Compare all physical endpoints against the desktop editor's Protel2 export."""
    data = (ROOT / "EasyEDA-Protel2.net").read_text("utf8")
    require(data.startswith("PROTEL NETLIST 2.0\n"), "Protel header")
    refs = re.findall(r"^DESIGNATOR\n([^\n]+)\n", data, re.M)
    require(Counter(refs) == Counter(parts.keys()), "Protel references")
    groups = {}
    for body in re.findall(r"^\(\n(.*?)\n\)$", data, re.M | re.S):
        name, *connections = body.splitlines()
        endpoints = [s.split()[0].replace("-", ".", 1) for s in connections]
        require(name not in groups and len(set(endpoints)) == len(endpoints), name)
        groups[name] = set(endpoints)
    require(groups == nets, "native Protel2 endpoints")
    package_rows = rows_csv("library-pads.csv")
    require(len(package_rows) == 66, "library inventory")
    by_code = {r["JLC"]: r for r in package_rows}
    require(set(by_code) == {a["Supplier Part"] for _, a in parts.values() if a["Supplier Part"]},
            "supplier coverage")
    return by_code


def check():
    parts, terms, nets = extract(read_source())
    model = runpy.run_path(str(ROOT.parent / "power_limits.py"))
    for ref, value in zip(("R26", "R27", "R28", "R29", "R30", "R31"),
                          ("100kΩ", f"{model['R27_K']}kΩ", "5.1kΩ", "100kΩ", "1MΩ", "200kΩ")):
        require(parts[ref][1]["Value"] == value, ref + " / U4 divider")
    for ref, part in (("Q1", "C110499"), ("Q2", "C110499"),
                      ("R8", "C2095758"), ("R34", "C2095758")):
        require(parts[ref][1]["Supplier Part"] == part, ref + " / drop model")
    csv_pins = rows_csv("pins.csv")
    require(Counter(tuple(t.values()) for t in csv_pins) == Counter(terms.values()), "pin export")
    got, refs = {}, set()
    mode = ""
    for line in (ROOT / "GolfRev1.net").read_text("utf8").splitlines():
        if line.startswith("*SIGNAL* "):
            key = line.split()[1]
            require(key not in got, key)
            got[key] = set()
        elif line.startswith("*"):
            mode = line
        elif line and mode == "*NET*":
            got[key].update(line.split())
        elif line and mode == "*PART*":
            refs.add(line.split()[0])
    require(refs == set(parts) and got == nets and mode == "*END*", "PADS export")
    vendor = check_protel(parts, nets)
    bought = Counter()
    for b in rows_csv("BOM.csv"):
        if b["Fit"] == "EXTERNAL":
            continue
        group = b["References"].split()
        require(len(group) == int(b["Qty"]), "quantity")
        for ref in group:
            a = parts[ref][1]
            for field, attr in [("MPN", "Manufacturer Part"), ("JLC", "Supplier Part"),
                                ("Fit", "Population")]:
                require(a[attr] == b[field], ref + " " + field)
            if b["Fit"] != "PCB":
                lib = vendor[b["JLC"]]
                require(lib["MPN"] == b["MPN"] and lib["Package"] == b["Package"], ref)
                if lib["Result"] in ("MATCH", "CUSTOM"):
                    actual = {k.split(".")[1] for k, row in terms.items() if row[1] == ref}
                    require(actual == set(lib["Pads"].split()), ref + " library pads")
                    require(lib["Footprint"] == a["Origin Footprint"], ref + " footprint")
                else:
                    raise ValueError(ref + " missing pads")
                require(b["JLC"] and int(b["Stock"]) >= len(group), ref + " snapshot")
            bought[ref] += 1
    require(bought == Counter(parts.keys()), "BOM coverage")
    data = json.loads((ROOT.parent.parent / "shared/hardware_pins.json").read_text("utf8"))
    require(data["version"] == "2.0.0" and data["mcu"] == parts["U7"][1]["Manufacturer Part"]
            and data["flash_mb"] == 16 and data["gnss"]["v_bckp"] and data["power"]["vbus_wake"],
            "contract / N16")
    io = {}
    for _, ref, _, name, net in terms.values():
        if ref == "U7" and name.startswith("IO"):
            io[int(name[2:])] = net
    io.update({43: terms["U7.37"][-1], 44: terms["U7.36"][-1]})
    assigned = set()
    for path, net in zip(
        "usb_otg.dm usb_otg.dp nfc.spi.sck nfc.spi.mosi nfc.spi.miso nfc.spi.cs nfc.lpcd_irq gnss.uart_tx gnss.uart_rx gnss.pps gnss.en imu.i2c_sda imu.i2c_scl imu.int passive_buzzer_pwm power.pwr_key power.pwr_hold power.vbus_det power.battery_adc power.usb_en1 power.usb_en2 service.uart0_tx service.uart0_rx service.boot service.download_low".split(),
        "USB_DM USB_DP SCK MOSI MISO BSS IRQ GN_TX GN_RX PPS G_EN SDA SCL INT1 PWM KEY HOLD DET ADC EN1 EN2 TX0 RX0 BOOT STR46".split(),
        strict=True,
    ):
        v = data
        for field in path.split("."):
            v = v[field]
        require(type(v) is int and v not in assigned and io[v] == net, path)
        assigned.add(v)
    require(data["service"]["reset"] == terms["U7.3"][-1] == "EN", "reset")
    for pin, net in {"U7.41": "GND", "U7.26": "STR45", "U7.15": "-", "U12.6": "GBAT",
                     "U13.3": "I", "U13.2": "I", "U11.20": "GND", "U2.15": "-",
                     "U8.3": "N_ON", "U9.3": "I_ON", "U10.3": "G_ON"}.items():
        require(terms[pin][-1] == net, pin)
    for a, b in {
        "R4": ("DM_C", "USB_DM"), "R5": ("DP_C", "USB_DP"),
        "R15": ("EN1", "EN1_B"), "R17": ("EN2", "EN2_B"),
        "R33": ("EN_LOCK", "EN"), "R53": ("HOLD", "N_ON"),
        "R57": ("HOLD", "I_ON"), "R61": ("G_EN", "G_ON"),
        "R64": ("BSS", "BSS_N"), "R65": ("SCK", "SCK_N"),
        "R66": ("MOSI", "MOSI_N"), "R67": ("MISO", "MISO_N"),
        "R68": ("IRQ", "IRQ_N"), "R76": ("GN_TX", "RXD_G"),
        "R77": ("GN_RX", "TXD_G"), "R78": ("PPS", "PPS_G"),
        "R80": ("SDA", "SDA_I"), "R82": ("SCL", "SCL_I"),
        "R84": ("INT1", "INT_I"), "R89": ("PWM", "PWM_B"),
    }.items():
        require(tuple(terms[a + "." + p][-1] for p in "12") == b, a + " isolation")
        require(parts[a][1]["Value"] == "0Ω", a + " resistance")
    for ref, mapping in {
        "J1": {"A6": "DP_C", "B6": "DP_C", "A7": "DM_C", "B7": "DM_C",
               "A1B12": "GND", "B1A12": "GND", "A4B9": "VRAW", "B4A9": "VRAW",
               "1": "GND", "2": "GND", "3": "GND", "4": "GND"},
        "J2": {1: "PACK", 3: "GND", 4: "-", 5: "-"},
        "J5": {1: "GND", 2: "COAX", 3: "GND"},
        "U2": {4: "CE_N", 5: "EN2_B", 6: "EN1_B"},
        "U11": {27: "IRQ_N", 29: "BSS_N", 30: "SCK_N", 31: "MOSI_N", 32: "MISO_N"},
        "U12": {2: "TXD_G", 3: "RXD_G", 4: "PPS_G", 8: "G", 14: "VCC_RF"},
        "U13": {1: "SCL_I", 4: "SDA_I", 12: "INT_I"},
        "U14": {2: "PWM_B", 4: "DRV"}, "U6": {1: "DET", 6: "M"},
        "SW1": {1: "M", 2: "SW_KEY", 3: "M", 4: "SW_KEY"}, "R86": {1: "SW_KEY", 2: "KEY"},
        "R45": {1: "ADC_TOP", 2: "ADC"}, "R46": {1: "ADC", 2: "GND"},
        "J3": dict(enumerate("GND M TX0 RX0 BOOT EN STR46".split(), 1))
    }.items():
        for pad, net in mapping.items():
            require(terms[f"{ref}.{pad}"][-1] == net, f"{ref}.{pad} endpoint")
    bridges = {a["Function"].split()[0] for _, a in parts.values()
               if a["Function"].endswith("current break")}
    require(bridges == {"J_" + k for k in "USB BAT SYS AON M N I G BK ANT BZ".split()},
            "measurement bridges")
    for i in range(1, 86):
        require(f"TP{i}.1" in terms and terms[f"TP{i}.1"][-1] != "-", f"TP{i}")
    print(f"{len(parts)} parts, {len(terms)} pins, {len(nets)} nets, {len(assigned)} GPIO")
    print(SOURCE.name, hashlib.sha256(SOURCE.read_bytes()).hexdigest())


if __name__ == "__main__":
    check()
