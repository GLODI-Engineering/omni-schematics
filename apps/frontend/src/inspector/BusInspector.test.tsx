/**
 * #367: the bus inspector edits what the engine reads (`bus_type`, `select`,
 * `assign`) and offers a declared type's members as choices.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BusInspector } from "./BusInspector";

afterEach(cleanup);

const meas = { name: "meas", members: ["v_out", "i_l"] };

function block(type: string, params: Record<string, unknown>) {
  return { id: "b1", type, params };
}

describe("BusInspector (#367)", () => {
  it("picks bus_type from the document's declared types", () => {
    const onChange = vi.fn();
    render(
      <BusInspector
        block={block("routing.bus_creator", { bus_type: "" })}
        busTypes={[meas, { name: "ctl", members: ["d"] }]}
        onChange={onChange}
      />,
    );
    const pick = screen.getByLabelText("Bus type") as HTMLSelectElement;
    expect([...pick.options].map((option) => option.value)).toEqual(["", "meas", "ctl"]);
    fireEvent.change(pick, { target: { value: "ctl" } });
    expect(onChange).toHaveBeenCalledWith("bus_type", "ctl");
  });

  it("shows a creator's members from its declared type, and writes no member list", () => {
    const onChange = vi.fn();
    render(
      <BusInspector
        block={block("routing.bus_creator", { bus_type: "meas" })}
        busTypes={[meas]}
        onChange={onChange}
      />,
    );
    expect(screen.getByRole("list", { name: "Bus members" }).textContent).toBe("v_outi_l");
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("toggles a selector's `select` by member name", () => {
    const onChange = vi.fn();
    render(
      <BusInspector
        block={block("routing.bus_selector", { bus_type: "meas", select: ["i_l"] })}
        busTypes={[meas]}
        onChange={onChange}
      />,
    );
    expect((screen.getByLabelText("i_l") as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByLabelText("v_out"));
    expect(onChange).toHaveBeenCalledWith("select", ["i_l", "v_out"]);
    fireEvent.click(screen.getByLabelText("i_l"));
    expect(onChange).toHaveBeenCalledWith("select", []);
  });

  it("edits an assignment's `assign`", () => {
    const onChange = vi.fn();
    render(
      <BusInspector
        block={block("routing.bus_assignment", { bus_type: "meas", assign: [] })}
        busTypes={[meas]}
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByLabelText("v_out"));
    expect(onChange).toHaveBeenCalledWith("assign", ["v_out"]);
  });

  it("marks an undeclared type and a member the type does not have", () => {
    render(
      <BusInspector
        block={block("routing.bus_selector", { bus_type: "gone", select: ["x"] })}
        busTypes={[meas]}
        onChange={vi.fn()}
      />,
    );
    const alerts = screen.getAllByRole("alert").map((alert) => alert.textContent);
    expect(alerts.some((text) => text?.includes("No bus type named"))).toBe(true);
    expect(alerts.some((text) => text?.includes("“x” is not a member"))).toBe(true);
  });

  it("no longer edits the `elements` parameter nothing reads", () => {
    render(
      <BusInspector
        block={block("routing.bus_creator", { elements: ["a", "b"] })}
        busTypes={[]}
        onChange={vi.fn()}
      />,
    );
    expect(screen.queryByLabelText("Elements")).toBeNull();
    expect(screen.getByText("This sheet declares no bus type yet.")).toBeTruthy();
  });
});

describe("the Inspector mounts it for a bus block (#367)", () => {
  it("edits a selected selector's `select` in the store", async () => {
    const { Inspector } = await import("./Inspector");
    const { useGraphStore, useUiStore, useLibraryStore } = await import("../store");
    const { loadCatalogFromManifest } = await import("../library/catalog");
    useLibraryStore.setState({ catalog: loadCatalogFromManifest() });
    const state = useGraphStore.getState();
    useGraphStore.setState({
      document: {
        ...state.document,
        model: {
          ...state.document.model,
          bus_types: [meas],
          blocks: [
            {
              id: "taps",
              type: "routing.bus_selector",
              position: [0, 0],
              rotation: 0,
              params: { bus_type: "meas", select: [] },
            } as never,
          ],
          wires: [],
        },
      },
    });
    useUiStore.setState({ selection: new Set(["taps"]) });
    render(<Inspector />);
    expect(screen.getByTestId("bus-inspector")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("v_out"));
    const taps = useGraphStore.getState().document.model.blocks.find((b) => b.id === "taps");
    expect(taps?.params.select).toEqual(["v_out"]);
  });
});

describe("the parameter panel mounts it for a bus block (#367)", () => {
  it("shows the bus inspector instead of free-text rows", async () => {
    const { ComponentParamsPanel } = await import("./ComponentParamsPanel");
    const { useGraphStore, useUiStore, useLibraryStore } = await import("../store");
    const { loadCatalogFromManifest } = await import("../library/catalog");
    useLibraryStore.setState({ catalog: loadCatalogFromManifest() });
    useUiStore.setState({ hierarchyPath: [] });
    const state = useGraphStore.getState();
    useGraphStore.setState({
      document: {
        ...state.document,
        model: {
          ...state.document.model,
          bus_types: [meas],
          blocks: [
            {
              id: "trim",
              type: "routing.bus_assignment",
              position: [0, 0],
              rotation: 0,
              params: { bus_type: "meas", assign: [] },
            } as never,
          ],
          wires: [],
        },
      },
    });
    render(<ComponentParamsPanel blockId="trim" onClose={() => {}} />);
    expect(screen.getByTestId("bus-inspector")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("i_l"));
    const trim = useGraphStore.getState().document.model.blocks.find((b) => b.id === "trim");
    expect(trim?.params.assign).toEqual(["i_l"]);
  });
});

describe("its fields read by label like every other inspector field (#449 e2e)", () => {
  it("puts each parameter's label in the field's first <span>", () => {
    const { container } = render(
      <BusInspector
        block={block("routing.bus_selector", { bus_type: "meas", select: [] })}
        busTypes={[meas]}
        onChange={vi.fn()}
      />,
    );
    // The reading `tests/e2e/actions/schematic.ts`'s `shownParams` does.
    const labels = [...container.querySelectorAll(".inspector-field")].map((field) =>
      field.querySelector("span")?.textContent?.trim(),
    );
    expect(labels).toEqual(expect.arrayContaining(["Bus type", "Select"]));
  });
});
