"""RETIRED (ME-2) — legacy Scope A v1 (60x38 mm) open test shell generator.

This script targeted the retired v1 draft schema of ``shared/enclosure_dims.json``
(uniform clearance scalar, 60x38 mm PCB, nominal 1.5 mm NFC face) and generated
the obsolete ``cad/output/test_box.{step,stl}`` artifacts. It is explicitly
retired in ME-2 and refuses to run or fall back to v1 dimensions.

Use the Plan C v2.1.x parametric enclosure pipeline from the repository root:
    cad/.venv/Scripts/python.exe cad/src/enclosure_c.py
    cad/.venv/Scripts/python.exe cad/check_interference.py
"""

RETIREMENT_MESSAGE = (
    "[RETIRED] cad/src/hello_enclosure.py was a Scope A v1 (60x38 mm) generator and is retired in ME-2. "
    "Refusing to fall back to v1 enclosure dimensions. "
    "Run 'cad/.venv/Scripts/python.exe cad/src/enclosure_c.py' instead."
)


def main() -> None:
    raise SystemExit(RETIREMENT_MESSAGE)


if __name__ == "__main__":
    main()
