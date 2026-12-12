/**
 * #539: the refused-run renderer, and the guard on the host's copy of it.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import type { Diagnostic } from "./diagnostic";
import { describeRefusal, errorLogLine, refusalText } from "./refusal";

const HERE = dirname(fileURLToPath(import.meta.url));

describe("the host's copy of the refusal renderer", () => {
  it("is the package's module, byte for byte below its header", () => {
    const local = readFileSync(join(HERE, "refusal.ts"), "utf8");
    const shared = readFileSync(
      join(HERE, "..", "..", "..", "packages", "webview-protocol", "src", "refusal.ts"),
      "utf8",
    );
    expect(local.slice(local.indexOf("/**"))).toBe(shared);
  });
});

/** The record the engine writes for #538's scenario, as gsim-core emits it. */
const UNKNOWN_SIGNAL: Diagnostic = {
  record: "diagnostic",
  stage: "compile",
  code: "unknown-measured-signal",
  severity: "error",
  fields: {
    closest: ["V(Vout)", "V(n_dfw_k)", "V(n_sw_d)"],
    field: "out",
    measurement: "vout_avg",
    signal: "V(n_cout_p)",
  },
  message:
    "measurement 'vout_avg' reads 'V(n_cout_p)' in its 'out', which this netlist does not produce, so the engine would find nothing to measure",
};

describe("a refused run, said at a glance (#539)", () => {
  it("emphasises the measurement, the signal, the field and the suggested answer", () => {
    const refusal = describeRefusal(UNKNOWN_SIGNAL, UNKNOWN_SIGNAL.message);
    expect(refusal.summary).toEqual([
      "Measurement ",
      { em: "vout_avg" },
      " reads ",
      { em: "V(n_cout_p)" },
      " in its ",
      { em: "out" },
      ", which this sheet does not produce.",
      " Did you mean ",
      { em: "V(Vout)" },
      "?",
    ]);
    expect(refusalText(refusal.summary)).toBe(
      "Measurement 'vout_avg' reads 'V(n_cout_p)' in its 'out', which this sheet does not produce. Did you mean 'V(Vout)'?",
    );
  });

  it("offers the fix and the place, and keeps a help slot", () => {
    const refusal = describeRefusal(UNKNOWN_SIGNAL, "");
    expect(refusal.fix).toEqual({
      label: "Use V(Vout)",
      action: {
        kind: "set-measurement-field",
        measurement: "vout_avg",
        field: "out",
        value: "V(Vout)",
      },
    });
    expect(refusal.open?.label).toBe("Open Measurements");
    expect(refusal.helpUrl).toBe("");
  });

  it("says an unknown code in its message's first sentence, with no buttons", () => {
    const refusal = describeRefusal(
      { ...UNKNOWN_SIGNAL, code: "from-a-newer-engine", message: "Something new. More text." },
      "",
    );
    expect(refusal).toEqual({
      code: "from-a-newer-engine",
      summary: ["Something new."],
      helpUrl: "",
    });
    expect(describeRefusal(null, "The solver exited with status 1. See the log.").summary).toEqual([
      "The solver exited with status 1.",
    ]);
  });

  it("writes one JSON line for the local log", () => {
    const line = errorLogLine({
      at: new Date("2026-12-12T18:00:00.000Z"),
      code: "unknown-measured-signal",
      sheet: "/w/buck.gsim_sch",
      message: "m",
      fields: { measurement: "vout_avg" },
    });
    expect(line.endsWith("\n")).toBe(true);
    expect(JSON.parse(line)).toEqual({
      at: "2026-12-12T18:00:00.000Z",
      code: "unknown-measured-signal",
      sheet: "/w/buck.gsim_sch",
      fields: { measurement: "vout_avg" },
      message: "m",
    });
  });
});
