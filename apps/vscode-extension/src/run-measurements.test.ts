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
});
