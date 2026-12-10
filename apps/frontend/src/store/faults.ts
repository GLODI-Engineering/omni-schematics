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
 *
 * ## Every level marks the block holding the fault (#401)
 *
 * A fault can sit below the sheet the user is looking at: inside a grouped subsystem, or inside a
 * subcircuit instance. The owner's rule is that each level marks the block that contains the
 * fault, or the faulty block itself. On the top sheet that is the group or the instance; with it
 * opened, the block inside.
 *
 * An entry's `path` is the compile's identity path, outermost first, through subcircuit
 * instances only (`["X1", "TBL"]`): the compiler flattens grouped subsystems before it names
 * anything, so they are not in it. {@link drawnPath} puts them back from the document, and
 * {@link faultsAtLevel} marks, at the level the user has open, the one block that path passes
 * through. Matching on the whole path is what keeps a `TBL` on the top sheet, or inside `X2`,
 * unmarked.
 */
import { create } from "zustand";

import type { Block, Model } from "../model/types";
import { defBodyAsModel, defFor } from "./model";

export type FaultSeverity = "error" | "warning";

/** One fault as the host sends it. */
export interface FaultEntry {
  id: string;
  severity: FaultSeverity;
  /** The identity path, outermost first, for a fault inside a subcircuit instance. */
  path?: readonly string[];
}

export interface FaultState {
  /**
   * Block id to severity, by `id` alone. Kept for readers that only ask "is this id faulted";
   * the canvas asks {@link faultsAtLevel}, which knows about levels.
   */
  faults: Record<string, FaultSeverity>;
  /** Every entry of the last run, as sent. Empty when the last run was clean. */
  entries: readonly FaultEntry[];
  /**
   * Replace the set wholesale, as the host's message carries it.
   *
   * Wholesale and not a merge: the host sends the complete list for each run, and an empty one
   * is how a clean run clears the previous run's marks. Merging would make a fixed block stay
   * red, which is the failure this lifecycle exists to prevent.
   */
  setFaults(faults: readonly FaultEntry[]): void;
  /** Forget them, for the moment a run starts: the marks describe a run that is now over. */
  clearFaults(): void;
}

const NONE: readonly FaultEntry[] = [];

export const useFaultStore = create<FaultState>((set) => ({
  faults: {},
  entries: NONE,
  setFaults: (faults) => {
    const next: Record<string, FaultSeverity> = {};
    for (const fault of faults) {
      if (next[fault.id] !== "error") next[fault.id] = fault.severity;
    }
    set({ faults: next, entries: faults.length === 0 ? NONE : [...faults] });
  },
  clearFaults: () => set({ faults: {}, entries: NONE }),
}));

/** The severity for one block, or `undefined` — the shape a node wants. */
export function faultFor(
  faults: Record<string, FaultSeverity>,
  blockId: string,
): FaultSeverity | undefined {
  return faults[blockId];
}

/**
 * Where `id` is drawn inside `model`: the grouped subsystems leading to it, then itself.
 *
 * Only groups are descended, because a group's body is part of the level it is drawn on; a
 * subcircuit instance's body is the definition's, and is a level of its own.
 */
function groupChain(model: Model, id: string): { chain: string[]; block: Block } | null {
  for (const block of model.blocks) {
    if (block.id === id) return { chain: [id], block };
  }
  for (const block of model.blocks) {
    if (!block.subsystem) continue;
    const inner = groupChain(block.subsystem, id);
    if (inner) return { chain: [block.id, ...inner.chain], block: inner.block };
  }
  return null;
}

/**
 * The identity path as the user navigates it: every grouped subsystem and subcircuit instance
 * from the top sheet down to the faulty block, in the ids `hierarchyPath` uses.
 *
 * `null` when the document does not hold the path -- the sheet was edited since the run, or the
 * id is not one this document draws. A fault that cannot be placed is not placed.
 */
export function drawnPath(root: Model, path: readonly string[]): string[] | null {
  const out: string[] = [];
  let level: Model = root;
  for (let i = 0; i < path.length; i++) {
    const found = groupChain(level, path[i] as string);
    if (!found) return null;
    out.push(...found.chain);
    if (i < path.length - 1) {
      const def = defFor(root, found.block);
      if (def === null) return null;
      level = defBodyAsModel(def, root.grid);
    }
  }
  return out;
}

let cached: {
  entries: readonly FaultEntry[];
  root: Model;
  level: string;
  marks: Record<string, FaultSeverity>;
} | null = null;

/**
 * The marks on the level the user has open: block id to the worst severity of the faults it
 * contains or is.
 *
 * Memoised on the three inputs, by identity, so every node on the canvas asking for its own
 * mark shares one computation.
 */
export function faultsAtLevel(
  entries: readonly FaultEntry[],
  root: Model,
  levelPath: readonly string[],
): Record<string, FaultSeverity> {
  if (entries.length === 0) return {};
  const level = levelPath.join("\u0000");
  if (cached && cached.entries === entries && cached.root === root && cached.level === level) {
    return cached.marks;
  }
  const marks: Record<string, FaultSeverity> = {};
  const mark = (id: string, severity: FaultSeverity) => {
    if (marks[id] !== "error") marks[id] = severity;
  };
  for (const entry of entries) {
    const drawn = drawnPath(root, entry.path ?? [entry.id]);
    if (drawn === null) {
      // A fault the document cannot place. One with a path stays unplaced: its last id belongs
      // to a definition body and may name another block anywhere else. One without a path is a
      // bare id from a producer that placed it itself, and is marked wherever that id is drawn,
      // as it always was.
      if (entry.path === undefined || entry.path.length <= 1) mark(entry.id, entry.severity);
      continue;
    }
    const inside = levelPath.every((id, i) => drawn[i] === id);
    const here = drawn[levelPath.length];
    if (inside && here !== undefined) mark(here, entry.severity);
  }
  cached = { entries, root, level, marks };
  return marks;
}
