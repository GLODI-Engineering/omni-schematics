#!/usr/bin/env python3
"""Author the phase-shifted full-bridge example.

    build_psfb_converter.py <output.gsim_sch>

A full bridge driving a transformer into a rectifier and an LC output filter.
400 V in, ~48 V out.

What makes it *phase-shifted* rather than a plain full bridge: both legs run at
a fixed 50 % duty, and the output is controlled by sliding leg B's timing
against leg A's. The overlap between the two legs sets how long the transformer
sees the full bus, so

$$ V_{out} \\approx \\frac{V_{in}}{N}\\,\\frac{\\phi}{180^\\circ} $$

with $\\phi$ the phase shift in degrees. Here $\\phi = 144^\\circ$ into a turns
ratio of 8, for roughly 40 V before filter losses.

The phase shift is expressed as a fraction of the period, not in seconds,
because that is what it is -- `PHASE_SHIFT = 0.4` is 144 degrees whatever the
switching frequency.

Both legs are complementary with no dead time. In a real PSFB the dead time is
what the leakage inductance resonates into to achieve zero-voltage switching,
which is the whole reason the topology is used; it is deliberately left out
here so the example stays about the bridge and the phase shift. An ideal switch
has no output capacitance to resonate with in any case.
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

#: As a fraction of the period: 0.4 is 144 degrees.
PHASE_SHIFT = 0.4
SHIFT = PERIOD * PHASE_SHIFT


def leg(d: Drawing, name: str, delay: float, *, x: int, top: int, node_drop: int) -> dict[str, int]:
    """One half bridge standing at column ``x``, its gate drives to its left.

    The high switch hangs from the bus at ``top``; the high side's drive puts its - on the
    leg midpoint, the low side's on ground (gsim-core#244). The midpoint leaves to the right
    ``node_drop`` below the point the high drive meets it, so the two legs leave on different
    rows and one can pass the other. Returns the rows the caller wires to.
    """
    x_drive = x - 180
    d.part("ideal.switch", f"{name}_hi", pin_at=("d", (x, top + 40)), r_on=0.05)
    d.part(
        "source.voltage.signal",
        f"d_{name}_hi",
        rotation=90,
        mirror="x",
        pin_at=("p", (x_drive, d.y((f"{name}_hi", "g")))),
    )
    tap = d.y((f"d_{name}_hi", "n"))
    d.part("ideal.switch", f"{name}_lo", pin_at=("d", (x, tap + 100)), r_on=0.05)
    d.part(
        "source.voltage.signal",
        f"d_{name}_lo",
        rotation=90,
        mirror="x",
        pin_at=("p", (x_drive, d.y((f"{name}_lo", "g")))),
    )
    for side, td in (("hi", delay), ("lo", delay + HALF)):
        ux, uy = d.tip((f"d_{name}_{side}", "u"))
        d.part(
            "source.pulsewave",
            f"g_{name}_{side}",
            pin_at=("out", (ux - 40, uy)),
            v1=0.0,
            v2=5.0,
            td=td,
            tr=EDGE,
            tf=EDGE,
            pw=HALF,
            per=PERIOD,
        )
    return {
        "drive": x_drive,
        "tap": tap,
        "node": tap + node_drop,
        "bottom": max(d.y((f"{name}_lo", "s")), d.y((f"d_{name}_lo", "n"))),
    }


def wire_leg(d: Drawing, name: str, x: int, rows: dict[str, int]) -> tuple[str, str]:
    """The leg's own wires; returns the midpoint junction the transformer is wired to.

    The midpoint node is named after the leg, on the wire down its middle.
    """
    tap = d.junction(x, rows["tap"])
    node = d.junction(x, rows["node"])
    d.wire((f"{name}_hi", "s"), tap)
    d.wire(tap, node, name=name)
    d.wire(node, (f"{name}_lo", "d"))
    d.wire((f"d_{name}_hi", "n"), tap)
    for side in ("hi", "lo"):
        d.wire((f"g_{name}_{side}", "out"), (f"d_{name}_{side}", "u"), kind=SIG)
        d.wire((f"d_{name}_{side}", "p"), (f"{name}_{side}", "g"))
    return node


def build() -> Schematic:
    sheet = Schematic("psfb_converter", "Phase-shifted full bridge", grid=20)
    d = Drawing(sheet)

    # Drawn as the textbook figure (#536). The bus on the left feeds two half bridges, each a
    # vertical pair of switches with its gate drives to its left. The midpoints of the two
    # legs run right to the transformer's primary; the secondary feeds a full bridge rectifier
    # of two vertical legs, cathodes up, then the output inductor on the output rail and the
    # capacitor and load standing between that rail and ground. One ground rail runs the
    # width of the sheet.
    #
    # Two crossings are the topology's: leg a's midpoint has to pass leg b on its way to the
    # primary, and the winding's lower end has to pass the rectifier's first leg.
    top = 100
    x_bus, x_a, x_b = 100, 600, 1080

    rows_a = leg(d, "a", 0.0, x=x_a, top=top, node_drop=20)
    rows_b = leg(d, "b", SHIFT, x=x_b, top=top, node_drop=60)
    rail = max(rows_a["bottom"], rows_b["bottom"]) + 40
    centre = (top + rail) // 40 * 20
    d.part("source.voltage.dc", "vbus", rotation=90, pin_at=("p", (x_bus, centre - 80)), V=400.0)
    d.part("routing.ground", "gnd", pin_at=("gnd", (x_bus, rail + 40)))

    d.part("passive.transformer", "tx", pin_at=("p1", (x_b + 120, rows_a["node"])), n=8.0)
    x_leg1, x_leg2 = d.x(("tx", "p2")) + 120, d.x(("tx", "p2")) + 280
    p2_row, n2_row = d.y(("tx", "p2")), d.y(("tx", "n2"))
    d.part("ideal.diode", "ds1", rotation=270, pin_at=("a", (x_leg1, p2_row - 40)))
    d.part("ideal.diode", "ds2", rotation=270, pin_at=("k", (x_leg1, n2_row + 40)))
    d.part("ideal.diode", "ds3", rotation=270, pin_at=("a", (x_leg2, n2_row - 40)))
    d.part("ideal.diode", "ds4", rotation=270, pin_at=("k", (x_leg2, n2_row + 40)))
    out_rail = d.y(("ds1", "k"))
    d.part("passive.inductor", "lout", pin_at=("p", (x_leg2 + 80, out_rail)), L=20e-6)
    x_cap = d.x(("lout", "n")) + 80
    x_load = x_cap + 140
    d.part("passive.capacitor", "cout", rotation=90, pin_at=("p", (x_cap, out_rail + 40)), C=470e-6)
    d.part("passive.resistor", "rload", rotation=90, pin_at=("p", (x_load, out_rail + 40)), R=5.0)

    # The bus along the top, down into each leg.
    bus = d.junction(x_a, top)
    d.wire(("vbus", "p"), bus, (x_bus, top), name="bus")
    d.wire(bus, ("a_hi", "d"))
    d.wire(bus, ("b_hi", "d"), (x_b, top))

    mid_a = wire_leg(d, "a", x_a, rows_a)
    mid_b = wire_leg(d, "b", x_b, rows_b)
    d.wire(mid_a, ("tx", "p1"))
    d.wire(mid_b, ("tx", "n1"))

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
    d.wire(("ds1", "k"), cathodes)
    d.wire(("ds3", "k"), cathodes)
    d.wire(cathodes, ("lout", "p"), name="rect")
    out = d.junction(x_cap, out_rail)
    d.wire(("lout", "n"), out)
    d.wire(out, ("cout", "p"))
    d.wire(out, ("rload", "p"), (x_load, out_rail), name="out")

    # The ground rail, left to right, with a dot at every return.
    here = d.junction(x_bus, rail)
    d.wire(("vbus", "n"), here)
    d.wire(here, ("gnd", "gnd"))
    for x, end in (
        (rows_a["drive"], ("d_a_lo", "n")),
        (x_a, ("a_lo", "s")),
        (rows_b["drive"], ("d_b_lo", "n")),
        (x_b, ("b_lo", "s")),
        (x_leg1, ("ds2", "a")),
        (x_leg2, ("ds4", "a")),
        (x_cap, ("cout", "n")),
    ):
        nxt = d.junction(x, rail)
        d.wire(here, nxt)
        d.wire(end, nxt)
        here = nxt
    d.wire(here, ("rload", "n"), (x_load, rail))

    d.finish(
        order=(
            "vbus", "gnd",
            "a_hi", "a_lo", "g_a_hi", "g_a_lo", "d_a_hi", "d_a_lo",
            "b_hi", "b_lo", "g_b_hi", "g_b_lo", "d_b_hi", "d_b_lo",
            "tx", "ds1", "ds3", "ds2", "ds4", "lout", "cout", "rload",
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
    # 20 ms at 200 ns. The output filter is Lout = 20 uH with Cout = 470 uF into
    # 5 ohm: it resonates at 1.64 kHz with Q = R*sqrt(C/L) = 24, so its startup
    # ring decays with a 4.7 ms envelope and needs about four of those to be gone.
    # 200 ns is 50 samples per 10 us switching period, enough to place the phase
    # shift between the two legs, which is the quantity this sheet exists to show.
    write_document(sheet, out, t_end=20e-3, t_step=2e-7)
    print(f"wrote {out}")
    print(f"compiles to {len(netlist.splitlines())} netlist lines")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
