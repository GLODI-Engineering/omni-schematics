/** The canvas's fault marks (#256). */
import { beforeEach, describe, expect, it } from "vitest";

import { faultFor, useFaultStore } from "./faults";

describe("the fault store", () => {
  beforeEach(() => {
    useFaultStore.getState().clearFaults();
  });

  it("starts empty, which is the usual state of a sheet", () => {
    expect(useFaultStore.getState().faults).toEqual({});
    expect(faultFor(useFaultStore.getState().faults, "CTRL")).toBeUndefined();
  });

  it("keeps each block's severity", () => {
    useFaultStore.getState().setFaults([
      { id: "CTRL", severity: "error" },
      { id: "GAIN", severity: "warning" },
    ]);
    const { faults } = useFaultStore.getState();
    expect(faultFor(faults, "CTRL")).toBe("error");
    expect(faultFor(faults, "GAIN")).toBe("warning");
  });

  it("replaces rather than merges, so a fixed block stops being marked", () => {
    // The failure this lifecycle exists to prevent: a squiggle that survives the fix teaches
    // the user the fix did not work.
    useFaultStore.getState().setFaults([{ id: "CTRL", severity: "error" }]);
    useFaultStore.getState().setFaults([{ id: "GAIN", severity: "error" }]);
    expect(useFaultStore.getState().faults).toEqual({ GAIN: "error" });
  });

  it("treats an empty list as the answer it is: nothing is wrong any more", () => {
    useFaultStore.getState().setFaults([{ id: "CTRL", severity: "error" }]);
    useFaultStore.getState().setFaults([]);
    expect(useFaultStore.getState().faults).toEqual({});
  });
});
