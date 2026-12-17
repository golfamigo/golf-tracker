"""HW-6. All values are estimates, unmeasured. SI except divider values in kohms."""
from itertools import product

# Loaded cell terminals BEFORE PCM. Not BAT, open circuit or a firmware ADC code.
CUTOFF_V = 3.55
U2_DROP = .100
U4_SWING = .200
COLD_PACK_A = .100  # allocation up to release of EN, no radios, not an inrush model
R27_K = 47
FIELD = 100 + 400 + 112 + 2 + 16 + 5
FAULT = FIELD + (50 - 12)
SYNC = 355 + 5


def uv_limits(state):
    """BAT trip (nominal, low, high). U4 output drives the 1.2 Mohm feedback."""
    if state not in ("cold", "hold", "usb"):
        raise ValueError(state)

    def trip(v, a, b, f, swing, out):
        q = a/f
        base = v*(1 + a/b + q)
        if state == "cold":  # low output before the rising transition
            return base - swing*q
        if state == "hold":  # high output = BAT - VDO - swing
            return (base + (U2_DROP + swing)*q)/(1 + q)
        return base - (out - swing)*q

    top = 100 + R27_K + 5.1
    # +/-1%, plus 0.5% TCR budget. Reference + offset + hysteresis + guard.
    sweep = product((1.193, 1.290), *[(.985, 1.015)]*3, (0, U4_SWING), (4.3, 4.5))
    values = [trip(v, top*x, 100*y, 1200*z, swing, out)
              for v, x, y, z, swing, out in sweep]
    return trip(1.242, top, 100, 1200, 0, 4.4), min(values), max(values)
