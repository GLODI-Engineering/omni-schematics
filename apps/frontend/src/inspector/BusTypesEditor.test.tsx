/**
 * #367: the sheet's bus types are declared in one place, beside `.PARAM`.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useGraphStore } from "../store";
import { BusTypesEditor, membersProblem } from "./BusTypesEditor";

afterEach(cleanup);

const meas = { name: "meas", members: ["v_out", "i_l"] };

describe("BusTypesEditor (#367)", () => {
  it("adds a type with a fresh name", () => {
    const onChange = vi.fn();
    render(<BusTypesEditor types={[meas]} usage={{}} onChange={onChange} />);
    fireEvent.click(screen.getByText("Add bus type"));
    expect(onChange).toHaveBeenCalledWith([meas, { name: "bus1", members: ["m1"] }]);
  });

  it("commits members in the order written", () => {
    const onChange = vi.fn();
    render(<BusTypesEditor types={[meas]} usage={{}} onChange={onChange} />);
    const field = screen.getByDisplayValue("v_out, i_l");
    fireEvent.change(field, { target: { value: "i_l, v_out, i_c" } });
    fireEvent.blur(field);
    expect(onChange).toHaveBeenCalledWith([{ name: "meas", members: ["i_l", "v_out", "i_c"] }]);
  });

  it("refuses a repeated member, as the engine would", () => {
    const onChange = vi.fn();
    render(<BusTypesEditor types={[meas]} usage={{}} onChange={onChange} />);
    const field = screen.getByDisplayValue("v_out, i_l");
    fireEvent.change(field, { target: { value: "v_out, v_out" } });
    fireEvent.blur(field);
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain("listed twice");
    expect(membersProblem([])).toContain("at least one");
  });

  it("reports a rename so the blocks can follow it", () => {
    const onChange = vi.fn();
    render(<BusTypesEditor types={[meas]} usage={{ meas: 2 }} onChange={onChange} />);
    expect(screen.getByText("Used by 2 bus blocks")).toBeTruthy();
    const field = screen.getByDisplayValue("meas");
    fireEvent.change(field, { target: { value: "sense" } });
    fireEvent.blur(field);
    expect(onChange).toHaveBeenCalledWith([{ ...meas, name: "sense" }], {
      from: "meas",
      to: "sense",
    });
  });

  it("refuses a name another type has", () => {
    const onChange = vi.fn();
    render(
      <BusTypesEditor
        types={[meas, { name: "ctl", members: ["d"] }]}
        usage={{}}
        onChange={onChange}
      />,
    );
    const field = screen.getByDisplayValue("ctl");
    fireEvent.change(field, { target: { value: "meas" } });
    fireEvent.blur(field);
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("setBusTypes (#367)", () => {
  it("renames the type on every bus block that names it, in subsystems too", () => {
    const state = useGraphStore.getState();
    const bus = (id: string, bus_type: string) =>
      ({ id, type: "routing.bus_selector", params: { bus_type, select: [] } }) as never;
    useGraphStore.setState({
      document: {
        ...state.document,
        model: {
          ...state.document.model,
          bus_types: [meas],
          blocks: [
            bus("a", "meas"),
            bus("b", "other"),
            {
              id: "sub",
              type: "hierarchy.subsystem.virtual",
              params: {},
              subsystem: { blocks: [bus("c", "meas")], wires: [] },
            } as never,
          ],
        },
      },
    });
    const graph = useGraphStore.getState();
    graph.transact("rename", () =>
      graph.setBusTypes([{ ...meas, name: "sense" }], { from: "meas", to: "sense" }),
    );
    const model = useGraphStore.getState().document.model;
    expect(model.bus_types).toEqual([{ ...meas, name: "sense" }]);
    const types = (
      blocks: { id: string; params: Record<string, unknown>; subsystem?: { blocks: never[] } }[],
    ): string[] =>
      blocks.flatMap((b) => [
        `${b.id}:${String(b.params.bus_type ?? "")}`,
        ...(b.subsystem ? types(b.subsystem.blocks) : []),
      ]);
    expect(types(model.blocks as never)).toEqual(["a:sense", "b:other", "sub:", "c:sense"]);
  });

  it("removes the section when no type is left", () => {
    const graph = useGraphStore.getState();
    graph.transact("clear", () => graph.setBusTypes([]));
    expect("bus_types" in useGraphStore.getState().document.model).toBe(false);
  });
});
