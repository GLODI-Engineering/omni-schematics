/**
 * #518: a switch gate is an electrical pin, driven by a signal-controlled voltage source with
 * its + on g and its - on s (gsim-core#244). A sheet saved before that, with a
 * `converter.sig2phys` wired to the gate, must still open and run for one release, and the
 * person must be told, in the Problems panel, that it will stop compiling.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { beforeAll, describe, expect, it } from "vitest";

import type { Engine } from "@gensim/gsim-wasm/compile";
import { compileSchematic, initEngine, resetEngineForTests } from "../engine/engine";
import { compilerNoteProblems } from "./compiler-notes";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const WASM = join(REPO_ROOT, "packages", "gsim-wasm", "pkg", "gsim_wasm_bg.wasm");

/** The migrated buck, put back the way it was drawn before #518. */
function oldBuck(): unknown {
  const doc = JSON.parse(
    readFileSync(join(REPO_ROOT, "examples", "buck_converter.gsim_sch"), "utf8"),
  ) as {
    model: {
      blocks: Array<{ id: string; type: string; params: Record<string, unknown> }>;
      wires: Array<{ from: { block: string; port: string }; to: { block: string; port: string } }>;
    };
  };
  const drive = doc.model.blocks.find((block) => block.id === "gate_drive");
  if (!drive) throw new Error("the buck example has no gate_drive");
  drive.type = "converter.sig2phys";
  drive.params = { domain: "voltage" };
  doc.model.wires = doc.model.wires.filter(
    (wire) => !(wire.from.block === "gate_drive" && wire.from.port === "n"),
  );
  for (const wire of doc.model.wires) {
    for (const end of [wire.from, wire.to]) {
      if (end.block !== "gate_drive") continue;
      if (end.port === "u") end.port = "in";
      if (end.port === "p") end.port = "out";
    }
  }
  return doc;
}

describe("an old sheet's sig2phys gate drive (#518)", () => {
  let engine: Engine;

  beforeAll(async () => {
    resetEngineForTests();
    engine = await initEngine(new Uint8Array(readFileSync(WASM)));
  }, 30_000);

  it("the migrated example compiles with no note", () => {
    const document = JSON.parse(
      readFileSync(join(REPO_ROOT, "examples", "buck_converter.gsim_sch"), "utf8"),
    );
    const { netlist, notes } = compileSchematic(engine, document);
    expect(notes).toEqual([]);
    // + on the gate, - on the switch's source node, which is the freewheel diode's cathode.
    expect(netlist).toMatch(/^Vgate_drive n_gate_drive_p n_dfw_k Vgate_drive_u$/m);
    expect(netlist).toContain("ctrl=Vgate_drive_u");
  });

  it("still compiles the old drawing, and the deprecation reaches the panel as a warning", () => {
    const { netlist, notes } = compileSchematic(engine, oldBuck());
    expect(netlist).toContain("Dsw ");
    const deprecation = notes.filter((note) => /deprecated/.test(note));
    expect(deprecation).toHaveLength(1);
    expect(deprecation[0]).toContain("source.voltage.signal");

    const problems = compilerNoteProblems(notes);
    expect(problems.find((p) => /deprecated/.test(p.message))?.severity).toBe("warning");
  });

  it("keeps every other note at info", () => {
    expect(compilerNoteProblems(["node 'x' has no DC path to ground"])[0].severity).toBe("info");
  });
});
