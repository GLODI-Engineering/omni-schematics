/**
 * Reference-designator naming: the label a freshly inserted block stores, and
 * the designator drawn beside a part that stores none (`deriveDisplayLabels`).
 * Both live here so the first can count the second (#570).
 *
 * Split out of `insert.ts` because the renderer needs the *inverse* question —
 * "is this label one we generated, or one the author actually chose?" — and
 * `insert.ts` reaches into the Zustand stores, which a pure symbol renderer
 * must not depend on.
 */

import type { Block } from "../model/types";

/** SPICE-style reference-designator prefix for a block type. */
export function refdesPrefix(type: string): string {
  const t = type.toLowerCase();
  if (t.includes("resistor")) return "R";
  if (t.includes("capacitor")) return "C";
  if (t.includes("inductor")) return "L";
  if (t.includes("diode")) return "D";
  if (t.includes("bjt")) return "Q";
  if (t.includes("mosfet") || t.includes("vdmos")) return "M";
  if (t.includes("jfet")) return "J";
  if (t.includes("mesfet")) return "Z";
  if (t.includes("vcvs")) return "E";
  if (t.includes("vccs")) return "G";
  if (t.includes("cccs")) return "F";
  if (t.includes("ccvs")) return "H";
  if (t.includes("source.voltage")) return "V";
  if (t.includes("source.current")) return "I";
  if (t.includes("switch")) return "S";
  if (t.includes("tline")) return "T";
  if (t.includes("subsystem") || t.includes("hierarchy")) return "X";
  // Signal-flow / control blocks: a readable name from the last path segment.
  const segment = t.split(".").pop() ?? "blk";
  return segment.charAt(0).toUpperCase() + segment.slice(1);
}

function refdesPattern(type: string): RegExp {
  const prefix = refdesPrefix(type);
  return new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\d+)$`);
}

/**
 * Next unused reference designator (R1, C3, Q26 …) for a type.
 *
 * Counts the designators the sheet *draws*, not only the stored ones (#570). An
 * example or a script-written sheet stores no `label` on its parts, and
 * `deriveDisplayLabels` numbers them where they are drawn: V1, V2. Counting
 * only stored labels gave a new source V1, and the sheet's own sources then
 * moved to V2 and V3. Taking one past the highest drawn number leaves every
 * derived designator where it was: the derived numbering hands each unlabelled
 * part the lowest free number in document order, and the new label is above
 * all of them, so it is never in their way.
 *
 * Nothing is written to the other parts, so opening a sheet neither dirties it
 * nor changes its file.
 */
export function assignRefdes(type: string, blocks: Block[]): string {
  const pattern = refdesPattern(type);
  let max = 0;
  const count = (label: string | undefined) => {
    const match = label?.trim().match(pattern);
    if (match?.[1]) {
      max = Math.max(max, Number.parseInt(match[1], 10));
    }
  };
  for (const block of blocks) {
    count(block.label);
  }
  for (const drawn of deriveDisplayLabels(blocks).values()) {
    count(drawn);
  }
  return `${refdesPrefix(type)}${max + 1}`;
}

/**
 * True when `label` is exactly what `assignRefdes` would have produced for this
 * type — `Sum1`, `Pid3`, `R12`. Such a label carries no meaning beyond "the
 * second one of these", so the renderer keeps it out of the block's body and
 * leaves the type's own symbol text in place.
 */
export function isAutoRefdes(label: string, type: string): boolean {
  return refdesPattern(type).test(label);
}

/**
 * Types that are physical parts but carry no designator on a real schematic.
 * A ground is drawn, never named; a probe and a junction are annotations.
 */
const UNDESIGNATED = /ground|junction|probe|annotation|\bnode\b/;

/**
 * Converter-paradigm types that are nonetheless circuit elements with a SPICE
 * letter of their own, so they are designated like any physical part.
 *
 * A signal-controlled source is paradigm `converter` because it has a signal
 * input as well as two electrical terminals, but what it compiles to is an
 * element `V` (or `I`) in the netlist, and the reader wants "V1" beside it as on
 * any other source. `converter.phys2sig` is not here: it is a block, not an
 * element, and its symbol already says what it is.
 */
const DESIGNATED_CONVERTERS = /^source\.(voltage|current)\.signal$/;

/**
 * Reference designators for every physical part that has no authored label.
 *
 * A document written by hand or emitted by a script usually has no `label` on
 * its blocks — the buck converter in `tests/fixtures/gsim_sch/` has none — and the
 * renderer then drew each part with its value and nothing else. A schematic
 * where you cannot say "the current through L1" is not finished, and every
 * CAD tool assigns the designator at placement time rather than asking.
 *
 * Numbering is derived, not stored: it runs over `blocks` in document order,
 * so it is stable for a given document and identical in every view of it,
 * and it steps over any designator an author already used by hand so a
 * derived `R2` can never collide with an authored `R2` later in the sheet.
 *
 * Signal-flow blocks are left alone. Their symbol already prints the type's
 * own caption (`PID`, `Σ`, `1/s`), which says more than `Pid1` would.
 */
export function deriveDisplayLabels(blocks: Block[]): Map<string, string> {
  const labels = new Map<string, string>();
  const taken = new Set<string>();
  for (const block of blocks) {
    const authored = block.label?.trim();
    if (authored) {
      taken.add(authored);
    }
  }

  const nextIndex = new Map<string, number>();
  for (const block of blocks) {
    const authored = block.label?.trim();
    if (authored) {
      labels.set(block.id, authored);
      continue;
    }
    const designated =
      block.paradigm === "physical-network" || DESIGNATED_CONVERTERS.test(block.type);
    if (!designated || UNDESIGNATED.test(block.type.toLowerCase())) {
      continue;
    }
    const prefix = refdesPrefix(block.type);
    let index = (nextIndex.get(prefix) ?? 0) + 1;
    while (taken.has(`${prefix}${index}`)) {
      index += 1;
    }
    nextIndex.set(prefix, index);
    taken.add(`${prefix}${index}`);
    labels.set(block.id, `${prefix}${index}`);
  }
  return labels;
}
