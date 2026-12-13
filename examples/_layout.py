"""Draw an example the way a textbook draws it (#536).

The examples used to place their parts on a coarse grid and leave every wire to the editor's
router. The router does what it can, but it cannot move a part, and most of what was wrong
with those sheets was placement: a ground symbol above the pins that return to it, a gate
drive below the ground rail. So a sheet here is drawn, not routed:

* a part is placed **by the tip of one of its pins** -- ``pin=("p", (x, y))`` -- so the wires
  that meet it land on the grid where they are drawn;
* every wire is an explicit orthogonal polyline, written into the document as its waypoints;
* every point where three conductors meet is a junction block, so the dot is drawn there.

Pin geometry is read from the committed engine catalogue
(``apps/frontend/src/library/engine-catalog.json``): each port's side and offset on the
symbol's box, turned and mirrored the way ``canvas/nodes/port-hit-test.ts`` does it. It is
plain data so a generator needs no Node and no browser. The editor's own geometry checks
the result: ``drawings-are-held-to-the-metrics-536.test.ts`` measures every example with
the canvas's code, so a disagreement between this file and the canvas fails a test.
"""

from __future__ import annotations

import functools
import json
import pathlib
from typing import Any

from _builder import add

#: The editor draws a catalogue symbol at this scale (``SYMBOL_SCALE`` in port-hit-test.ts).
SCALE = 2
#: A pin's lead runs this far out of the symbol (``STUB_LENGTH`` in port-hit-test.ts).
STUB = 20
GRID = 20

_CATALOG = (
    pathlib.Path(__file__).resolve().parent.parent
    / "apps"
    / "frontend"
    / "src"
    / "library"
    / "engine-catalog.json"
)

_OUT = {"left": (-1, 0), "right": (1, 0), "top": (0, -1), "bottom": (0, 1)}

EL = "physical-electrical"
SIG = "signal"

Point = tuple[int, int]
End = tuple[str, str]


@functools.cache
def _symbols() -> dict[str, dict[str, Any]]:
    entries = json.loads(_CATALOG.read_text(encoding="utf-8"))
    return {entry["metadata"]["name"]: entry["metadata"] for entry in entries}


def _ports(type_name: str) -> tuple[tuple[float, float], dict[str, tuple[str, float]]]:
    meta = _symbols()[type_name]
    ports = meta["ports"]
    if ports.get("variadic_inputs") or ports.get("variadic_outputs"):
        raise ValueError(f"{type_name}: variadic ports are not laid out here")
    found = {}
    for port in [*ports.get("inputs", []), *ports.get("outputs", [])]:
        if "side" not in port or "offset" not in port:
            raise ValueError(f"{type_name}.{port['id']}: no side/offset (an svg-placed port)")
        found[port["id"]] = (port["side"], port["offset"])
    w, h = meta["symbol"]["bbox"]
    return (w, h), found


def _turn(x: float, y: float, w: float, h: float, mirror: str, rotation: int) -> tuple[float, float]:
    """A point on the unrotated box, mirrored then rotated about the box's own frame."""
    if mirror == "x":
        y = h - y
    elif mirror == "y":
        x = w - x
    return {
        0: (x, y),
        90: (h - y, x),
        180: (w - x, h - y),
        270: (y, w - x),
    }[rotation]


def _direction(side: str, mirror: str, rotation: int) -> Point:
    dx, dy = _OUT[side]
    if mirror == "x":
        dy = -dy
    elif mirror == "y":
        dx = -dx
    for _ in range(rotation // 90):
        dx, dy = -dy, dx
    return dx, dy


def pin(type_name: str, at: Point, rotation: int, mirror: str, port: str) -> tuple[Point, Point]:
    """The lead tip of ``port`` and the direction it leaves the symbol in."""
    (w, h), ports = _ports(type_name)
    side, offset = ports[port]
    base = {"left": (0, offset), "right": (w, offset), "top": (offset, 0), "bottom": (offset, h)}[
        side
    ]
    x, y = _turn(base[0], base[1], w, h, mirror, rotation)
    d = _direction(side, mirror, rotation)
    tip = (at[0] + x * SCALE + d[0] * STUB, at[1] + y * SCALE + d[1] * STUB)
    return (round(tip[0]), round(tip[1])), d


class Drawing:
    """A schematic drawn part by part and wire by wire.

    Nothing reaches the sheet until ``finish``, which adds the parts in the order it is given.
    The netlist lists elements in the order the document holds its blocks, so a sheet that is
    redrawn keeps its netlist byte for byte only if its blocks keep their order -- and parts
    are placed here in whatever order their pins depend on each other.
    """

    def __init__(self, sheet: Any):
        self.sheet = sheet
        self.parts: dict[str, tuple[str, Point, int, str]] = {}
        self._adds: dict[str, tuple[tuple[Any, ...], dict[str, Any]]] = {}
        self._connects: list[tuple[tuple[Any, ...], dict[str, Any]]] = []
        self._names: list[tuple[int, str]] = []
        self._junctions = 0
        self._wires = 0

    def part(
        self,
        type_name: str,
        part_id: str,
        *,
        rotation: int = 0,
        mirror: str | None = None,
        pin_at: tuple[str, Point] | None = None,
        at: Point | None = None,
        **params: Any,
    ) -> str:
        """Place a part with the lead tip of ``pin_at[0]`` at ``pin_at[1]`` (or its corner at ``at``)."""
        m = mirror or "none"
        if pin_at is not None:
            port, (x, y) = pin_at
            (tx, ty), _ = pin(type_name, (0, 0), rotation, m, port)
            at = (x - tx, y - ty)
        if at is None:
            raise ValueError(f"{part_id}: give pin_at or at")
        self._adds[part_id] = (
            (type_name, part_id),
            {"at": at, "rotation": rotation, "mirror": mirror, **params},
        )
        self.parts[part_id] = (type_name, at, rotation, m)
        return part_id

    def tip(self, end: End) -> Point:
        part_id, port = end
        type_name, at, rotation, mirror = self.parts[part_id]
        if type_name == "routing.junction":
            return at
        return pin(type_name, at, rotation, mirror, port)[0]

    def x(self, end: End) -> int:
        return self.tip(end)[0]

    def y(self, end: End) -> int:
        return self.tip(end)[1]

    def junction(self, x: int, y: int, kind: str = EL) -> End:
        """A dot where three or more conductors meet."""
        self._junctions += 1
        part_id = f"j{self._junctions}"
        self._adds[part_id] = (("routing.junction", part_id), {"at": (x, y), "domain": kind})
        self.parts[part_id] = ("routing.junction", (x, y), 0, "none")
        return (part_id, "node")

    def wire(
        self, a: End, b: End, *via: Point, kind: str = EL, name: str | None = None
    ) -> None:
        """A wire from ``a`` to ``b`` through ``via``; one bend is added when two ends do not line up.

        ``name`` names the node this wire is on, as the editor's Label tool does: every wire of the
        node carries it as ``net``, which is what the netlist calls the node, and this wire also
        carries it as ``label``, so the name is drawn here.
        """
        pa, pb = self.tip(a), self.tip(b)
        points = [pa, *via, pb]
        if len(points) == 2 and pa[0] != pb[0] and pa[1] != pb[1]:
            raise ValueError(f"{a} -> {b}: the ends do not line up, give the bend")
        for p, q in zip(points, points[1:]):
            if p[0] != q[0] and p[1] != q[1]:
                raise ValueError(f"{a} -> {b}: diagonal segment {p} -> {q}")
        inner: list[list[int]] = []
        for i in range(1, len(points) - 1):
            prev, here, nxt = points[i - 1], points[i], points[i + 1]
            if here == prev or (prev[0] == here[0] == nxt[0]) or (prev[1] == here[1] == nxt[1]):
                continue
            inner.append([here[0], here[1]])
        self._wires += 1
        self._connects.append(((a, b), {"kind": kind, "id": f"wire{self._wires}", "waypoints": inner}))
        if name is not None:
            if kind == SIG:
                raise ValueError(f"{a} -> {b}: a signal wire is not on a node, it takes no name")
            self._names.append((len(self._connects) - 1, name))

    def _name_nodes(self) -> None:
        """Spread each ``name`` over its node: wires that share an end are on one node."""
        node_wires = [i for i, (_, kw) in enumerate(self._connects) if kw["kind"] != SIG]
        parent = {i: i for i in node_wires}

        def root(i: int) -> int:
            while parent[i] != i:
                parent[i] = parent[parent[i]]
                i = parent[i]
            return i

        first_at: dict[End, int] = {}
        for i in node_wires:
            for end in self._connects[i][0]:
                if end in first_at:
                    parent[root(i)] = root(first_at[end])
                else:
                    first_at[end] = i
        named: dict[int, str] = {}
        for i, name in self._names:
            if named.get(root(i), name) != name:
                raise ValueError(f"one node named both {named[root(i)]!r} and {name!r}")
            named[root(i)] = name
            self._connects[i][1]["label"] = name
        if len(set(named.values())) != len(named):
            raise ValueError(f"two nodes share a name: {sorted(named.values())}")
        for i in node_wires:
            if root(i) in named:
                self._connects[i][1]["net"] = named[root(i)]

    def finish(self, order: list[str] | tuple[str, ...] = ()) -> None:
        """Write the parts (``order`` first, then the rest as placed), then the wires."""
        for part_id in [*order, *(p for p in self._adds if p not in order)]:
            (type_name, _), kwargs = self._adds[part_id]
            if type_name == "routing.junction":
                self.sheet.add(
                    type_name,
                    id=part_id,
                    params={},
                    paradigm="routing",
                    domain=kwargs["domain"],
                    at=kwargs["at"],
                )
            else:
                add(self.sheet, type_name, part_id, **kwargs)
        self._name_nodes()
        for args, kwargs in self._connects:
            self.sheet.connect(*args, **kwargs)
