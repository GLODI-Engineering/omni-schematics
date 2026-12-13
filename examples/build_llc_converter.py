#!/usr/bin/env python3
"""Author the LLC resonant converter example.

    build_llc_converter.py <output.gsim_sch>

A half-bridge LLC: two switches chop a 400 V bus into a resonant tank, the tank
drives a transformer, and a secondary bridge rectifies it. 400 V in, ~48 V out.

The three reactive elements the name refers to:

* `lr`  -- the series resonant inductor,
* `cr`  -- the series resonant capacitor,
* `lm`  -- the magnetising inductance, in parallel with the primary.

`passive.transformer` is an ideal two-winding transformer, so it has no
magnetising inductance of its own; `lm` is placed across the primary explicitly
rather than left implicit, which is also the honest way to show what sets the
lower resonant frequency.

$$ f_{r} = \\frac{1}{2\\pi\\sqrt{L_r C_r}} \\qquad
   f_{m} = \\frac{1}{2\\pi\\sqrt{(L_r + L_m) C_r}} $$

With the values here, $f_r \\approx 95$ kHz and $f_m \\approx 30$ kHz. The half
bridge runs at 100 kHz, just above $f_r$, which is where an LLC is normally
operated.

The two gate drives are complementary with no dead time: switching is ideal
here, and dead time is a property of a real gate driver rather than of the
topology. An example that needs it can delay `gate_lo` with its `td`.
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
EDGE = PERIOD / 100
HALF = PERIOD / 2


def build() -> Schematic:
    sheet = Schematic("llc_converter", "LLC resonant converter", grid=20)
    d = Drawing(sheet)

    # Drawn as the textbook figure (#536). The bus on the left feeds a half bridge whose two
    # switches stand one above the other; each gate drive sits to the left of the switch it
    # drives, its - on that switch's source (the bridge midpoint for the high side, ground for
    # the low side: gsim-core#244). The resonant tank runs right from the midpoint -- Lr, Cr,
    # then the primary -- with Lm standing across the primary. The secondary feeds a full
    # bridge rectifier of two vertical legs between the output rail and ground, and the output
    # capacitor and load stand between those two rails. One ground rail runs the width of the
    # sheet.
    #
    # One crossing is the topology's: the winding's lower end has to reach the second leg,
    # past the first.
    top = 100
    x_bus, x_drive, x_leg = 100, 420, 600

    d.part("ideal.switch", "sw_hi", pin_at=("d", (x_leg, top)), r_on=0.05)
    g_hi = d.y(("sw_hi", "g"))
    d.part("source.voltage.signal", "drive_hi", rotation=90, mirror="x", pin_at=("p", (x_drive, g_hi)))
    mid_drive = d.y(("drive_hi", "n"))  # the high-side drive's - meets the midpoint here
    mid_tank = mid_drive + 40  # and the tank leaves the midpoint here
    d.part("ideal.switch", "sw_lo", pin_at=("d", (x_leg, mid_tank + 40)), r_on=0.05)
    g_lo = d.y(("sw_lo", "g"))
    d.part("source.voltage.signal", "drive_lo", rotation=90, mirror="x", pin_at=("p", (x_drive, g_lo)))
    rail = max(d.y(("drive_lo", "n")), d.y(("sw_lo", "s"))) + 40

    for name, drive, extra in (("gate_hi", "drive_hi", {}), ("gate_lo", "drive_lo", {"td": HALF})):
        ux, uy = d.tip((drive, "u"))
        d.part(
            "source.pulsewave",
            name,
            pin_at=("out", (ux - 40, uy)),
            v1=0.0,
            v2=5.0,
            **extra,
            tr=EDGE,
            tf=EDGE,
            pw=HALF,
            per=PERIOD,
        )
    centre = (top + rail) // 40 * 20
    d.part("source.voltage.dc", "vbus", rotation=90, pin_at=("p", (x_bus, centre - 80)), V=400.0)

    # Resonant tank and transformer, along the midpoint's row.
    d.part("passive.inductor", "lr", pin_at=("p", (x_leg + 80, mid_tank)), L=28e-6)
    d.part("passive.capacitor", "cr", pin_at=("p", (d.x(("lr", "n")) + 40, mid_tank)), C=100e-9)
    x_lm = d.x(("cr", "n")) + 20
    d.part("passive.inductor", "lm", rotation=90, pin_at=("p", (x_lm, mid_tank + 40)), L=250e-6)
    d.part("passive.transformer", "tx", pin_at=("p1", (x_lm + 160, mid_tank)), n=8.0)
    x_return = x_lm + 140  # the primary's lower end returns to ground down this column

    # Secondary bridge rectifier: two legs, cathodes up.
    x_leg1, x_leg2 = d.x(("tx", "p2")) + 120, d.x(("tx", "p2")) + 280
    p2_row, n2_row = d.y(("tx", "p2")), d.y(("tx", "n2"))
    d.part("ideal.diode", "ds1", rotation=270, pin_at=("a", (x_leg1, p2_row - 40)))
    d.part("ideal.diode", "ds2", rotation=270, pin_at=("k", (x_leg1, n2_row + 40)))
    d.part("ideal.diode", "ds3", rotation=270, pin_at=("a", (x_leg2, n2_row - 40)))
    d.part("ideal.diode", "ds4", rotation=270, pin_at=("k", (x_leg2, n2_row + 40)))
    out_rail = d.y(("ds1", "k"))
    x_cap, x_load = x_leg2 + 160, x_leg2 + 300
    d.part("passive.capacitor", "cout", rotation=90, pin_at=("p", (x_cap, out_rail + 40)), C=470e-6)
    d.part("passive.resistor", "rload", rotation=90, pin_at=("p", (x_load, out_rail + 40)), R=5.0)
    d.part("routing.ground", "gnd", pin_at=("gnd", (x_bus, rail + 40)))

    # Bus across the half bridge.
    d.wire(("vbus", "p"), ("sw_hi", "d"), (x_bus, top), name="bus")

    # The midpoint: high-side source, the high-side drive's -, the tank, the low-side drain.
    tap = d.junction(x_leg, mid_drive)
    node = d.junction(x_leg, mid_tank)
    d.wire(("sw_hi", "s"), tap)
    d.wire(tap, node)
    d.wire(node, ("sw_lo", "d"))
    d.wire(("drive_hi", "n"), tap)

    # Gate drives.
    for gate, drive, switch in (("gate_hi", "drive_hi", "sw_hi"), ("gate_lo", "drive_lo", "sw_lo")):
        d.wire((gate, "out"), (drive, "u"), kind=SIG)
        d.wire((drive, "p"), (switch, "g"))

    # Tank: midpoint -> lr -> cr -> primary, with lm across the primary.
    d.wire(node, ("lr", "p"), name="sw")
    d.wire(("lr", "n"), ("cr", "p"))
    primary = d.junction(x_lm, mid_tank)
    d.wire(("cr", "n"), primary)
    d.wire(primary, ("tx", "p1"))
    d.wire(primary, ("lm", "p"))

    # Secondary into the bridge.
    leg1 = d.junction(x_leg1, p2_row)
    leg2 = d.junction(x_leg2, n2_row)
    d.wire(("tx", "p2"), leg1)
    d.wire(leg1, ("ds1", "a"))
    d.wire(leg1, ("ds2", "k"))
    d.wire(("tx", "n2"), leg2)
    d.wire(leg2, ("ds3", "a"))
    d.wire(leg2, ("ds4", "k"))

    # The output rail.
    cathodes = d.junction(x_leg2, out_rail)
    out = d.junction(x_cap, out_rail)
    d.wire(("ds1", "k"), cathodes)
    d.wire(("ds3", "k"), cathodes)
    d.wire(cathodes, out)
    d.wire(out, ("cout", "p"))
    d.wire(out, ("rload", "p"), (x_load, out_rail), name="out")

    # The ground rail, left to right, with a dot at every return.
    here = d.junction(x_bus, rail)
    d.wire(("vbus", "n"), here)
    d.wire(here, ("gnd", "gnd"))
    returns = (
        (x_drive, ("drive_lo", "n")),
        (x_leg, ("sw_lo", "s")),
        (x_lm, ("lm", "n")),
        (x_return, ("tx", "n1")),
        (x_leg1, ("ds2", "a")),
        (x_leg2, ("ds4", "a")),
        (x_cap, ("cout", "n")),
    )
    for x, end in returns:
        nxt = d.junction(x, rail)
        d.wire(here, nxt)
        if end == ("tx", "n1"):
            d.wire(end, nxt, (x, d.y(end)))
        else:
            d.wire(end, nxt)
        here = nxt
    d.wire(here, ("rload", "n"), (x_load, rail))

    d.finish(
        order=(
            "vbus", "sw_hi", "sw_lo", "gate_hi", "gate_lo", "drive_hi", "drive_lo",
            "lr", "cr", "lm", "tx", "ds1", "ds3", "ds2", "ds4", "cout", "rload", "gnd",
        )
    )
    return sheet


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print(__doc__, file=sys.stderr)
        return 2
    sheet = build()
    netlist = sheet.compile("general-simulator")
    out = pathlib.Path(argv[1])
    # 10 ms at 100 ns. The tank resonates at 1/(2*pi*sqrt(Lr*Cr)) = 95.1 kHz with
    # Lr = 28 uH and Cr = 100 nF, so driving it at 100 kHz puts this sheet just
    # above resonance -- which is the point of the example, and needs a fine step
    # to see. The output is C = 470 uF into 5 ohm, a 2.35 ms time constant, so
    # 10 ms is about four of them and the envelope has settled by the end.
    write_document(sheet, out, t_end=10e-3, t_step=1e-7)
    print(f"wrote {out}")
    print(f"compiles to {len(netlist.splitlines())} netlist lines")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
