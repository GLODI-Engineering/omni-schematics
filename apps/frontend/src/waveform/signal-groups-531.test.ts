/**
 * #531: the signal list is grouped by what a signal is, sorted by what it shows, and searched by
 * either of its names.
 */
import { describe, expect, it } from "vitest";

import { groupSignals, matchesQuery, signalKind } from "./signal-groups";

const BUCK = ["V(n_cout_p)", "V(n_sw_d)", "I(l1)", "I(vin)", "gate", "gate_drive.u", "P(rload)"];
const LABELS = {
  "v(n_cout_p)": "V(C1.p)",
  "v(n_sw_d)": "V(S1.d)",
  "i(l1)": "I(L1)",
  "i(vin)": "I(Vin)",
  "p(rload)": "P(Rload)",
};

describe("signalKind", () => {
  it("reads the kind off the engine name, in any case", () => {
    expect(signalKind("V(out)")).toBe("voltage");
    expect(signalKind("v(out)")).toBe("voltage");
    expect(signalKind("I(L1)")).toBe("current");
    expect(signalKind("P(R1)")).toBe("power");
    expect(signalKind("gate")).toBe("signal");
    expect(signalKind("vout")).toBe("signal");
    expect(signalKind("pid.u")).toBe("signal");
  });
});

describe("groupSignals", () => {
  it("puts each signal in its group, in the fixed order, sorted by its label", () => {
    const groups = groupSignals(BUCK, LABELS);
    expect(groups.map((group) => [group.title, group.signals])).toEqual([
      ["Voltages", ["V(n_cout_p)", "V(n_sw_d)"]],
      ["Currents", ["I(l1)", "I(vin)"]],
      ["Power", ["P(rload)"]],
      ["Signals", ["gate", "gate_drive.u"]],
    ]);
  });

  it("sorts by the drawing's name, not the engine's", () => {
    // The engine order would be n_a before n_z; the labels put Z1 after A2 the other way round.
    const groups = groupSignals(["V(n_a)", "V(n_z)"], { "v(n_a)": "V(Z1.p)", "v(n_z)": "V(A2.p)" });
    expect(groups[0]?.signals).toEqual(["V(n_z)", "V(n_a)"]);
  });

  it("sorts numbers in names as numbers", () => {
    const groups = groupSignals(["V(r10)", "V(r2)", "V(r1)"], {});
    expect(groups[0]?.signals).toEqual(["V(r1)", "V(r2)", "V(r10)"]);
  });

  it("leaves out an empty group", () => {
    expect(groupSignals(["gate"], {}).map((group) => group.title)).toEqual(["Signals"]);
    expect(groupSignals([], {})).toEqual([]);
  });

  it("searches either name, case-insensitively", () => {
    // The label: someone looking at the drawing.
    expect(groupSignals(BUCK, LABELS, "c1").flatMap((g) => g.signals)).toEqual(["V(n_cout_p)"]);
    // The engine name: someone reading the netlist.
    expect(groupSignals(BUCK, LABELS, "N_SW").flatMap((g) => g.signals)).toEqual(["V(n_sw_d)"]);
    expect(groupSignals(BUCK, LABELS, "gate").flatMap((g) => g.signals)).toEqual([
      "gate",
      "gate_drive.u",
    ]);
    expect(groupSignals(BUCK, LABELS, "nothing-like-this")).toEqual([]);
  });

  it("treats a blank query as no query", () => {
    expect(matchesQuery("V(out)", "V(out)", "   ")).toBe(true);
  });
});
