"""Screening estimates, not simulation or measured performance. Python 3.10+."""
import heapq
import math
import runpy
from collections import defaultdict
from itertools import combinations
from pathlib import Path

project = runpy.run_path(str(Path(__file__).with_name("check.py")))["project"]


def ohms(width, h=.0994, t=.035, er=4.1):
    return 87 / math.sqrt(er + 1.41) * math.log(5.98*h / (.8*width+t))


def mm(v):
    return round(v*.0254, 3)


def path_estimate(docs, board, net, src, dst, amps):
    # Single conducting route. Plane and other losses are accounted for separately.
    graph = defaultdict(dict)
    ids = defaultdict(dict)
    rho = RHO
    start = stop = None

    def edge(a, b, r, length, via=0):
        if b not in graph[a] or graph[a][b][0] > r:
            graph[a][b] = graph[b][a] = (r, length, via)

    for attr in board["ATTR"].values():
        ids[attr["parentId"]][attr["key"]] = attr["value"]
    for t in board["LINE"].values():
        if t["netName"] != net:
            continue
        z = t["layerId"]
        x, y, u, v = [mm(t[k]) for k in ("startX","startY","endX","endY")]
        d = math.hypot(x-u,y-v)
        steps = max(1, round(10*max(abs(x-u),abs(y-v))))
        resistance = rho*d / (mm(t["width"])*(.0152 if z==16 else .035))
        last = x,y,z
        for i in range(1,steps+1):
            p = round(x+(u-x)*i/steps,3), round(y+(v-y)*i/steps,3),z
            edge(last,p,resistance/steps,d/steps)
            last=p
    for via in board["VIA"].values():
        if via["netName"] != net:
            continue
        x,y = mm(via["centerX"]), mm(via["centerY"])
        r = rho*1.6 / (math.pi*mm(via["holeDiameter"])*.018)
        for a,b in combinations((1,2,16),2):
            edge((x,y,a),(x,y,b),r,0,1)
    for oid,t in board["COMPONENT"].items():
        for pid,p in docs[ids[oid]["Footprint"]][1]["PAD"].items():
            name = ids[oid]["Designator"]+"."+p["num"]
            if name not in (src,dst):
                continue
            a=math.radians(t["angle"])
            dx,dy=p["centerX"],p["centerY"]
            x=mm(t["x"]+dx*math.cos(a)-dy*math.sin(a))
            y=mm(t["y"]+dx*math.sin(a)+dy*math.cos(a))
            node=(round(x*10)/10,round(y*10)/10,t["layerId"])
            # Q2 moved 0.06 mm within its unchanged fanout. Keep the actual
            # P_SAFE line endpoint inside pad 3; do not credit a grid step.
            if name == "Q2.3":
                endpoint = 25.6, -43.9, 1
                if endpoint not in graph or math.dist((x, y, node[2]), endpoint) > .15:
                    raise ValueError("recheck Q2 fanout")
                node = endpoint
            # Only rotations preserving local X on the chosen bottom passives are used.
            near=min((k for k in graph if k[2]==node[2]),key=lambda k:math.dist(k,node))
            if math.dist(near, node) >= .101:
                raise ValueError(f"{net} route misses {name}")
            if name==src:
                start=near
            else:
                stop=near
    if start is None or stop is None:
        raise ValueError(f"missing endpoint {src} or {dst}")
    queue=[(0,start,0,0)]
    seen=set()
    while queue:
        r,u,length,via=heapq.heappop(queue)
        if u==stop:
            print(f"{net:7s} {src:8s} {dst:7s} {length:6.2f} {via:2d} {amps:.3f} "
                  f"{r*1000:6.1f} {r*amps*1000:6.1f} {r*amps*amps*1000:6.1f}")
            return r
        if u not in seen:
            seen.add(u)
            for v,(dr,dl,dv) in graph[u].items():
                heapq.heappush(queue,(r+dr,v,length+dl,via+dv))
    raise ValueError(net+" has no complete centreline path")


RHO = 1.724e-5 * (1 + .00393*40)  # ohm mm, 60 C
limits = runpy.run_path(str(Path(__file__).resolve().parents[1] / "power_limits.py"))
CELL, FLOOR, TARGET, ETA = limits["CUTOFF_V"], 2.85, 2.95, .80
# Screening allocations, NOT supplier guarantees. See STACKUP.md.
HARNESS = .040 + .020 + .020  # PCM, both leads, both mated contacts
QPAIR = 2 * .045 * 1.40
JUMPER = .0055
U2_DROP = limits["U2_DROP"]
EXTRA = .002
FIELD, FAULT, SYNC = (limits[name] for name in ("FIELD", "FAULT", "SYNC"))


def return_path(board):
    # Bound by an assumed effective two-mm plane strip. No credit for
    # diagonal flow, parallel vias or the L1/L4 thermal pours.
    ground = {(mm(v["centerX"]), -mm(v["centerY"])) for v in board["VIA"].values()
              if v["netName"] == "GND"}
    a, b = (19.1, 43.3), (33., 20.2)
    if not {a, b, (19.7, 43.3), (33., 19.6)} <= ground:
        raise ValueError("recheck return launches")
    span = abs(a[0]-b[0]) + abs(a[1]-b[1])
    plane = RHO * span / (.0152 * 2)
    # 4 mm total launch allowance covers J2.3 and U5 EP spokes.
    launch = RHO * 4 / (.035 * .4)
    barrels = 2 * RHO * 1.6 / (math.pi * .15 * .018)
    print(f"GND L2 {span:.1f} mm / 2 mm effective: {plane*1000:.2f} mOhm, "
          f"spokes {launch*1000:.2f}, barrels {barrels*1000:.2f}")
    return plane + launch + barrels


def budget(paths, board):
    # Include all common ground in the BAT sense budget and count it once.
    k = 1 / .9**2
    front = sum(paths[n] for n in ("PACK", "PAIR", "P_SAFE", "BAT")) * k
    rear = (paths["OUT"] + paths["SYS"]) * k
    gnd = return_path(board) * k
    pre = HARNESS + QPAIR + JUMPER + front + gnd
    total = pre + rear + JUMPER
    hold = limits["uv_limits"]("hold")[2]
    cold = limits["uv_limits"]("cold")[2]
    start = CELL - limits["COLD_PACK_A"]*pre
    print(f"Loaded cell cutoff {CELL:.3f} V, pre-BAT / series ex U2 "
          f"{pre*1000:.2f} / {total*1000:.2f} mOhm")
    print(f"Cold before EN at {limits['COLD_PACK_A']*1000:.0f} mA pack: "
          f"BAT {start:.3f} vs {cold:.3f} V. Running BAT must exceed {hold:.3f} V.")
    if start <= cold:
        raise ValueError("cold release budget")
    print("Mode / mA rail / mA pack / mV: feed+Q+R8+Cu1+U2+R34+Cu2+GND "
          "/ BAT V / U5 V / margin to floor mV / min loaded cell V")
    for mode, rail in (("field", FIELD), ("bias-fault", FAULT),
                       ("sync-battery", SYNC), ("gnss-start", 100+150+2+5),
                       ("rf-budget", 100+180+112+2+16+5), ("save-only", 120)):
        amp = (rail/1000)*3.3/(FLOOR*ETA) + EXTRA
        losses = [amp*r for r in (HARNESS, QPAIR, JUMPER, front)]
        losses.extend([U2_DROP, amp*JUMPER, amp*rear, amp*gnd])
        vin = CELL - sum(losses)
        bat = CELL - amp*pre
        need = max(TARGET + sum(losses), hold + amp*pre)
        print(f"{mode:13s} {rail:3} {amp*1000:6.1f}  " +
              " ".join(f"{x*1000:5.1f}" for x in losses) +
              f"  {bat:.3f}  {vin:.3f}  {(vin-FLOOR)*1000:+.1f}  {need:.3f}")
        if amp > 1 or bat <= max(3, hold) or vin < TARGET:
            raise ValueError(mode + " outside HW-6 screening limits")
        if mode in ("field", "bias-fault"):
            for revision, cell, q, r in (("HW5", 3.20, 2*.085*1.40, .050*1.10),
                                         ("swap", 3.20, QPAIR, JUMPER),
                                         ("HW6", CELL, QPAIR, JUMPER)):
                zero = cell - amp*(HARNESS+q+2*r) - U2_DROP
                v = zero - amp*(front+rear+gnd)
                print(f"{mode} {revision} cell={cell:.2f} drop={(cell-v)*1000:.1f} mV "
                      f"U5={v:.3f} V zero-PCB-R={zero:.3f} V")
    # USB with regulated OUT. Battery supplement must be tested separately.
    usb_i = SYNC/1000 * 3.3/(4.0*ETA) + EXTRA
    usb_v = 4.3 - usb_i * (rear + gnd + JUMPER)
    if usb_v < 4.0:
        raise ValueError("USB current calculation invalid")
    print(f"S4 regulated OUT 4.3 V: {usb_i*1000:.1f} mA system, U5 {usb_v:.3f} V")


if __name__=="__main__":
    print("Datasheet estimates, unmeasured. Impedance (ohms)")
    for w in [.150,.145]:
        z=ohms(w)
        print(w,round(z,2),round(2*z*(1-.48*math.exp(-.96*.180/.0994)),2))
    docs=project()
    board,=[d for k,d in docs.values() if k=="PCB"]
    print("net     src      dst         mm  n    A     mOhm     mV     mW")
    paths = {}
    for line in """PACK J2.1 Q1.3 1
PAIR Q1.2 Q2.2 1
P_SAFE Q2.3 R8.1 1
BAT R8.2 U2.2 1
OUT U2.10 R34.1 0.976
SYS R34.2 U5.10 0.976
REG U5.4 R41.1 0.8
AON R41.2 R47.1 0.5
M R47.2 U7.2 0.5
AON R41.2 R52.1 0.4
N_IN R52.2 U8.1 0.4
N U8.6 U11.1 0.4
VRAW J1.A4B9 F1.1 0.5
VBUS F1.2 R3.1 0.5
USB_IN R3.2 U2.13 0.5""".splitlines():
        net,src,dst,i=line.split()
        value = path_estimate(docs, board, net, src, dst, float(i))
        if net in ("PACK", "PAIR", "P_SAFE", "BAT", "OUT", "SYS"):
            paths[net] = value
    budget(paths, board)
