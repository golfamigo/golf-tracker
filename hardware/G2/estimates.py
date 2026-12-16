"""G2 design estimates, no measurement data. SI units unless noted."""
from cmath import pi
from itertools import product
from math import log
from pathlib import Path
import runpy


def ntc_temp(ohms, nominal=10000, beta=3435):
    return 1 / (1 / 298.15 + log(ohms / nominal) / beta) - 273.15


def trips(ref, hot, cold, top, r1, r2, r25, beta, ia, ib):
    """At hot, TS2 = INA+. At cold, TCOLD = INB-. Solve both nodal equations."""
    t_cold = cold + r1 * (cold / r2 + ib)
    for t in (t_cold, hot):
        i_ntc = (ref - t) / top - ia - (t + ib * r2) / (r1 + r2)
        yield ntc_temp(t / i_ntc, r25, beta)


def window():
    def tol(v):
        return (0.99 * v, 1.01 * v)

    print("RT2 cold/hot nominal C", *trips(1.242, .3945, .400, 13300, 390000,
                                          440000, 10000, 3435, 0, 0))
    pairs = [tuple(trips(*p)) for p in product(
        (1.223, 1.260), (.387, .400), (.396, .404), tol(13300), tol(390000),
        tol(440000), tol(10000), tol(3435), (-25e-9, 25e-9), (-15e-9, 15e-9))]
    for name, limits in zip(("cold", "hot"), zip(*pairs)):
        print(name, round(min(limits), 2), round(max(limits), 2))
        if not 0 < min(limits) <= max(limits) < 45:
            raise ValueError("check thermal design")
    print("TS nominal C", *(round(ntc_temp(t / 75e-6), 1) for t in (2.1, .3)))


def limits():
    # Conservative envelope, includes comparator offset and hysteresis.
    for state, out in [("start", 0), ("battery", None), ("usb", 4.4)]:
        def uv(v, a, b, f):
            threshold = v * (1 + a / b + a / f)
            if out is None:
                return threshold / (1 + a / f)  # OUT tracks BAT, ignoring path drop
            return threshold - out * a / f
        corners = [uv(v, 173.1*x, 100*y, 1200*z)
                   for v, x, y, z in product((1.206, 1.277), *[(.99, 1.01)]*3)]
        print("UV", state, *(round(v, 3) for v in
                              (uv(1.242, 173.1, 100, 1200), min(corners), max(corners))))
    print("VBUS threshold V", 1.242*3.7, 1.206*(1+2.7*.999/1.001), 1.277*(1+2.7*1.001/.999))
    for name, ma in [("play", 100+400+150+2+16+5),
                     ("sync", 355+5), ("collision", 355+400+150+2+16+5)]:
        print(name, "rail mA", ma, "pack mA at SYS 2.85 V, 80%", round(ma*3.3/(2.85*.8)+2))
    model = runpy.run_path(str(Path(__file__).resolve().parents[1] / "energy.py"))
    mah = model["round_mah"](0, 360) + model["HOURS"] * 1.0
    print("6 h inc. extra 1 mA", round(mah, 2), "mAh",
          round(100*(1-mah/model["AVAILABLE"]), 2), "% left")
    if mah > model["LIMIT"]:
        raise ValueError("reserve")


def match():
    jw = 2j*pi*13.56e6
    zloop = 1.97 + 2*1 + jw*.96e-6
    zp = 1/(1/zloop + jw*(220+10*100/110)*1e-12/2)
    zs = zp + 2/(jw*51.7e-12)
    z = 2*(.6+jw*270e-9) + 1/(1/zs + jw*330e-12/2)
    print("Differential ohm", z, "loop RMS per 1 V rms", abs(zp/zloop/zs*(z-2*(.6+jw*270e-9))/z))


if __name__ == "__main__":
    window()
    limits()
    match()
