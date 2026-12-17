"""HW-6 design estimates only. Run with python -I hardware/energy.py."""

from math import isclose
from pathlib import Path
import runpy

# Use the minimum loaded voltage throughout, not open circuit or average voltage.
CELL_V = runpy.run_path(str(Path(__file__).with_name("power_limits.py")))["CUTOFF_V"]

# 3.3 V rail currents in mA, including design allowances, not measurements.
#              ESP   GNSS   LNA   NFC    IMU   sound   other
RAIL = {
    "start":  (75,   30,    12,    25,    0.2,   5,     1.05),
    "walk":   (45,   30,    12,     0.75, 0.2,   0,     1.05),
    "rest":   ( 4,   30,    12,     0.75, 0.2,   0,     1.05),
    "read":   (65,   30,    12,   180,    0.2,   5,     1.05),
    "sync":   (200,   0,     0,     0,    0,     0,     1.05),
}
HOURS = 6
# USABLE is a hypothesis about capacity delivered before cutoff, pending T8.
CELL_MAH, AGE, USABLE, RESERVE = 1000, 0.80, 0.88, 0.10
# Effective cell-to-rail efficiency includes series losses. G2 added 1 mA to G1.
EFF, PATH_MA = 0.85, 2.0
AVAILABLE = CELL_MAH * AGE * USABLE
LIMIT = AVAILABLE * (1 - RESERVE)


def battery_ma(rail_ma, efficiency=EFF):
    return rail_ma * 3.3 / (CELL_V * efficiency) + PATH_MA


def round_mah(rest_s, read_s, extra_ma=0, efficiency=EFF):
    seconds = {"start": 60, "rest": rest_s, "read": read_s}
    seconds["walk"] = HOURS * 3600 - sum(seconds.values())
    if min(seconds.values()) < 0 or not 0 < efficiency <= 1:
        raise ValueError("Invalid duration or efficiency")
    return sum(
        battery_ma(sum(RAIL[state]) + extra_ma, efficiency) * duration / 3600
        for state, duration in seconds.items()
    )


def main():
    print("Design estimates only. All hardware measurements pending.")
    required = round_mah(0, 360) / (1 - RESERVE)
    print(f"Loaded cutoff {CELL_V:.2f} V, 6 h no rest needs >= {required:.2f} mAh "
          f"before cutoff ({100*required/(CELL_MAH*AGE):.2f}% of aged capacity).")
    print(f"Assumed usable {AVAILABLE:.1f} mAh, target <= {LIMIT:.1f} mAh")
    for mode, parts in RAIL.items():
        print(f"{mode:6} rail {sum(parts):6.2f} mA, battery equivalent {battery_ma(sum(parts)):6.2f} mA")
    for label, args in [
        ("nominal", (2880, 360)),
        ("no rest", (0, 360)),
        ("five times RF time", (0, 1800)),
        ("extra 10 mA", (0, 360, 10)),
        ("80% conversion", (0, 360, 0, 0.80)),
    ]:
        mah = round_mah(*args)
        print(f"{label:20} {mah:6.2f} mAh, {mah * CELL_V / 1000:.3f} Wh, "
              f"left {100 * (1 - mah / AVAILABLE):5.1f}%, "
              f"repeat profile {HOURS * AVAILABLE / mah:.2f} h, "
              f"min pack {mah / (AGE * USABLE * (1 - RESERVE)):.1f} mAh, "
              f"conditional reserve met: {mah <= LIMIT}")
    headroom = (LIMIT - round_mah(0, 360)) * CELL_V * EFF / (HOURS * 3.3)
    max_read = (LIMIT - round_mah(0, 0)) / (round_mah(0, 1) - round_mah(0, 0))
    print(f"No-rest headroom {headroom:.2f} rail mA OR max total read {max_read:.0f} s")
    assert isclose(sum(RAIL["walk"]), 89)
    assert 0 < round_mah(2880, 360) < round_mah(0, 360) <= LIMIT < AVAILABLE
    assert round_mah(0, 1800) > LIMIT
    assert isclose(round_mah(0, max_read), LIMIT)


if __name__ == "__main__":
    main()
