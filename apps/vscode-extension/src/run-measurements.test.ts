/**
 * #492: the `.log` a run's measurements land in, read against the deck that asked for them.
 */
import { describe, expect, it } from "vitest";
import { logResults, measureCards, readMeasurements } from "./run-measurements";

const DECK = `* a deck
vin a 0 10
m_rms kind=measure type=rms out=V(a) from=0 to=0.2
m_imax kind=measure type=max out=I(vin)
m_t kind=measure type=when out=V(a) val=5 at=0.01
m_four kind=measure type=four out=V(a) fundamental=50 harmonics=3
m_sig kind=measure type=avg out=ctrl from=0.1
`;

const LOG = `m_rms = 7.071398118463619
m_imax = 10
m_t = 0.0031
m_four_dc = 0.01
m_four_h1_mag = 9.99
m_four_h1_phase_deg = -0.5
m_four_thd_percent = 0.12
m_sig = NaN
not a result
`;

describe("a run's measurement results (#492)", () => {
  it("reads the deck's measure cards and nothing else", () => {
    expect([...measureCards(DECK).keys()]).toEqual(["m_rms", "m_imax", "m_t", "m_four", "m_sig"]);
  });

  it("reads NAME = value lines, keeping nan as null", () => {
    const results = logResults(LOG);
    expect(results).toHaveLength(8);
    expect(results.at(-1)).toEqual({ name: "m_sig", value: null });
  });

  it("gives each result its unit and window from its card", () => {
    const rows = Object.fromEntries(readMeasurements(DECK, LOG).map((row) => [row.name, row]));
    expect(rows.m_rms).toEqual({
      name: "m_rms",
      value: 7.071398118463619,
      unit: "V",
      window: "0 s to 0.2 s",
      type: "rms",
      signal: "V(a)",
    });
    expect(rows.m_imax).toMatchObject({ unit: "A", window: "whole run" });
    expect(rows.m_t).toMatchObject({ unit: "s", window: "at 0.01 s" });
    expect(rows.m_four_dc).toMatchObject({ unit: "V", type: "four" });
    expect(rows.m_four_h1_phase_deg).toMatchObject({ unit: "deg" });
    expect(rows.m_four_thd_percent).toMatchObject({ unit: "%" });
    expect(rows.m_sig).toMatchObject({ value: null, unit: "", window: "from 0.1 s" });
  });

  it("keeps a result no card names, with no unit to claim", () => {
    expect(readMeasurements("", "x = 1\n")).toEqual([
      { name: "x", value: 1, unit: "", window: "" },
    ]);
  });

  it("takes a signal's unit from the run's container, and its drawn label (#594)", () => {
    const deck = `${DECK}m_am kind=measure type=rms out=am_i from=0.1 to=0.2\n`;
    const log = "m_am = 0.67\nm_sig = 1\nm_rms = 7\n";
    const rows = Object.fromEntries(
      readMeasurements(deck, log, {
        units: new Map([
          ["am_i", "A"],
          ["v(a)", "V"],
        ]),
        labels: { am_i: "Am1.i", "v(a)": "V(R1.p)" },
      }).map((row) => [row.name, row]),
    );
    // A sensor's output is a block's output, which no prefix names; the container does.
    expect(rows.m_am).toMatchObject({ unit: "A", signal: "am_i", signalLabel: "Am1.i" });
    expect(rows.m_rms).toMatchObject({ unit: "V", signal: "V(a)", signalLabel: "V(R1.p)" });
    // A signal the container gives no unit, and the drawing no other name, claims neither.
    expect(rows.m_sig).toEqual({
      name: "m_sig",
      value: 1,
      unit: "",
      window: "from 0.1 s",
      type: "avg",
      signal: "ctrl",
    });
  });

  it("says which comparison an err1, err2 or error result is, and against what (#109)", () => {
    const deck = [
      "c_l2 kind=measure type=error out=V(a) ref=cap",
      "c_inf kind=measure type=error out=V(a) ref=cap norm=infnorm",
      "c_rel kind=measure type=err2 out=V(a) ref=cap",
      "c_mean kind=measure type=err1 out=V(a) ref=cap",
      "",
    ].join("\n");
    const log = "c_l2 = 0.0047\nc_inf = 0.02\nc_rel = 0.01\nc_mean = 0.008\n";
    const rows = Object.fromEntries(
      readMeasurements(deck, log, {
        units: new Map([["v(a)", "V"]]),
        labels: { "v(a)": "V(C1.p)", cap: "Cap1.y" },
      }).map((row) => [row.name, row]),
    );
    expect(rows.c_l2).toMatchObject({
      unit: "V",
      // A comparison takes no window: the engine compares the whole run.
      window: "whole run",
      signal: "V(a)",
      signalLabel: "V(C1.p)",
      reference: "cap",
      referenceLabel: "Cap1.y",
      norm: "L2 norm of the difference",
    });
    expect(rows.c_inf).toMatchObject({ norm: "infinity norm of the difference", unit: "V" });
    // Relative errors are ratios: no unit, whatever the signal's.
    expect(rows.c_rel).toMatchObject({ norm: "RMS relative error", unit: "" });
    expect(rows.c_mean).toMatchObject({ norm: "mean relative error", unit: "" });
  });
});
