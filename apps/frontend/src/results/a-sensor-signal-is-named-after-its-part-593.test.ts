/**
 * #593: a sensor's signal is shown as the part and pin a reader sees on the sheet, `Am1.i`.
 *
 * The engine names a block's output after the block's id (`am_i`), and a part placed from the
 * library has an id ending in a UUID, so a sensed current reached the waveform list as
 * `sensor-current-3f2a…_i`. Sensors were also drawn with no designator at all: they are paradigm
 * `converter`, which `deriveDisplayLabels` skipped unless the type was listed.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { beforeAll, describe, expect, it } from "vitest";

import { compileSchematic, initEngine, resetEngineForTests } from "../engine/engine";
import { assignRefdes, deriveDisplayLabels } from "../library/refdes";
import type { Model } from "../model/types";
import type { RunProvenance } from "../shell/run-host";
import { labelOf, signalLabelsFor } from "./signal-labels";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const WASM = join(REPO_ROOT, "packages", "gsim-wasm", "pkg", "gsim_wasm_bg.wasm");
const EXAMPLE = join(REPO_ROOT, "examples", "sensed_series_rl.gsim_sch");

describe("a sensor's signal is named after its part (#593)", () => {
  let model: Model;
  let labels: Record<string, string>;

  beforeAll(async () => {
    resetEngineForTests();
    const engine = await initEngine(new Uint8Array(readFileSync(WASM)));
    model = JSON.parse(readFileSync(EXAMPLE, "utf8")).model;
    // As a part placed from the library would be: its id is not a word anyone reads.
    const rename = { am: "sensor-current-3f2a9c0e", vm: "sensor-voltage-81b4d7aa" } as const;
    for (const block of model.blocks) {
      const to = rename[block.id as keyof typeof rename];
      if (to) block.id = to;
    }
    for (const wire of model.wires as unknown as Array<Record<"from" | "to", { block: string }>>) {
      for (const end of [wire.from, wire.to]) {
        const to = rename[end.block as keyof typeof rename];
        if (to) end.block = to;
      }
    }
    // The sheet's measurements name the signals by the engine's names, which follow the ids.
    (model.simulation as { measurements?: unknown[] }).measurements = [];
    const compiled = compileSchematic(engine, model);
    labels = signalLabelsFor(model, compiled.provenance as RunProvenance);
  }, 30_000);

  it("draws a designator beside each sensor", () => {
    const drawn = deriveDisplayLabels(model.blocks);
    expect(drawn.get("sensor-current-3f2a9c0e")).toBe("Am1");
    expect(drawn.get("sensor-voltage-81b4d7aa")).toBe("Vm1");
    // The signal-controlled sources were designated already, as V and I.
    expect(drawn.get("vs")).toBe("V1");
    expect(drawn.get("is")).toBe("I1");
  });

  it("names a sensor's output by the designator and the pin", () => {
    expect(labelOf(labels, "sensor-current-3f2a9c0e_i")).toBe("Am1.i");
    expect(labelOf(labels, "sensor-voltage-81b4d7aa_v")).toBe("Vm1.v");
  });

  it("names the current sensor's own branch current after it too", () => {
    // Its 0 V source is the one element it compiles to; the signal output is not a second one.
    expect(labelOf(labels, "I(Vsensor-current-3f2a9c0e)")).toBe("I(Am1)");
  });

  it("leaves a signal block's own output, which has no designator, as the engine names it", () => {
    expect(labelOf(labels, "k")).toBe("k");
    expect(labelOf(labels, "sine")).toBe("sine");
  });

  it("gives a newly placed sensor the next meter designator", () => {
    expect(assignRefdes("sensor.current", [])).toBe("Am1");
    expect(assignRefdes("sensor.voltage", model.blocks)).toBe("Vm2");
  });
});
