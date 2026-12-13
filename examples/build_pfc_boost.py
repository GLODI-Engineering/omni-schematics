#!/usr/bin/env python3
"""Author the PFC boost example.

    build_pfc_boost.py <output.gsim_sch>

A boost converter fed from the mains through a full-bridge rectifier -- the
front end of almost every offline supply. 230 V RMS at 50 Hz in, boosted onto a
400 V bus.

Open-loop on purpose: the switch runs at a fixed 100 kHz / 50 % duty, so what
the waveforms show is the rectified line voltage and the inductor current
envelope, not power-factor correction as a control problem. Closing that loop
needs a current reference multiplied by the rectified line shape, which belongs
in an article rather than in a first example -- the point here is the topology
and that it compiles and runs.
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

#: 230 V RMS -> 325 V peak, 50 Hz.
LINE_PEAK = 325.0
LINE_FREQ = 50.0


def build() -> Schematic:
    sheet = Schematic("pfc_boost", "PFC boost front end", grid=20)
    d = Drawing(sheet)

    # Drawn as the textbook figure (#536). The line source on the left feeds a diode bridge of
    # two vertical legs, cathodes up, between the rectified rail and ground. The rectified rail
    # runs right through the boost inductor to the switching node; the switch stands from that
    # node down to the ground rail with its gate drive beside it, and the boost diode carries
    # the rail on to the bus capacitor and the load, which stand between the bus and ground.
    #
    # One crossing is the topology's: the source's lower end has to reach the second leg, past
    # the first.
    top = 100
    x_ac, x_leg1, x_leg2 = 100, 300, 460
    x_node, x_drive, x_cap, x_load = 960, 760, 1360, 1500
    row_p, row_n = top + 200, top + 360  # where the source's two ends meet the legs

    d.part(
        "source.voltage.sin",
        "vac",
        rotation=90,
        pin_at=("p", (x_ac, row_p)),
        VO=0.0,
        VA=LINE_PEAK,
        FREQ=LINE_FREQ,
    )
    d.part("ideal.diode", "d1", rotation=270, pin_at=("a", (x_leg1, row_p - 40)))
    d.part("ideal.diode", "d2", rotation=270, pin_at=("k", (x_leg1, row_n + 40)))
    d.part("ideal.diode", "d3", rotation=270, pin_at=("a", (x_leg2, row_n - 40)))
    d.part("ideal.diode", "d4", rotation=270, pin_at=("k", (x_leg2, row_n + 40)))
    rail = d.y(("d2", "a")) + 40

    d.part("passive.inductor", "lboost", pin_at=("p", (x_leg2 + 80, top)), L=1e-3)
    d.part("ideal.switch", "sw", pin_at=("d", (x_node, top + 40)), r_on=0.05)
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
    d.part("ideal.diode", "dboost", pin_at=("a", (x_node + 80, top)))
    d.part("passive.capacitor", "cbus", rotation=90, pin_at=("p", (x_cap, top + 80)), C=100e-6)
    d.part("passive.resistor", "rload", rotation=90, pin_at=("p", (x_load, top + 80)), R=400.0)
    d.part("routing.ground", "gnd", pin_at=("gnd", (x_leg1, rail + 40)))

    # The line into the bridge.
    mid1 = d.junction(x_leg1, row_p)
    mid2 = d.junction(x_leg2, row_n)
    d.wire(("vac", "p"), mid1)
    d.wire(mid1, ("d1", "a"))
    d.wire(mid1, ("d2", "k"))
    d.wire(("vac", "n"), mid2)
    d.wire(mid2, ("d3", "a"))
    d.wire(mid2, ("d4", "k"))

    # The rectified rail, through the inductor to the switching node.
    cathodes = d.junction(x_leg2, top)
    d.wire(("d1", "k"), cathodes, (x_leg1, top))
    d.wire(("d3", "k"), cathodes)
    d.wire(cathodes, ("lboost", "p"), name="rect")
    node = d.junction(x_node, top)
    d.wire(("lboost", "n"), node)
    d.wire(node, ("sw", "d"))
    d.wire(node, ("dboost", "a"), name="sw")

    d.wire(("gate", "out"), ("gate_drive", "u"), kind=SIG)
    d.wire(("gate_drive", "p"), ("sw", "g"))

    # The bus.
    bus = d.junction(x_cap, top)
    d.wire(("dboost", "k"), bus)
    d.wire(bus, ("cbus", "p"))
    d.wire(bus, ("rload", "p"), (x_load, top), name="bus")

    # The ground rail, left to right, with a dot at every return.
    here = d.junction(x_leg1, rail)
    d.wire(("d2", "a"), here)
    d.wire(here, ("gnd", "gnd"))
    for x, end in (
        (x_leg2, ("d4", "a")),
        (x_drive, ("gate_drive", "n")),
        (x_node, ("sw", "s")),
        (x_cap, ("cbus", "n")),
    ):
        nxt = d.junction(x, rail)
        d.wire(here, nxt)
        d.wire(end, nxt)
        here = nxt
    d.wire(here, ("rload", "n"), (x_load, rail))

    d.finish(
        order=(
            "vac", "d1", "d3", "d2", "d4", "lboost", "sw", "gate", "gate_drive",
            "dboost", "cbus", "rload", "gnd",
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
    # 40 ms at 200 ns: two full 50 Hz line cycles, which is the thing this sheet
    # is for -- the rectified line envelope and the switching riding on it. The
    # bus is deliberately *not* settled at the end of it: C = 100 uF into 400 ohm
    # is a 40 ms time constant, so a window long enough to settle would be ~120 ms
    # and 600,001 points, and this stage is open loop at a fixed 50 % duty so
    # there is no regulation to watch converge anyway.
    write_document(sheet, out, t_end=40e-3, t_step=2e-7)
    print(f"wrote {out}")
    print(f"compiles to {len(netlist.splitlines())} netlist lines")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
