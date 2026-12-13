/**
 * #531, #532: what each signal of a run is shown as, over the buck example compiled by the real
 * engine, so the map the labels come from is the one a run carries.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { beforeAll, describe, expect, it } from "vitest";

import { compileSchematic, initEngine, resetEngineForTests } from "../engine/engine";
import type { Model } from "../model/types";
import type { RunProvenance } from "../shell/run-host";
import { labelOf, signalLabelsFor } from "./signal-labels";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const WASM = join(REPO_ROOT, "packages", "gsim-wasm", "pkg", "gsim_wasm_bg.wasm");

describe("signal labels in the drawing's words", () => {
  let model: Model;
  let labels: Record<string, string>;

  beforeAll(async () => {
    resetEngineForTests();
    const engine = await initEngine(new Uint8Array(readFileSync(WASM)));
    const document = JSON.parse(
      readFileSync(join(REPO_ROOT, "examples", "buck_converter.gsim_sch"), "utf8"),
    );
    model = document.model;
    // The example names its nodes (#531); these tests are about the ones nobody named, so the
    // names are taken off and the compiler goes back to the part-and-pin names it generates.
    for (const wire of model.wires) {
      wire.net = null;
      wire.label = null;
    }
    const compiled = compileSchematic(engine, document.model);
    labels = signalLabelsFor(model, compiled.provenance as RunProvenance);
  }, 30_000);

  it("names a node nobody named after the part and pin a reader thinks of it by", () => {
    // The output node: the load before the capacitor, the inductor or the diode.
    expect(labelOf(labels, "V(n_cout_p)")).toBe("V(R1.p)");
    // The input node: the source, not the switch's drain.
    expect(labelOf(labels, "V(n_sw_d)")).toBe("V(V1.p)");
    // The switching node: the inductor, not the gate drive's source pin that also sits there.
    expect(labelOf(labels, "V(n_dfw_k)")).toBe("V(L1.p)");
  });

  it("names a branch current and power by the part's designator, matching case-blind", () => {
    expect(labelOf(labels, "I(l1)")).toBe("I(L1)");
    expect(labelOf(labels, "I(Dsw)")).toBe("I(S1)");
    expect(labelOf(labels, "P(RLOAD)")).toBe("P(R1)");
  });

  it("leaves ground, a block of several elements and anything unknown as the engine names it", () => {
    expect(labels["v(0)"]).toBeUndefined();
    // The gate drive compiles to two elements; one label for both would hide which is which.
    expect(labelOf(labels, "I(vgate_drive)")).toBe("I(vgate_drive)");
    expect(labelOf(labels, "I(vgate_drive_u)")).toBe("I(vgate_drive_u)");
    expect(labelOf(labels, "gate")).toBe("gate");
    expect(labelOf(labels, "vout_avg")).toBe("vout_avg");
  });

  it("leaves a node the user named to its own name, which is already the engine's", () => {
    const provenance: RunProvenance = {
      elements: [],
      nets: [{ net: "Vout", ports: [{ blocks: ["cout"], port: "p" }] }],
    } as unknown as RunProvenance;
    const named = {
      ...model,
      wires: model.wires.map((wire, index) => (index === 0 ? { ...wire, net: "Vout" } : wire)),
    };
    expect(signalLabelsFor(named, provenance)).toEqual({});
  });

  it("gives no labels for a run with no map", () => {
    expect(signalLabelsFor(model, null)).toEqual({});
  });
});
