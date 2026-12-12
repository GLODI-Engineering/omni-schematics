import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { initEngine, resetEngineForTests } from "./engine";
import { clearUnknownTypeHints, unknownTypeHint } from "./unknown-type-hint";

const WASM = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "..",
  "packages",
  "gsim-wasm",
  "pkg",
  "gsim_wasm_bg.wasm",
);

describe("unknownTypeHint (#126)", () => {
  beforeAll(async () => {
    resetEngineForTests();
    clearUnknownTypeHints();
    await initEngine(new Uint8Array(readFileSync(WASM)));
  }, 30_000);
  afterAll(() => {
    resetEngineForTests();
    clearUnknownTypeHints();
  });

  it("is the engine's own suggestion of close compilable types", () => {
    const hint = unknownTypeHint("source.voltage.quantum");
    expect(hint).toContain("closest compilable types");
    // Which types are nearest is the engine's answer and moves as it grows (gsim-core#245
    // added `source.voltage.signal`, nearer than `.sin`); that they are its own is the point.
    expect(hint).toMatch(/closest compilable types(?: are)?: 'source\.voltage\./);
  });

  it("says so when nothing is close, as for the old spellings in comprehensive.gsim_sch", () => {
    expect(unknownTypeHint("signal.constant")).toContain("no compilable type is close");
  });

  it("is null for a type the engine knows", () => {
    expect(unknownTypeHint("source.const")).toBeNull();
  });
});
