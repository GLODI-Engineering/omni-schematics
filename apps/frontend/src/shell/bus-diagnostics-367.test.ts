/**
 * #367: the six bus diagnostics reach the editor naming the blocks they are about.
 *
 * The engine resolves the bus blocks at compile time, so every bus mistake is a compile
 * refusal. The editor marks blocks from a refusal's `where.blocks` (`diagnosticBlocks`),
 * the same L4 path as every other compile code, so nothing bus-specific is needed in the
 * reader. These tests make sure each code actually arrives through that path from the
 * committed engine, starting from a sheet that compiles.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { diagnosticBlocks, readDiagnostic } from "@gensim/webview-protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Engine } from "@gensim/gsim-wasm/compile";
import { compileSchematic, initEngine, resetEngineForTests } from "../engine/engine";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const WASM = join(REPO_ROOT, "packages", "gsim-wasm", "pkg", "gsim_wasm_bg.wasm");
const SHEET = join(REPO_ROOT, "tests", "fixtures", "gsim_sch", "bus_creator.gsim_sch");

interface Model {
  bus_types: { name: string; members: string[] }[];
  blocks: { id: string; type: string; params: Record<string, unknown> }[];
  wires: {
    id: string;
    from: { block: string; port: string };
    to: { block: string; port: string };
  }[];
}

let engine: Engine;
beforeAll(async () => {
  resetEngineForTests();
  engine = await initEngine(new Uint8Array(readFileSync(WASM)));
}, 30_000);
afterAll(() => resetEngineForTests());

function sheet(mutate: (model: Model) => void = () => {}): unknown {
  const document = JSON.parse(readFileSync(SHEET, "utf8"));
  mutate(document.model);
  return document;
}

function refusal(mutate: (model: Model) => void) {
  try {
    compileSchematic(engine, sheet(mutate));
  } catch (error) {
    return readDiagnostic(error);
  }
  throw new Error("the sheet compiled; this case needs one that does not");
}

const block = (model: Model, id: string) => {
  const found = model.blocks.find((b) => b.id === id);
  if (!found) throw new Error(`no block ${id}`);
  return found;
};
const wire = (model: Model, id: string) => {
  const found = model.wires.find((w) => w.id === id);
  if (!found) throw new Error(`no wire ${id}`);
  return found;
};

describe("bus diagnostics through L4 (#367)", () => {
  it("starts from a sheet that compiles: a creator on meas {v, i, p} with three wired pins", () => {
    expect(() => compileSchematic(engine, sheet())).not.toThrow();
  });

  const cases: [string, (model: Model) => void, string[]][] = [
    [
      "unknown-bus-type",
      (m) => {
        block(m, "taps").params.bus_type = "nope";
      },
      ["taps"],
    ],
    [
      "invalid-bus-type",
      (m) => {
        m.bus_types = [{ name: "meas", members: ["v", "v", "p"] }];
      },
      ["bundle", "taps"],
    ],
    [
      "unknown-bus-member",
      (m) => {
        block(m, "taps").params.select = ["v", "q"];
      },
      ["taps"],
    ],
    [
      "bus-type-mismatch",
      (m) => {
        m.bus_types.push({ name: "other", members: ["v", "p"] });
        block(m, "taps").params.bus_type = "other";
      },
      ["taps", "bundle"],
    ],
    [
      "not-a-bus-source",
      (m) => {
        wire(m, "w4").from = { block: "cv", port: "out" };
      },
      ["taps", "cv"],
    ],
    [
      "cyclic-bus",
      (m) => {
        m.blocks.push({
          ...structuredClone(block(m, "taps")),
          id: "trim",
          type: "routing.bus_assignment",
          params: { bus_type: "meas", assign: ["i"] },
        });
        wire(m, "w4").from = { block: "trim", port: "out" };
        m.wires.push({
          ...structuredClone(wire(m, "w1")),
          id: "loop",
          from: { block: "trim", port: "out" },
          to: { block: "trim", port: "in" },
        });
        m.wires.push({
          ...structuredClone(wire(m, "w1")),
          id: "set",
          from: { block: "ci", port: "out" },
          to: { block: "trim", port: "set0" },
        });
      },
      ["taps"],
    ],
  ];

  for (const [code, mutate, blocks] of cases) {
    it(`${code} names ${blocks.join(", ")}`, () => {
      const read = refusal(mutate);
      expect(read?.code).toBe(code);
      expect(read?.stage).toBe("compile");
      expect(diagnosticBlocks(read)).toEqual(blocks);
    });
  }

  it("duplicate-bus-type: a name declared twice is refused, naming no block (gsim-core#228)", () => {
    const read = refusal((m) => {
      m.bus_types.push({ name: "meas", members: ["v", "i", "p"] });
    });
    expect(read?.code).toBe("duplicate-bus-type");
    expect(read?.stage).toBe("compile");
    expect(diagnosticBlocks(read)).toEqual([]);
  });

  it("invalid-bus-type on a type no block uses names no block, so nothing is marked (gsim-core#230)", () => {
    const read = refusal((m) => {
      m.bus_types.push({ name: "spare", members: [] });
    });
    expect(read?.code).toBe("invalid-bus-type");
    expect(diagnosticBlocks(read)).toEqual([]);
  });

  it("refuses a wire past the creator's last member pin, naming the creator and the port", () => {
    const read = refusal((m) => {
      m.blocks.push({ ...structuredClone(block(m, "cp")), id: "cx" });
      m.wires.push({
        ...structuredClone(wire(m, "w3")),
        id: "w7",
        from: { block: "cx", port: "out" },
        to: { block: "bundle", port: "in3" },
      });
    });
    expect(read?.code).toBe("unknown-port");
    expect(diagnosticBlocks(read)).toEqual(["bundle"]);
    expect(read?.where?.port).toBe("in3");
  });
});
