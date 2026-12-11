/**
 * From a name a run produced, back to the component the user drew (#70).
 *
 * A result and an event stream speak **netlist names**: a waveform is `V(n_Rload_p2)`, a branch
 * current is `I(Rload)`, a rule firing says `target: "DSW"`. The schematic speaks **block ids**:
 * `load`, `SW`, the thing the user dropped on the canvas. Nothing in a run could be pointed back
 * at a symbol because nobody crossed that gap — every signal arrived with `block` and `port`
 * left empty, and before that with the placeholder `"general_simulator"`, which is worse: a
 * placeholder looks like an answer.
 *
 * The gap cannot be crossed by arithmetic. `gsim-core` prefixes the device letter onto a block
 * id only when the id does not already start with it, so blocks `load` and `Rload` both compile
 * to the element name `Rload`; a front end that reimplements that function gets a *wrong*
 * answer rather than no answer. So the compiler emits the map — layer L0 of
 * `general-simulator`'s `book/dev-guide/src/output-contract.md` — and this module is the lookup
 * through it. Nothing here derives a name; it only reads what the compile said.
 *
 * ## The rules, from the contract's own §L2
 *
 *   - `V(<net>)` resolves through `nets` to **every drawn port on that node** — a ground
 *     symbol's and a subsheet connector's included. A node voltage is not one component's.
 *   - `I(<element>)` and `P(<element>)` resolve through `elements` to **one block path**. A
 *     branch current names no port, so none is reported.
 *   - a block's own output name resolves through `elements` the same way.
 *   - matching is **case-insensitive**: `general-mna` upper-cases element names internally, so
 *     `I(RLOAD)` must find the card `Rload`.
 *   - anything that resolves to nothing stays a bare name.
 *
 * ## Why a single `block` is not always filled
 *
 * `SignalDetail.block` is one block id and the canvas looks blocks up by it, so it is filled
 * only where it is unambiguous: exactly one origin, sitting on the top-level sheet. A node with
 * two ports on it has two origins and no single answer; a block inside a subcircuit instance has
 * the path `["X2", "in"]`, and `"in"` on its own is not a block the top sheet holds — the viewer
 * has to open the subsheet first, which is #357's work. Both cases keep their full `origins` and
 * leave `block` blank, which is the contract's rule and the lesson of the placeholder.
 *
 * It lives in the protocol package because both sides need it (#360): the viewer resolves a
 * fresh run's signals, and the host resolves the same signals before writing them into the
 * `.gsim_sim_result` it leaves on disk, so a result opened later resolves the same way.
 */

import type { RunProvenance } from "./index";

/** One drawn object a signal resolved to: a block path, and the port when it is a node. */
export interface SignalOrigin {
  blocks: string[];
  port?: string;
}

/** What a signal's record says about where it came from. Every key is optional. */
export interface SignalOriginFields {
  block?: string;
  port?: string;
  origins?: SignalOrigin[];
}

/**
 * The map, turned into two case-folded indexes.
 *
 * Built once per run rather than per signal: a sheet's provenance is hundreds of entries and a
 * container's signal list is hundreds of names, and a scan per name is the quadratic version of
 * a lookup the contract explicitly permits ("a displayer may index by it").
 */
export interface SignalOriginIndex {
  /** Lower-cased element name to its block path. */
  elements: Map<string, string[]>;
  /** Lower-cased net name to every drawn port on it. */
  nets: Map<string, SignalOrigin[]>;
}

/** An index over `provenance`, or `null` when there is no map to index. */
export function indexProvenance(
  provenance: RunProvenance | null | undefined,
): SignalOriginIndex | null {
  if (!provenance) return null;
  const elements = new Map<string, string[]>();
  for (const entry of provenance.elements ?? []) {
    // `blocks` is never empty in a map the engine wrote, but this reads one off a wire: an
    // entry that resolves to no block at all is nothing, not an entry with an empty path.
    if (!entry || typeof entry.element !== "string" || !entry.blocks?.length) continue;
    // First claim wins. The compiler refuses a name claimed twice
    // (`CompileError::DuplicateName`), so a second one here is a map from something that is not
    // this compiler, and overwriting would make the answer depend on list order.
    if (!elements.has(entry.element.toLowerCase())) {
      elements.set(entry.element.toLowerCase(), [...entry.blocks]);
    }
  }
  const nets = new Map<string, SignalOrigin[]>();
  for (const entry of provenance.nets ?? []) {
    if (!entry || typeof entry.net !== "string") continue;
    const ports = (entry.ports ?? [])
      .filter((port) => port?.blocks?.length)
      .map((port) => ({ blocks: [...port.blocks], port: port.port }));
    if (ports.length === 0) continue;
    nets.set(entry.net.toLowerCase(), ports);
  }
  if (elements.size === 0 && nets.size === 0) return null;
  return { elements, nets };
}

/** `V(n_out)` split into `"v"` and `"n_out"`; `null` for a name that is not a call. */
function splitCall(name: string): { fn: string; argument: string } | null {
  const match = /^([A-Za-z]+)\s*\(\s*(.+?)\s*\)$/.exec(name.trim());
  if (!match) return null;
  const [, fn, argument] = match;
  if (fn === undefined || argument === undefined) return null;
  return { fn: fn.toLowerCase(), argument };
}

/**
 * Every drawn object `signalName` names, as the compile's map has it. Empty when it resolves to
 * nothing, which is the honest answer for a hand-written deck and for a signal the map predates.
 */
export function originsOfSignal(
  index: SignalOriginIndex | null,
  signalName: string,
): SignalOrigin[] {
  if (!index) return [];
  const call = splitCall(signalName);
  if (call?.fn === "v") {
    return index.nets.get(call.argument.toLowerCase()) ?? [];
  }
  // `I(...)`, `P(...)`, and a bare block output. The bare form is looked up whole: a dot in it
  // is the flattening prefix of a subcircuit instance (`X1.Rin`), part of the element's name and
  // not a separator this module may split on.
  const element = call?.fn === "i" || call?.fn === "p" ? call.argument : signalName.trim();
  const blocks = index.elements.get(element.toLowerCase());
  return blocks ? [{ blocks }] : [];
}

/**
 * What a signal's entry in the manifest should say about where it came from.
 *
 * Returns the fields to spread onto a `SignalDetail`: `origins` whenever anything resolved, and
 * `block`/`port` only for the unambiguous top-level case. An unresolved name gets `{}` — no key
 * at all, so a consumer sees "the run did not say" rather than a value to mistrust.
 */
export function originFieldsOf(
  index: SignalOriginIndex | null,
  signalName: string,
): SignalOriginFields {
  const origins = originsOfSignal(index, signalName);
  if (origins.length === 0) return {};
  const only = origins.length === 1 ? origins[0] : undefined;
  if (only && only.blocks.length === 1) {
    const block = only.blocks[0] as string;
    return { block, origins, ...(only.port === undefined ? {} : { port: only.port }) };
  }
  return { origins };
}

/**
 * The drawn block an event's `target` names, as a path, or `null`.
 *
 * An event's target is an L0 name by definition (`output-contract.md` §L3), so it is looked up
 * in `elements` directly — there is no `V(...)` form to strip and no net to fall back to.
 */
export function blocksOfTarget(index: SignalOriginIndex | null, target: string): string[] | null {
  if (!index || !target) return null;
  return index.elements.get(target.trim().toLowerCase()) ?? null;
}

/** A block path as one readable string: `X2 › in` for a block inside an instance. */
export function formatBlockPath(blocks: readonly string[]): string {
  return blocks.join(" › ");
}
