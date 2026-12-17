/**
 * What a `converter.phys2sig` block's `branch` can read (#497).
 *
 * A node voltage is read from a wire, but a branch current only from the `branch` parameter,
 * which holds a compiled element name. gsim-core keeps it that way on purpose: "the current
 * through this" and "the voltage here" are different gestures. So the user had to know the
 * netlist name, and that only V, L, E and H cards carry a solved current.
 *
 * Here the editor offers those elements by their drawn names. Everything comes from the
 * engine, never from a rule written again in this file:
 * - which netlist name each block became comes from the compile's provenance. It cannot be
 *   re-derived, because the compiler prefixes a device letter only when the id lacks one;
 * - which elements have a current at all comes from the compile's signal list (`I(name)`);
 * - which of those currents are solver unknowns, and so can be read by `phys2sig`, comes from
 *   the manifest's `element_currents`: its `letters`, minus the ones it marks `computed`.
 */
import capabilities from "../library/engine-capabilities.json";
import { deriveDisplayLabels } from "../library/refdes";
import type { Block, Model } from "../model/types";

interface ProvenanceEntry {
  element: string;
  blocks: string[];
  suffix?: string;
}

export interface BranchChoice {
  /** What `branch` stores: the element name as the compiled deck spells it. */
  element: string;
  /** What the picker shows: the part's designator, and which winding for a composite part. */
  label: string;
}

const MANIFEST = capabilities as unknown as {
  element_currents?: { letters?: string[]; computed?: string[] };
};

/** The device letters whose current is a solver unknown: V, L, E, H. */
export const SOLVED_CURRENT_LETTERS: ReadonlySet<string> = new Set(
  (MANIFEST.element_currents?.letters ?? []).filter(
    (letter) => !(MANIFEST.element_currents?.computed ?? []).includes(letter),
  ),
);

/** The card's own name, without the instance path a flattened deck puts before it. */
const ownName = (element: string) => element.slice(element.lastIndexOf(".") + 1);

/**
 * The elements whose current `branch` can read, in sheet order, each labelled by its drawn
 * name. `provenance` and `signals` are a compile of the sheet as it is now.
 */
export function branchChoices(
  model: Pick<Model, "blocks">,
  provenance: { elements?: ProvenanceEntry[] } | null,
  signals: readonly string[],
): BranchChoice[] {
  const currents = new Set(
    signals
      .filter((signal) => /^I\(.+\)$/i.test(signal))
      .map((signal) => signal.slice(2, -1).toLowerCase()),
  );
  const designators = deriveDisplayLabels(model.blocks as Block[]);
  const order = new Map(model.blocks.map((block, index) => [block.id, index]));
  const choices = (provenance?.elements ?? [])
    .filter((entry) => typeof entry?.element === "string" && entry.blocks?.length > 0)
    .filter((entry) => currents.has(entry.element.toLowerCase()))
    .filter((entry) => SOLVED_CURRENT_LETTERS.has(ownName(entry.element)[0]?.toUpperCase() ?? ""))
    .map((entry) => {
      const top = entry.blocks[0] as string;
      const path = [designators.get(top) ?? top, ...entry.blocks.slice(1)].join(" / ");
      return {
        element: entry.element,
        label: entry.suffix ? `${path} (${entry.suffix})` : path,
        rank: order.get(top) ?? Number.MAX_SAFE_INTEGER,
      };
    });
  // Several elements from one block (a gate drive's source) keep the engine's order among them.
  return choices
    .map((choice, index) => ({ ...choice, index }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map(({ element, label }) => ({ element, label }));
}

/**
 * `branch` after block `from` is renamed `to`, so a probe keeps reading the part it read.
 *
 * The element name is the block id, or the id behind the one device letter the compiler put in
 * front of it. Whichever it was, the new id gets the same treatment: the letter that was there
 * stays. Anything else, including a name inside a subcircuit, is left as it is.
 */
export function branchAfterRename(branch: string, from: string, to: string): string {
  const lower = branch.toLowerCase();
  const id = from.toLowerCase();
  if (lower === id) return to;
  if (lower.length === id.length + 1 && lower.slice(1) === id) return `${branch[0]}${to}`;
  return branch;
}
