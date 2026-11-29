/**
 * Which blocks the last run found fault with (#256).
 *
 * The Problems panel answers "where is the error" and "take me to it". It cannot answer **which
 * block on the canvas**, and that is the question a user asks first: a sheet with four
 * `cscript` blocks and one stale library gives an entry naming a `.c` file, and the user is left
 * to work out which drawn block points at it.
 *
 * Deliberately only *which* and *how loudly*. The message itself stays in the Problems panel —
 * a panel of messages inside the canvas is exactly what Invariant 0 exists to prevent, so
 * clicking a mark reveals the real panel rather than showing a second copy of it.
 *
 * Its own store rather than a field on the model, because a fault is not part of the document:
 * it must not make the sheet dirty, must not be saved, and must not survive a reload.
 */
import { create } from "zustand";

export type FaultSeverity = "error" | "warning";

export interface FaultState {
  /** Block id to severity. Empty when the last run was clean, which is the usual state. */
  faults: Record<string, FaultSeverity>;
  /**
   * Replace the set wholesale, as the host's message carries it.
   *
   * Wholesale and not a merge: the host sends the complete list for each run, and an empty one
   * is how a clean run clears the previous run's marks. Merging would make a fixed block stay
   * red, which is the failure this lifecycle exists to prevent.
   */
  setFaults(faults: readonly { id: string; severity: FaultSeverity }[]): void;
  /** Forget them, for the moment a run starts: the marks describe a run that is now over. */
  clearFaults(): void;
}

export const useFaultStore = create<FaultState>((set) => ({
  faults: {},
  setFaults: (faults) => {
    const next: Record<string, FaultSeverity> = {};
    for (const fault of faults) {
      next[fault.id] = fault.severity;
    }
    set({ faults: next });
  },
  clearFaults: () => set({ faults: {} }),
}));

/** The severity for one block, or `undefined` — the shape a node wants. */
export function faultFor(
  faults: Record<string, FaultSeverity>,
  blockId: string,
): FaultSeverity | undefined {
  return faults[blockId];
}
