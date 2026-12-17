/**
 * #593: the four parts that cross between the circuit and signals can be found, and draw their
 * pins where the catalogue puts their ports.
 *
 * - `sensor.current`, in series: `p`, `n` electrical, `i` out on top;
 * - `sensor.voltage`, in parallel: `p`, `n` electrical, `v` out on top;
 * - `source.voltage.signal` and `source.current.signal`: `u` in on top, `p`, `n` electrical.
 *
 * The drawing used for each is the three-pin one in `component-symbols.tsx`. The two-terminal
 * meter artwork in `symbols/` (`ammeter.tsx`, `voltageSensor.tsx`) is keyed under a name no
 * catalogue type reaches, and it must stay that way: it has no signal pin, so a sensor drawn
 * with it would show a pin the user cannot see.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { LibraryActivity } from "../../library/LibraryActivity";
import { loadCatalogFromManifest } from "../../library/catalog";
import catalog from "../../library/engine-catalog.json";
import { useLibraryStore } from "../../store";
import { getSchematicSymbol } from "./component-symbols";
import { type PortDescriptor, SYMBOL_SCALE, getPortStubTip } from "./port-hit-test";

const PARTS = {
  "sensor.current": { signal: "i", label: "Current sensor", draws: "[data-sensor=current]" },
  "sensor.voltage": { signal: "v", label: "Voltage sensor", draws: "[data-sensor=voltage]" },
  "source.voltage.signal": {
    signal: "u",
    label: "Signal-controlled voltage source",
    draws: "[data-source=signal-voltage]",
  },
  "source.current.signal": {
    signal: "u",
    label: "Signal-controlled current source",
    draws: "[data-source=signal-current]",
  },
} as const;

type Port = { id: string; side: PortDescriptor["side"]; offset: number };

function entry(type: string) {
  const found = (catalog as Array<{ metadata: Record<string, unknown> }>).find(
    (e) => e.metadata.name === type,
  );
  if (!found) throw new Error(`${type} is not in the catalogue`);
  const meta = found.metadata as {
    symbol: { bbox: [number, number] };
    ports: { inputs: Port[]; outputs: Port[] };
  };
  const ports = Object.fromEntries(
    [...meta.ports.inputs, ...meta.ports.outputs].map((p) => [p.id, p]),
  );
  return { bbox: meta.symbol.bbox, ports };
}

describe("the domain-crossing parts are where the catalogue says (#593)", () => {
  for (const [type, part] of Object.entries(PARTS)) {
    it(`${type}: p left, n right, ${part.signal} on top, each at the middle of its side`, () => {
      const { bbox, ports } = entry(type);
      expect(ports.p).toMatchObject({ side: "left", offset: bbox[1] / 2 });
      expect(ports.n).toMatchObject({ side: "right", offset: bbox[1] / 2 });
      expect(ports[part.signal]).toMatchObject({ side: "top", offset: bbox[0] / 2 });
    });

    it(`${type}: the drawing's leads end on those three pins`, () => {
      const { bbox } = entry(type);
      const [w, h] = bbox;
      const symbol = getSchematicSymbol(type);
      expect(symbol, `${type} has no drawing`).toBeTruthy();
      const { container } = render(
        <svg>{symbol?.render({ width: w, height: h, rotation: 0, mirror: "none" } as never)}</svg>,
      );
      expect(
        container.querySelector(part.draws),
        `${type} draws someone else's art`,
      ).not.toBeNull();
      const lines = [...container.querySelectorAll("line")].map((l) =>
        ["x1", "y1", "x2", "y2"].map((a) => Number(l.getAttribute(a))),
      );
      const touches = (x: number, y: number, slack = 0) =>
        lines.some(
          ([x1, y1, x2, y2]) =>
            (Math.abs(x1 - x) <= slack && Math.abs(y1 - y) <= slack) ||
            (Math.abs(x2 - x) <= slack && Math.abs(y2 - y) <= slack),
        );
      expect(touches(0, h / 2), "no lead reaches p").toBe(true);
      expect(touches(w, h / 2), "no lead reaches n").toBe(true);
      // The sensor's stub ends under its arrowhead, which itself touches the edge.
      expect(touches(w / 2, 0, 2), `no stub reaches ${part.signal}`).toBe(true);
    });

    it(`${type}: the pins turn with the part`, () => {
      const { bbox, ports } = entry(type);
      const centre = (bbox[0] * SYMBOL_SCALE) / 2;
      const tip = (id: string, rotation: 0 | 90 | 180 | 270) => {
        const t = getPortStubTip(
          { position: [0, 0], rotation, mirror: "none" } as never,
          ports[id] as PortDescriptor,
          bbox,
        );
        return [Math.sign(t.x - centre), Math.sign(t.y - centre)];
      };
      // Clockwise, as the canvas turns a part: left -> top -> right -> bottom.
      expect(tip("p", 0)).toEqual([-1, 0]);
      expect(tip("p", 90)).toEqual([0, -1]);
      expect(tip(part.signal, 90)).toEqual([1, 0]);
      expect(tip("n", 90)).toEqual([0, 1]);
      expect(tip(part.signal, 180)).toEqual([0, 1]);
      expect(tip(part.signal, 270)).toEqual([-1, 0]);
    });
  }
});

describe("the domain-crossing parts are found in the library (#593)", () => {
  beforeEach(() => {
    useLibraryStore.setState({
      catalog: loadCatalogFromManifest(),
      activeSimulator: "general-simulator",
      recentlyUsed: [],
    });
  });

  const search = (query: string) => {
    render(<LibraryActivity />);
    fireEvent.change(screen.getByLabelText("Search components"), { target: { value: query } });
    return screen.getByRole("group", { name: `Search results for ${query}` }).textContent ?? "";
  };

  const cases: Array<[string, string[]]> = [
    ["current sensor", [PARTS["sensor.current"].label]],
    ["ammeter", [PARTS["sensor.current"].label]],
    ["voltmeter", [PARTS["sensor.voltage"].label]],
    ["sensor", [PARTS["sensor.current"].label, PARTS["sensor.voltage"].label]],
    ["VSIG", [PARTS["source.voltage.signal"].label]],
    ["ISIG", [PARTS["source.current.signal"].label]],
  ];
  for (const [query, labels] of cases) {
    it(`"${query}" finds ${labels.join(" and ")}`, () => {
      const text = search(query);
      for (const label of labels) expect(text).toContain(label);
    });
  }
});
