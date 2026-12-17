#!/usr/bin/env python3
"""Author the sensed series RL example.

    build_sensed_series_rl.py <output.gsim_sch>

The four parts that cross between the circuit and signals, on one sheet (#593):

* a sine **signal** drives a **signal-controlled voltage source**, which drives a series R-L;
* a **current sensor** sits in series with the branch, and its `i` pin carries the current
  flowing through it, in amperes, as a signal;
* a **voltage sensor** stands across the inductor, and its `v` pin carries V(p) - V(n);
* the sensed current goes through a gain into a **signal-controlled current source**, which
  drives it into a 1 ohm resistor: a current mirror, so V(mirror) repeats the branch current.

10 V peak at 50 Hz into R = 10 ohm and L = 10 mH: $|Z| = \\sqrt{R^2 + (\\omega L)^2}$ =
10.4819 ohm, so the branch carries 0.954 A peak, 0.6746 A RMS, and the inductor 2.119 V RMS.

The sheet measures the sensed current's RMS (`i_sensed_rms`) next to the engine's own reading
of the same branch, the inductor's current `I(l1)` (`i_l1_rms`). The two must agree: the sensor
is a 0 V source in the branch, and its signal is that source's current, one step old.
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

SIG = "signal"

AMPLITUDE = 10.0
FREQUENCY = 50.0
RESISTANCE = 10.0
INDUCTANCE = 10e-3
MIRROR_GAIN = 1.0
MIRROR_LOAD = 1.0

#: The window the measurements read: five whole periods, from 100 ms. The branch's own time
#: constant is L/R = 1 ms, so the offset the sine starts with is long gone by then.
WINDOW = (0.1, 0.2)


def build() -> Schematic:
    sheet = Schematic("sensed_series_rl", "Sensed series RL", grid=20)
    d = Drawing(sheet)

    # Drawn as the textbook figure: the source standing on the left with + up, the sensor in
    # series on the top rail, the resistor after it, the inductor standing from the top rail to
    # the ground rail, and the voltage sensor beside it, in parallel. The signals run above the
    # circuit: the sensor's i up and right through the gain, then down into the mirror's current
    # source on the right. Every part is placed by a pin tip, so each wire is a straight run or
    # a bend on the grid.
    top = 200
    x_src, x_am, x_r, x_l, x_vm, x_is, x_r2 = 200, 280, 460, 700, 860, 1280, 1420
    signal_row = 80

    d.part("source.voltage.signal", "vs", rotation=90, mirror="x", pin_at=("p", (x_src, top + 60)))
    ux, uy = d.tip(("vs", "u"))
    d.part("source.sinwave", "sine", pin_at=("out", (ux - 40, uy)), va=AMPLITUDE, freq=FREQUENCY)

    d.part("sensor.current", "am", pin_at=("p", (x_am, top)))
    d.part("passive.resistor", "r1", pin_at=("p", (x_r, top)), R=RESISTANCE)
    d.part("passive.inductor", "l1", rotation=90, pin_at=("p", (x_l, top + 60)), L=INDUCTANCE)
    d.part("sensor.voltage", "vm", rotation=90, pin_at=("p", (x_vm, top + 60)))
    vx, vy = d.tip(("vm", "v"))
    d.part("sinks.scope", "scope", pin_at=("in", (vx + 40, vy)))

    ix, _ = d.tip(("am", "i"))
    d.part("control.gain", "k", pin_at=("in", (ix + 80, signal_row)), k=MIRROR_GAIN)
    # Rotated a quarter turn back, so `n` is up and `u` faces the gain: the current leaves at n,
    # so it flows down through the mirror's load and V(mirror) has the sign of the branch current.
    d.part("source.current.signal", "is", rotation=270, pin_at=("n", (x_is, top + 60)))
    d.part("passive.resistor", "r2", rotation=90, pin_at=("p", (x_r2, top + 60)), R=MIRROR_LOAD)

    bottom = max(d.y(end) for end in (("vs", "n"), ("l1", "n"), ("vm", "n"), ("is", "p"), ("r2", "n"))) + 40
    d.part("routing.ground", "gnd", pin_at=("gnd", (x_src, bottom + 40)))

    # The signals: the sine into the source, the sensed current up through the gain and down
    # into the mirror, and the sensed voltage into a scope.
    d.wire(("sine", "out"), ("vs", "u"), kind=SIG)
    d.wire(("am", "i"), ("k", "in"), (ix, signal_row), kind=SIG)
    gx, _ = d.tip(("k", "out"))
    turn = x_is - 80
    d.wire(("k", "out"), ("is", "u"), (turn, signal_row), (turn, d.y(("is", "u"))), kind=SIG)
    d.wire(("vm", "v"), ("scope", "in"), kind=SIG)

    # The branch: source +, the sensor, the resistor, then the node the inductor and the
    # voltage sensor share.
    d.wire(("vs", "p"), ("am", "p"), (x_src, top), name="in")
    d.wire(("am", "n"), ("r1", "p"))
    node = d.junction(x_l, top)
    d.wire(("r1", "n"), node, name="out")
    d.wire(node, ("l1", "p"))
    d.wire(node, ("vm", "p"), (x_vm, top))

    # The mirror's output node.
    d.wire(("is", "n"), ("r2", "p"), (x_is, top), (x_r2, top), name="mirror")

    # The ground rail, left to right, with a dot at every return.
    rail = d.junction(x_src, bottom)
    d.wire(("vs", "n"), rail)
    d.wire(rail, ("gnd", "gnd"))
    for x, end in ((x_l, ("l1", "n")), (x_vm, ("vm", "n")), (x_is, ("is", "p"))):
        here = d.junction(x, bottom)
        d.wire(rail, here)
        d.wire(end, here)
        rail = here
    d.wire(rail, ("r2", "n"), (x_r2, bottom))

    d.finish(order=("sine", "vs", "am", "r1", "l1", "vm", "scope", "k", "is", "r2", "gnd"))
    return sheet


def measurements() -> list[dict[str, object]]:
    start, end = WINDOW
    window = {"from": start, "to": end}
    return [
        # The sensor's signal, by the name the engine gives a block's output: the part, then
        # the pin.
        {"name": "i_sensed_rms", "type": "rms", "out": "am_i", **window},
        # The same branch, read by the engine itself: the inductor's current.
        {"name": "i_l1_rms", "type": "rms", "out": "I(l1)", **window},
        {"name": "v_l1_rms", "type": "rms", "out": "vm_v", **window},
        {"name": "v_mirror_rms", "type": "rms", "out": "V(mirror)", **window},
    ]


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print(__doc__, file=sys.stderr)
        return 2
    sheet = build()
    # Compiled here, not only in the checker: a generator that emits a document the engine
    # cannot compile has not done its job.
    netlist = sheet.compile("general-simulator")
    out = pathlib.Path(argv[1])
    # 210 ms is ten and a half periods of 50 Hz; 20 us is a thousand samples per period.
    write_document(sheet, out, t_end=0.21, t_step=20e-6, measurements=measurements())
    print(f"wrote {out}")
    print(f"compiles to {len(netlist.splitlines())} netlist lines")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
