import { describe, expect, it } from "vitest";
import { analysisOfNetlist } from "./analysis-card";

function window(netlist: string): { tEnd: number; tStep: number; notes: string[] } {
  const read = analysisOfNetlist(netlist);
  if (!(read.ok && read.type === "TRAN")) {
    throw new Error(`expected a transient window, got ${JSON.stringify(read)}`);
  }
  return { tEnd: read.tEnd, tStep: read.tStep, notes: read.notes };
}

function refusal(netlist: string): string {
  const read = analysisOfNetlist(netlist);
  if (read.ok) throw new Error(`expected a refusal, got ${JSON.stringify(read)}`);
  return read.reason;
}

describe("analysisOfNetlist (#394)", () => {
  it("reads tstep and tstop from a .tran card, in SPICE's field order", () => {
    expect(window("V1 in 0 5\nR1 in 0 1k\n.tran 0.2u 2m\n.end\n")).toEqual({
      tEnd: 2e-3,
      tStep: 2e-7,
      notes: [],
    });
  });

  it("reads M as milli and MEG as mega, as the solver does", () => {
    expect(window(".TRAN 1U 5M\n").tEnd).toBe(5e-3);
    expect(window(".tran 1 1meg\n").tEnd).toBe(1e6);
  });

  it("ignores uic and a trailing unit", () => {
    expect(window(".tran 10ns 1ms uic\n")).toMatchObject({ tEnd: 1e-3, tStep: 1e-8 });
  });

  it("steps at tmax when it is smaller than tstep", () => {
    expect(window(".tran 1u 2m 0 10n\n").tStep).toBe(1e-8);
    expect(window(".tran 1u 2m 0 10u\n").tStep).toBe(1e-6);
  });

  it("runs from 0 when tstart is set, and says so", () => {
    const read = window(".tran 1u 2m 1m\n");
    expect(read.tEnd).toBe(2e-3);
    expect(read.notes.join(" ")).toMatch(/tstart \(1m\) is not applied/);
  });

  it("joins a + continuation line and drops inline comments", () => {
    expect(window(".tran 1u ; print step\n+ 3m $ stop\n")).toMatchObject({
      tEnd: 3e-3,
      tStep: 1e-6,
    });
  });

  it("ignores comment lines and a .control block", () => {
    const deck = "* .tran 1 1\n.control\ntran 1n 1u\n.endc\n.tran 1u 1m\n";
    expect(window(deck).tEnd).toBe(1e-3);
  });

  it("names the other analysis types without a window", () => {
    expect(analysisOfNetlist("V1 in 0 5\nR1 in 0 1k\n.OP\n.END\n")).toEqual({
      ok: true,
      type: "OP",
    });
    expect(analysisOfNetlist("  .ac dec 10 1 1meg\n")).toEqual({ ok: true, type: "AC" });
    expect(analysisOfNetlist(".DC vds 0 3.5 0.05\n")).toEqual({ ok: true, type: "DC" });
    expect(analysisOfNetlist(".noise v(3) vin dec 10 1k 100Meg 1\n")).toEqual({
      ok: true,
      type: "NOISE",
    });
  });

  it("refuses a deck with no analysis card rather than inventing a window", () => {
    expect(refusal("V1 in 0 5\nR1 in 0 1k\n.END\n")).toMatch(/no analysis card/);
  });

  it("refuses a deck with several analysis cards, naming each", () => {
    const reason = refusal(".op\n.tran 1u 1m\n");
    expect(reason).toMatch(/2 analysis cards/);
    expect(reason).toMatch(/line 1: \.op; line 2: \.tran 1u 1m/);
  });

  it("refuses a .tran whose fields are not numbers it can read", () => {
    expect(refusal(".param T=2m\n.tran 1u {T}\n")).toMatch(/tstop = \{T\}/);
    expect(refusal(".tran 1u\n")).toMatch(/both tstep and tstop/);
    expect(refusal(".tran 0 1m\n")).toMatch(/above zero/);
    expect(refusal(".tran 1u 1m 2m\n")).toMatch(/starts at or after it stops/);
  });
});
