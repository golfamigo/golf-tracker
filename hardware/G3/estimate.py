"""Screening estimates, not simulation or measured performance. Python 3.10+."""
import heapq
import math
from collections import defaultdict
from itertools import combinations
from check import project


def ohms(width, h=.0994, t=.035, er=4.1):
    return 87 / math.sqrt(er + 1.41) * math.log(5.98*h / (.8*width+t))


def mm(v):
    return round(v*.0254, 3)


def path_estimate(docs, board, net, src, dst, amps):
    # Use the centreline graph. Ignore parallel paths, pours and ground return.
    graph = defaultdict(dict)
    ids = defaultdict(dict)
    rho = 1.724e-5 * (1 + .00393*40)  # ohm mm at 60 C
    def edge(a,b,r,length,via=0):
        graph[a][b] = graph[b][a] = (r,length,via)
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
            # Only rotations preserving local X on the chosen bottom passives are used.
            near=min((k for k in graph if k[2]==node[2]),key=lambda k:math.dist(k,node))
            assert math.dist(near,node)<.101,(net,name,near,node)
            if name==src:
                start=near
            else:
                stop=near
    queue=[(0,start,0,0)]
    seen=set()
    while queue:
        r,u,length,via=heapq.heappop(queue)
        if u==stop:
            print(f"{net:7s} {src:8s} {dst:7s} {length:6.2f} {via:2d} {amps:.3f} "
                  f"{r*1000:6.1f} {r*amps*1000:6.1f} {r*amps*amps*1000:6.1f}")
            return
        if u not in seen:
            seen.add(u)
            for v,(dr,dl,dv) in graph[u].items():
                heapq.heappush(queue,(r+dr,v,length+dl,via+dv))
    raise ValueError(net+" has no complete centreline path")


if __name__=="__main__":
    print("Datasheet estimates, unmeasured. Impedance (ohms)")
    for w in [.150,.145]:
        z=ohms(w)
        print(w,round(z,2),round(2*z*(1-.48*math.exp(-.96*.180/.0994)),2))
    docs=project()
    board,=[d for k,d in docs.values() if k=="PCB"]
    print("net     src      dst         mm  n    A     mOhm     mV     mW")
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
        path_estimate(docs,board,net,src,dst,float(i))
