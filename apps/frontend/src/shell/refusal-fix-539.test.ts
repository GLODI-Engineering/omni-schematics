/**
 * #539: the exact answer for a stale generated name leads the record, where the engine's
 * spelling-based `closest` ranks another node first.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readDiagnostic } from "@gensim/webview-protocol";
import { expect, it } from "vitest";
import { compileSchematic, initEngine, resetEngineForTests } from "../engine/engine";
import type { ModelDocument } from "../model/types";
import { preferExactFix } from "./refusal-fix";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");

it("puts the renamed node first in closest (#539)", async () => {
  resetEngineForTests();
  const engine = await initEngine(
    new Uint8Array(readFileSync(join(ROOT, "packages/gsim-wasm/pkg/gsim_wasm_bg.wasm"))),
  );
  const document = JSON.parse(
    readFileSync(join(ROOT, "examples/buck_converter.gsim_sch"), "utf8"),
  ) as ModelDocument;
  // The case is a node that had the generated name and was then named: the example names its
  // nodes (#531), so they are taken off first, and the output node is `n_cout_p` again.
  for (const wire of document.model.wires) {
    wire.net = null;
    wire.label = null;
  }
  const output = document.model.wires.find(
    (wire) => wire.from.block === "l1" && wire.from.port === "n",
  );
  for (const wire of document.model.wires) if (wire.id === output?.id) wire.net = "vout";
  document.model.simulation.measurements = [{ name: "vout_avg", type: "avg", out: "V(n_cout_p)" }];
  let thrown: unknown;
  try {
    compileSchematic(engine, document.model);
  } catch (error) {
    thrown = error;
  }
  const record = readDiagnostic(thrown);
  expect(record?.code).toBe("unknown-measured-signal");
  // The engine's own ranking, by spelling: not the answer.
  expect((record?.fields?.closest as string[])[0]).not.toBe("V(vout)");
  const preferred = preferExactFix(record, engine, document.model);
  expect((preferred?.fields?.closest as string[])[0]).toBe("V(vout)");
  expect(new Set(preferred?.fields?.closest as string[]).size).toBe(
    (preferred?.fields?.closest as string[]).length,
  );
});
