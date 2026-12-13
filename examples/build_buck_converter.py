#!/usr/bin/env python3
"""Author the buck converter example.

    build_buck_converter.py <output.gsim_sch>

A textbook synchronous-rectifier-free buck: a switch chopping a DC rail into an
LC filter, with a freewheeling diode carrying the inductor current while the
switch is off. 48 V in, ~19 V out at 40 % duty into 5 ohm.

This replaces a version that computed every terminal coordinate by hand. That
document had drifted out of step with the engine in three separate ways at
once, none of which anything noticed:

* `passive.switch.voltage` -- a block type the engine no longer declares at all;
* `physical-electrical.source.voltage_dc` and
  `physical-electrical.semiconductor.diode` -- aliases that resolve in the
  catalogue and in the symbol registry, and that the **netlist emitter
  rejects**, so the sheet looked right in the palette and could not compile;
* a four-terminal gate drive (`cp`/`cn`) for a switch whose gate is now a
  single signal port.

Everything the engine can answer for itself is now asked of it (see
`_builder.py`): parameter defaults, paradigm, domain, placement and routing.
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

#: 100 kHz at 40 % duty. Rise and fall are a hundredth of the period rather
#: than zero: an ideal edge is a discontinuity the integrator has to resolve by
#: shortening its step, and the switching instant is where this circuit's error
#: is set.
PERIOD = 10e-6
DUTY = 0.4
EDGE = PERIOD / 100


def build() -> Schematic:
    sheet = Schematic("buck_converter", "Buck converter", grid=20)
    d = Drawing(sheet)

    # Drawn as the textbook figure (#536): the input on the left, the switch on the top rail,
    # the freewheeling diode standing from the switching node down to the ground rail with its
    # cathode up, the inductor on the top rail, and the output capacitor and load standing
    # between the output rail and ground. The gate drive hangs under the switch, its - on the
    # switching node, and crosses nothing. Every part is placed by a pin tip, so each wire
    # below is a straight run or one bend on the grid.
    top = 100
    x_in, x_drain, x_node, x_cap, x_load = 100, 440, 640, 1000, 1140

    d.part("ideal.switch", "sw", rotation=270, pin_at=("d", (x_drain, top)), r_on=0.01)
    gx, gy = d.tip(("sw", "g"))
    # A signal enters the circuit only through a component that owns the crossing, and the
    # switch gate is an electrical terminal referenced to its source (gsim-core#244): the PWM
    # drives a signal-controlled voltage source whose + is on the gate and whose - is on the
    # switch's s.
    d.part("source.voltage.signal", "gate_drive", rotation=90, mirror="x", pin_at=("p", (gx, gy + 40)))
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
    nx, ny = d.tip(("gate_drive", "n"))
    d.part("ideal.diode", "dfw", rotation=270, pin_at=("k", (x_node, ny + 60)))
    bottom = d.y(("dfw", "a")) + 40
    middle = (top + bottom) // 40 * 20
    d.part("source.voltage.dc", "vin", rotation=90, pin_at=("p", (x_in, middle - 80)), V=48.0)
    d.part("passive.inductor", "l1", pin_at=("p", (x_node + 80, top)), L=100e-6)
    d.part("passive.capacitor", "cout", rotation=90, pin_at=("p", (x_cap, middle - 80)), C=220e-6)
    d.part("passive.resistor", "rload", rotation=90, pin_at=("p", (x_load, middle - 80)), R=5.0)
    d.part("routing.ground", "gnd", pin_at=("gnd", (x_in, bottom + 40)))

    d.wire(("vin", "p"), ("sw", "d"), (x_in, top), name="in")
    d.wire(("gate", "out"), ("gate_drive", "u"), kind=SIG)
    d.wire(("gate_drive", "p"), ("sw", "g"))

    # The switching node: switch source, inductor, diode cathode, and the gate drive's -.
    node = d.junction(x_node, top)
    tap = d.junction(x_node, ny + 20)
    d.wire(("sw", "s"), node)
    d.wire(node, ("l1", "p"), name="sw")
    d.wire(node, tap)
    d.wire(tap, ("dfw", "k"))
    d.wire(("gate_drive", "n"), tap, (nx, ny + 20))

    # The output node.
    out = d.junction(x_cap, top)
    d.wire(("l1", "n"), out, name="out")
    d.wire(out, ("cout", "p"))
    d.wire(out, ("rload", "p"), (x_load, top))

    # The ground rail, left to right, with a dot at every return.
    rail = d.junction(x_in, bottom)
    d.wire(("vin", "n"), rail)
    d.wire(rail, ("gnd", "gnd"))
    for x, end in ((x_node, ("dfw", "a")), (x_cap, ("cout", "n"))):
        here = d.junction(x, bottom)
        d.wire(rail, here)
        d.wire(end, here)
        rail = here
    d.wire(rail, ("rload", "n"), (x_load, bottom))

    d.finish(order=("vin", "sw", "gate", "gate_drive", "dfw", "l1", "cout", "rload", "gnd"))
    return sheet


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print(__doc__, file=sys.stderr)
        return 2
    sheet = build()
    # Compiled here, not only in the checker: a generator that emits a document
    # the engine cannot compile has not done its job, and finding that out at
    # authoring time is cheaper than finding it out in CI.
    netlist = sheet.compile("general-simulator")
    out = pathlib.Path(argv[1])
    # 5 ms at 100 ns. The output filter is L = 100 uH with C = 220 uF into 5 ohm,
    # so the LC pair rings at 1/(2*pi*sqrt(LC)) = 1.07 kHz with Q = R*sqrt(C/L) =
    # 7.4 -- the startup envelope takes about 2.2 ms to decay. 5 ms shows that
    # settle and roughly two milliseconds of steady state after it. 100 ns is a
    # hundred samples per 10 us switching period, enough to see the ripple rather
    # than alias it.
    write_document(sheet, out, t_end=5e-3, t_step=1e-7)
    print(f"wrote {out}")
    print(f"compiles to {len(netlist.splitlines())} netlist lines")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
