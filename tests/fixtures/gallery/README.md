# The textbook gallery (#536)

These are the drawings the router and the shipped examples are measured against. Each one is the standard topology, drawn from scratch the way a textbook draws it. No figure is copied. Each part is placed so that its pins land on the grid where the wires meet them, and each wire is drawn by hand with explicit waypoints.

`node scripts/sheet-metrics.mjs tests/fixtures/gallery/*.gsim_sch` prints their numbers. `apps/frontend/src/canvas/quality/drawings-are-held-to-the-metrics-536.test.ts` holds every sheet here to these targets:

| metric | target |
| --- | --- |
| wires through a symbol body | 0 |
| leads drawn back into their own symbol | 0 |
| unmerged same-net parallel runs (closer than 2 grid steps, not on one line) | 0 |
| overlaps between different nets | 0 |
| crossings between different nets | as few as the topology allows, recorded in `metrics-baseline.json` |

The test also compiles each sheet with the engine, so every drawing here is a working circuit.

The case that matters most is a sheet a person draws. `tests/e2e/hand-drawn-buck-boost-536.spec.ts` builds the inverting buck-boost in the editor with the mouse and keyboard only. It inserts each part, turns it, drags it to where `buck_boost_inverting.gsim_sch` has it, and draws every wire pin to pin. The result is held to the same targets, with the parallel-run gap at this gallery's 40, and the crossings must be zero.

`metrics-baseline.json` also records the shipped examples' numbers today. Those are ceilings: a change lowers the recorded number in the same commit. A change that raises one must buy a larger drop in a worse fault on the same sheet, and its journal entry says which. A run through a body is the worst fault, then an overlap with another net, then a lead drawn back, then a crossing.

## The goals, per topology

The rules every drawing follows:
- current flows left to right, from the input on the left to the load on the right;
- a top rail and a ground rail run the width of the sheet, and every return goes straight down to the ground rail;
- shunt parts (capacitors, loads, a hanging inductor) stand vertical between two rails;
- a gate drive sits under or beside its switch, with its `-` on the switch's source, and crosses nothing;
- a junction dot sits wherever three conductors meet.

| topology | sheet | placement |
| --- | --- | --- |
| buck | `buck.gsim_sch` | switch on the top rail; diode vertical from the switching node down to ground, cathode up; inductor on the top rail; C and R vertical shunts |
| boost | `boost.gsim_sch` | inductor on the top rail from the source; switch vertical from the switching node down to ground; diode on the top rail pointing right; C and R vertical shunts |
| inverting buck-boost | `buck_boost_inverting.gsim_sch` | switch on the top rail; inductor vertical from the switching node down to ground; diode on the top rail pointing back toward the switching node (anode on the output); C and R vertical shunts |
| dual active bridge | `dab.gsim_sch` | two full bridges facing each other across the series inductor and the transformer; each leg vertical between its rails, with its midpoint at the middle |
| flyback | later | primary winding and switch in series from the input rail to ground; secondary, diode and output capacitor on the right; dots marked |
| forward | later | as the flyback, with a reset winding and the output inductor on the top rail |
| half bridge | later | two switches stacked between the rails; split capacitors stacked beside them; the transformer between the two midpoints |
| full bridge | later | two legs, each vertical between the rails; the load or transformer between the two midpoints |
| phase-shifted full bridge | `examples/psfb_converter.gsim_sch` | the full bridge, the primary between the two midpoints (with the resonant inductor in series where there is one); the output rectifier and filter on the right |
| LLC | `examples/llc_converter.gsim_sch` | half or full bridge, then Lr, Cr and the transformer in series; the rectifier and filter on the right |
| totem-pole PFC | later | the fast leg and the slow leg, each vertical between the rails; the boost inductor from the AC source to the fast leg's midpoint |

Two crossings in the DAB are part of the topology, one in each bridge. A leg's midpoint has to reach the series inductor or the transformer, and on the way it crosses a wire of the bridge's other leg.

The four drawn here are the hand-drawn sheets used to find the router's faults; the findings are in a comment on #536. The shipped examples are drawn to the same rules by their generators (`examples/build_*.py`, through `examples/_layout.py`): the buck, boost, LLC, phase-shifted full bridge and the diode-bridge boost PFC (`examples/pfc_boost.gsim_sch`). Each crossing they keep is one their topology needs: a winding's or a source's lower end passing a bridge's first leg, and in the full bridge one leg's midpoint passing the other leg. The flyback, forward, half bridge, full bridge and totem-pole PFC are still to be drawn.
