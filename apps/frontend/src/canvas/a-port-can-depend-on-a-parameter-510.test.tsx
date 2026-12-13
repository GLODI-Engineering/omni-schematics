/**
 * #510: a port can depend on a parameter. A catalogue port may carry `visible_when`, in the
 * grammar parameters use; the block has the port only while the condition holds. It is then
 * neither drawn nor part of a net, and a wire still landing on it is flagged, not dropped.
 *
 * `control.pid`'s clamp pins are the case: they mean something only while `clamp` is `signal`.
 * gsim-core marks them in its catalogue (gsim-core#297), and the test reads the shipped copy.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { render } from "@testing-library/react";
import Ajv from "ajv/dist/2020";
import { ReactFlowProvider } from "reactflow";
import { describe, expect, it } from "vitest";

import manifest from "../library/engine-catalog.json";
import type { Block, BlockMetadata, ParamValue, Wire } from "../model/types";
import BlockNode from "./nodes/BlockNode";
import { resolveBlockPorts } from "./nodes/resolve-ports";
import { findUnknownPortRefs } from "./topology";

const SIGNAL_ONLY = { clamp: ["signal"] };

/** The catalogue's PID with its clamp pins marked the way gsim-core marks them. */
function pid(): BlockMetadata {
  const entry = (manifest as Array<{ metadata: BlockMetadata }>).find(
    (item) => item.metadata.name === "control.pid",
  );
  if (!entry) throw new Error("control.pid is not in the catalogue");
  // gsim-core marks the clamp pins in its catalogue since gsim-core#297; the copy here is the
  // shipped one, unmodified.
  return entry.metadata;
}

function block(params: Record<string, ParamValue>): Block {
  return {
    id: "ctl",
    type: "control.pid",
    paradigm: "signal-flow",
    domain: "signal",
    fidelity: "ideal",
    position: [0, 0],
    rotation: 0,
    mirror: "none",
    params,
    ic: {},
  } as Block;
}

const ids = (metadata: BlockMetadata, params: Record<string, ParamValue>) =>
  resolveBlockPorts(metadata, params).inputs.map((port) => port.id);

describe("the block-metadata schema (#510)", () => {
  const ajv = new Ajv({ strict: true, allErrors: true });
  ajv.addSchema(
    JSON.parse(
      readFileSync(
        resolve(
          process.cwd(),
          "../../packages/schemas/definitions/blocks/block-metadata.schema.json",
        ),
        "utf-8",
      ),
    ),
    "block-metadata",
  );
  const valid = (def: string, value: unknown) => {
    const check = ajv.getSchema(`block-metadata#/$defs/${def}`);
    if (!check) throw new Error(`no $defs/${def}`);
    return check(value);
  };
  const hi = { id: "clamp_hi", label: "hi", kind: { domain: "signal" }, side: "top", offset: 30 };

  it("allows visible_when on a port and on a fidelity port, in the parameters' grammar", () => {
    expect(valid("Port", { ...hi, visible_when: SIGNAL_ONLY })).toBe(true);
    expect(
      valid("FidelityPort", {
        id: "clamp_hi",
        kind: "signal",
        direction: "in",
        visible_when: SIGNAL_ONLY,
      }),
    ).toBe(true);
  });

  it("refuses a condition that is not one", () => {
    expect(valid("Port", { ...hi, visible_when: {} })).toBe(false);
    expect(valid("Port", { ...hi, visible_when: { clamp: [] } })).toBe(false);
    expect(valid("Port", { ...hi, visible_when: { clamp: "signal" } })).toBe(false);
  });
});

describe("a port that depends on a parameter (#510)", () => {
  it("is absent while the condition is false, the default included, and present when true", () => {
    const metadata = pid();
    expect(ids(metadata, {})).toEqual(["in"]);
    expect(ids(metadata, { clamp: "fixed" })).toEqual(["in"]);
    expect(ids(metadata, { clamp: "signal" })).toEqual(["in", "clamp_hi", "clamp_lo"]);
  });

  it("is declared by the shipped catalogue on both PIDs' clamp pins (gsim-core#297)", () => {
    for (const name of ["control.pid", "control.discrete_pid"]) {
      const entry = (manifest as Array<{ metadata: BlockMetadata }>).find(
        (item) => item.metadata.name === name,
      );
      const clamps = (entry?.metadata.ports.inputs ?? []).filter((port) =>
        ["clamp_hi", "clamp_lo"].includes(port.id),
      );
      expect(clamps.map((port) => [port.id, port.visible_when])).toEqual([
        ["clamp_hi", SIGNAL_ONLY],
        ["clamp_lo", SIGNAL_ONLY],
      ]);
    }
  });

  it("leaves a block whose ports carry no condition exactly as declared", () => {
    const entry = (manifest as Array<{ metadata: BlockMetadata }>).find(
      (item) => item.metadata.name === "control.integrator",
    );
    const metadata = entry?.metadata as BlockMetadata;
    // The same arrays, so a memoised node does not redraw.
    expect(resolveBlockPorts(metadata, {}).inputs).toBe(metadata.ports.inputs);
  });

  it("is drawn on the canvas only while the condition holds", () => {
    const metadata = pid();
    const draw = (params: Record<string, ParamValue>) => (
      <ReactFlowProvider>
        <BlockNode
          id="ctl"
          type="block"
          data={{ block: block(params), metadata } as never}
          selected={false}
          zIndex={0}
          isConnectable={false}
          xPos={0}
          yPos={0}
          dragging={false}
        />
      </ReactFlowProvider>
    );
    const handles = (root: HTMLElement) =>
      [...root.querySelectorAll("[data-handleid]")].map((h) => h.getAttribute("data-handleid"));

    const { container, rerender } = render(draw({ clamp: "fixed" }));
    expect(handles(container)).not.toContain("clamp_hi");
    expect(handles(container)).not.toContain("clamp_lo");
    expect(handles(container)).toContain("in");

    rerender(draw({ clamp: "signal" }));
    expect(handles(container)).toContain("clamp_hi");
    expect(handles(container)).toContain("clamp_lo");

    rerender(draw({ clamp: "fixed" }));
    expect(handles(container)).not.toContain("clamp_hi");
  });

  it("flags a wire still landing on it, and keeps the wire", () => {
    const metadata = pid();
    const wires: Wire[] = [
      {
        id: "w_hi",
        from: { block: "lim", port: "out" },
        to: { block: "ctl", port: "clamp_hi" },
        waypoints: [],
      } as unknown as Wire,
    ];
    const catalog = { "control.pid": metadata } as Record<string, BlockMetadata>;
    const fixed = findUnknownPortRefs(
      { blocks: [{ id: "lim", type: "absent.type" }, block({ clamp: "fixed" })], wires },
      catalog,
    );
    expect(fixed).toEqual([
      expect.objectContaining({
        id: "hidden-port:w_hi:to",
        severity: "warning",
        blockId: "ctl",
        portId: "clamp_hi",
        summary: expect.stringContaining("only when clamp is signal"),
      }),
    ]);
    const signal = findUnknownPortRefs(
      { blocks: [{ id: "lim", type: "absent.type" }, block({ clamp: "signal" })], wires },
      catalog,
    );
    expect(signal).toEqual([]);
  });
});
