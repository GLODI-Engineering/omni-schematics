/**
 * A parameter the catalogue says is hidden is not offered, and keeps its value (#464).
 *
 * The conditions are gsim-core#186's for `control.pid`, laid on the shipped catalogue entry,
 * because the catalogue that carries them arrives only after gsim-core can validate it against
 * this repository's schema -- which is what this change makes possible.
 */
import { fireEvent, render } from "@testing-library/react";
import React from "react";
import { beforeEach, describe, expect, it } from "vitest";

import catalogManifest from "../library/engine-catalog.json" with { type: "json" };
import type { BlockMetadata } from "../model/types";
import { useGraphStore, useLibraryStore, useUiStore } from "../store";
import { Inspector } from "./Inspector";
import { isParamVisible } from "./param-visibility";

const CONDITIONS: Record<string, Record<string, string[]>> = {
  ki: { structure: ["pi", "pid"], form: ["parallel"] },
  ti: { structure: ["pi", "pid"], form: ["ideal"] },
  kd: { structure: ["pd", "pid"], form: ["parallel"] },
  td: { structure: ["pd", "pid"], form: ["ideal"] },
  n: { structure: ["pd", "pid"] },
};

function pidMetadata(): BlockMetadata {
  const entry = (catalogManifest as unknown as { metadata: BlockMetadata }[]).find(
    (candidate) => candidate.metadata.name === "control.pid",
  );
  if (!entry) throw new Error("control.pid is not in the catalogue");
  return {
    ...entry.metadata,
    params: entry.metadata.params.map((param) =>
      CONDITIONS[param.name] ? { ...param, visible_when: CONDITIONS[param.name] } : param,
    ),
  };
}

function seed(params: Record<string, string | number>) {
  const state = useGraphStore.getState();
  useGraphStore.setState({
    document: {
      ...state.document,
      model: {
        ...state.document.model,
        blocks: [
          {
            id: "pid1",
            type: "control.pid",
            paradigm: "signal-flow",
            domain: "signal",
            fidelity: "ideal",
            position: [0, 0],
            rotation: 0,
            mirror: "none",
            params,
            ic: {},
          },
        ],
        wires: [],
      },
    },
  } as never);
  useLibraryStore.setState({ catalog: { "control.pid": pidMetadata() } } as never);
  useUiStore.setState({ selection: new Set(["pid1"]), hierarchyPath: [] } as never);
}

function shown(container: HTMLElement): string[] {
  return [...container.querySelectorAll("[data-param-name]")].map(
    (node) => node.getAttribute("data-param-name") as string,
  );
}

beforeEach(() => {
  useUiStore.setState({ selection: new Set<string>() } as never);
});

describe("isParamVisible", () => {
  const params = pidMetadata().params;
  const ti = params.find((param) => param.name === "ti");
  if (!ti) throw new Error("no ti");

  it("shows a field with no condition", () => {
    const kp = params.find((param) => param.name === "kp");
    expect(kp && isParamVisible(kp, params, {})).toBe(true);
  });

  it("reads a controller the block does not carry from its default", () => {
    // Defaults are structure `pid`, form `parallel`: `ti` is an ideal-form field.
    expect(isParamVisible(ti, params, {})).toBe(false);
    expect(isParamVisible(ti, params, { form: "ideal" })).toBe(true);
  });

  it("needs every key to match", () => {
    expect(isParamVisible(ti, params, { form: "ideal", structure: "pd" })).toBe(false);
  });

  it("ignores a key that names no parameter rather than hiding the field", () => {
    const odd = { ...ti, visible_when: { nonexistent: ["x"] } };
    expect(isParamVisible(odd, params, {})).toBe(true);
  });
});

describe("the inspector", () => {
  it("offers a PD no integral field in either form", () => {
    for (const form of ["parallel", "ideal"]) {
      seed({ structure: "pd", form });
      const { container, unmount } = render(React.createElement(Inspector));
      const names = shown(container);
      expect(names).not.toContain("ki");
      expect(names).not.toContain("ti");
      expect(names).toContain(form === "ideal" ? "td" : "kd");
      unmount();
    }
  });

  it("offers an ideal-form PI or PID Ti and not Ki", () => {
    for (const structure of ["pi", "pid"]) {
      seed({ structure, form: "ideal" });
      const { container, unmount } = render(React.createElement(Inspector));
      const names = shown(container);
      expect(names).toContain("ti");
      expect(names).not.toContain("ki");
      unmount();
    }
  });

  /** Pick a structure the way a person does: in the inspector's own dropdown. */
  function pickStructure(container: HTMLElement, value: string) {
    const select = container.querySelector('[data-param-name="structure"] select');
    if (!select) throw new Error("no structure dropdown");
    fireEvent.change(select, { target: { value } });
  }

  it("follows a structure change, and gives back the value typed before", () => {
    seed({ structure: "pid", form: "ideal", ti: 0.25 });
    const { container } = render(React.createElement(Inspector));
    expect(shown(container)).toContain("ti");

    pickStructure(container, "pd");
    expect(shown(container)).not.toContain("ti");
    const hidden = useGraphStore.getState().document.model.blocks[0]?.params;
    expect(hidden?.ti).toBe(0.25);

    pickStructure(container, "pid");
    expect(shown(container)).toContain("ti");
    expect(useGraphStore.getState().document.model.blocks[0]?.params.ti).toBe(0.25);
  });
});
