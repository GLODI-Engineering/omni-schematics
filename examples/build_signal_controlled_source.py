#!/usr/bin/env python3
"""Author the signal-controlled source example.

    build_signal_controlled_source.py <output.gsim_sch>

The smallest sheet that crosses from signals into a circuit: a sine signal
drives a signal-controlled voltage source, which drives a resistor. The voltage
across the resistor is the sine, in volts, and the current through it is that
voltage over R.

A signal cannot be wired to an electrical node directly; the engine refuses it,
because a signal has no current and a node needs one. The signal-controlled
source is the block that makes the crossing: its value is whatever arrives at
`u`, and its terminals `p` (+) and `n` (-) are ordinary electrical ones. It
compiles to an element `V` whose value is a `kind=sig2phys domain=voltage`
block fed by the sine (gsim-core#245).

10 V peak at 50 Hz into 10 ohm, so the resistor carries 1 A peak.
"""

from __future__ import annotations

import pathlib
import sys

# Explicit, because `python -I` drops the script's own directory from sys.path
# and the checker is entitled to run this in isolated mode.
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))

from _builder import add, cell, write_document
from gsim_tools.schematic import Schematic

EL = "physical-electrical"
SIG = "signal"

AMPLITUDE = 10.0
FREQUENCY = 50.0
RESISTANCE = 10.0


def build() -> Schematic:
    sheet = Schematic("signal_controlled_source", "Signal-controlled source", grid=20)

    # The signal on row 0 feeds the source's `u` from above, which is the side
    # the engine declares for it. The source sits on row 1 with `p` on the left
    # and `n` on the right; the resistor lies on row 2 under it, so the loop is
    # p -> down to R -> along R -> up to n. The ground stands directly under the
    # resistor's `n` end, so the return is one straight wire from a pin to a pin.
    sine = add(
        sheet, "source.sinwave", "sine", va=AMPLITUDE, freq=FREQUENCY, at=cell(0, 0)
    )
    vsig = add(sheet, "source.voltage.signal", "vs", at=cell(2, 1))
    load = add(sheet, "passive.resistor", "rload", R=RESISTANCE, at=cell(2, 2))
    # Off the grid by a quarter cell on purpose: this puts the ground's pin at
    # x = 460, exactly under the resistor's `n` tip, so the return is vertical.
    gnd = add(sheet, "routing.ground", "gnd", at=(420, 420))

    for block in (sine, vsig, load, gnd):
        assert block is not None

    sheet.connect(("sine", "out"), ("vs", "u"), kind=SIG)
    sheet.connect(("vs", "p"), ("rload", "p"), kind=EL, net="out", label="out")
    sheet.connect(("rload", "n"), ("vs", "n"), kind=EL)
    sheet.connect(("gnd", "gnd"), ("rload", "n"), kind=EL)

    return sheet


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print(__doc__, file=sys.stderr)
        return 2
    sheet = build()
    # Compiled here, not only in the checker: a generator that emits a document
    # the engine cannot compile has not done its job.
    netlist = sheet.compile("general-simulator")
    out = pathlib.Path(argv[1])
    # 210 ms is ten and a half periods of 50 Hz, past the "more than ten periods" every
    # example is held to; 20 us is a thousand samples per period, which draws
    # the sine smooth rather than as a polyline.
    write_document(sheet, out, t_end=0.21, t_step=20e-6)
    print(f"wrote {out}")
    print(f"compiles to {len(netlist.splitlines())} netlist lines")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
