#!/usr/bin/env python3
"""Author the boost converter example.

    build_boost_converter.py <output.gsim_sch>

A textbook boost: the switch shorts the inductor to ground to store energy, and
the diode passes that energy to the output capacitor when it opens. 12 V in,
~24 V out at 50 % duty into 20 ohm.

The inductor carries the input current continuously, which is the difference
from the buck worth seeing side by side -- there the inductor is on the output.
"""

from __future__ import annotations

import pathlib
import sys

# Explicit, because `python -I` drops the script's own directory from sys.path
# and the checker is entitled to run this in isolated mode.
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))

from _builder import write_document
from _layout import Drawing
from gsim_tools.schematic import Schematic

EL = "physical-electrical"
SIG = "signal"

PERIOD = 10e-6
DUTY = 0.5
EDGE = PERIOD / 100


def build() -> Schematic:
    sheet = Schematic("boost_converter", "Boost converter", grid=20)
    d = Drawing(sheet)

    # Drawn as the textbook figure (#536): the input on the left, the inductor on the top
    # rail, the switch standing from the switching node down to the ground rail, the diode on
    # the top rail pointing to the output, and the output capacitor and load standing between
    # the output rail and ground. The gate drive sits beside the switch with its - on the
    # ground rail, which is the switch's source.
    top, bottom = 100, 400
    x_in, x_node, x_cap, x_load = 100, 760, 1080, 1220
    x_drive = x_node - 180

    d.part("source.voltage.dc", "vin", rotation=90, pin_at=("p", (x_in, 160)), V=12.0)
    d.part("passive.inductor", "l1", pin_at=("p", (300, top)), L=220e-6)
    d.part("ideal.switch", "sw", pin_at=("d", (x_node, top + 40)), r_on=0.01)
    gy = d.y(("sw", "g"))
    d.part("source.voltage.signal", "gate_drive", rotation=90, mirror="x", pin_at=("p", (x_drive, gy)))
    ux, uy = d.tip(("gate_drive", "u"))
    d.part(
        "source.pulsewave",
        "gate",
        pin_at=("out", (ux - 40, uy)),
        v1=0.0,
        v2=5.0,
        tr=EDGE,
        tf=EDGE,
        pw=PERIOD * DUTY,
        per=PERIOD,
    )
    d.part("ideal.diode", "dout", pin_at=("a", (x_node + 80, top)))
    d.part("passive.capacitor", "cout", rotation=90, pin_at=("p", (x_cap, 180)), C=470e-6)
    d.part("passive.resistor", "rload", rotation=90, pin_at=("p", (x_load, 180)), R=20.0)
    d.part("routing.ground", "gnd", pin_at=("gnd", (x_in, bottom + 40)))

    # Input through the inductor to the switching node.
    d.wire(("vin", "p"), ("l1", "p"), (x_in, top), name="in")
    node = d.junction(x_node, top)
    d.wire(("l1", "n"), node)
    d.wire(node, ("sw", "d"))
    d.wire(node, ("dout", "a"), name="sw")

    d.wire(("gate", "out"), ("gate_drive", "u"), kind=SIG)
    d.wire(("gate_drive", "p"), ("sw", "g"))

    # The diode lifts the output.
    out = d.junction(x_cap, top)
    d.wire(("dout", "k"), out)
    d.wire(out, ("cout", "p"))
    d.wire(out, ("rload", "p"), (x_load, top), name="out")

    # The ground rail, left to right, with a dot at every return.
    rail = d.junction(x_in, bottom)
    d.wire(("vin", "n"), rail)
    d.wire(rail, ("gnd", "gnd"))
    for x, end in ((x_drive, ("gate_drive", "n")), (x_node, ("sw", "s")), (x_cap, ("cout", "n"))):
        here = d.junction(x, bottom)
        d.wire(rail, here)
        d.wire(end, here)
        rail = here
    d.wire(rail, ("rload", "n"), (x_load, bottom))

    d.finish(order=("vin", "l1", "sw", "gate", "gate_drive", "dout", "cout", "rload", "gnd"))
    return sheet


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print(__doc__, file=sys.stderr)
        return 2
    sheet = build()
    netlist = sheet.compile("general-simulator")
    out = pathlib.Path(argv[1])
    # 30 ms at 200 ns. The output time constant is R*C = 20 ohm * 470 uF = 9.4 ms,
    # an order of magnitude slower than the buck's, so a 5 ms window would show a
    # converter still charging and nothing about its steady state. 30 ms is a
    # little over three time constants. 200 ns is 50 samples per 10 us switching
    # period -- coarser than the buck because 30 ms at 100 ns would be 300,001
    # points for no extra insight, and 50 samples still resolves an edge whose
    # rise time is a hundredth of the period.
    write_document(sheet, out, t_end=30e-3, t_step=2e-7)
    print(f"wrote {out}")
    print(f"compiles to {len(netlist.splitlines())} netlist lines")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
