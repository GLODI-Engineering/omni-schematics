/**
 * Writing a `.gsim_sch`. The editor's writer, and the only one that runs on a
 * user's file.
 *
 * ## Why not the engine's `saveDocument`
 *
 * #174 asked exactly that, and the answer is that the engine's writer is a
 * compiler's: it drops `blocks[].subsystem` (an entire nested model),
 * `subckt_defs[].body` (a `.SUBCKT`'s SPICE text), `model.ports` and
 * `model.parent_param_aliases`. Saving through it would silently destroy any
 * document using one of them. All four are recorded, and asserted to still
 * happen, in `./engine-agreement.test.ts`; the open question of whether the
 * engine should carry them is #200. Until it does, this function stays, and
 * that test is what holds it to the engine's reading of the same document.
 *
 * ## The compact form is not a decision this file made on purpose
 *
 * `JSON.stringify` is called with no indent, so a document is written on one
 * line — while `examples/_builder.py` and the engine both pretty-print with
 * 2-space indent. The round-trip is lossless and idempotent either way, so
 * nothing is at risk; what suffers is `git diff` on a saved sheet. #201.
 */

import type { ModelDocument } from "../model/types";
import { writeJson } from "./json-writer";
import { DOCUMENT_DEFINITION, childDefinition, orderedKeys } from "./key-order";
import { numberFormAt } from "./number-form";

function assertInteger(value: number, label: string): void {
  if (!Number.isInteger(value)) {
    throw new Error(`${label} must be an integer`);
  }
}

function assertCoordinatePair(point: [number, number], label: string): void {
  assertInteger(point[0], `${label}[0]`);
  assertInteger(point[1], `${label}[1]`);
}

function assertSerializableDocument(document: ModelDocument): void {
  assertInteger(document.model.grid, "model.grid");
  for (const block of document.model.blocks) {
    assertCoordinatePair(block.position, `block ${block.id} position`);
  }
  for (const wire of document.model.wires) {
    for (const [index, waypoint] of wire.waypoints.entries()) {
      assertCoordinatePair(waypoint, `wire ${wire.id} waypoints[${index}]`);
    }
  }
}

/**
 * The document with every object's keys in the order §17.4 requires — see `./key-order.ts`.
 *
 * `definition` is the schema definition of the object being visited, carried down as the walk
 * descends. An array passes its own definition through to its elements, because an array index
 * declares nothing: `model.blocks` and `model.blocks[3]` are both `Block` as far as this is
 * concerned, and the element is the one that has keys.
 *
 * This used to sort every key alphabetically with `localeCompare`, and the result was a second
 * canonical form for a format that already had one (#272).
 */
function canonicalize(value: unknown, definition: string | undefined): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalize(item, definition));
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return Object.fromEntries(
      orderedKeys(Object.keys(record), definition).map((key) => [
        key,
        canonicalize(record[key], childDefinition(definition, key)),
      ]),
    );
  }
  return value;
}

/**
 * Two spaces and a trailing newline, because this file is the user's and lives in their
 * repository (#201).
 *
 * It used to be written on one line. Nothing was lost -- the round trip is semantically
 * identical and byte-idempotent after the first save -- but a `.gsim_sch` under version control
 * then produced one enormous changed line per edit, so `git diff` could say only *that* the
 * sheet changed, never what changed in it. Opening a shipped example and nudging one block
 * rewrote `buck_converter` from 7,535 bytes across 400-odd lines to 3,990 bytes on one.
 *
 * It also made the editor the only one of this format's three writers that did not pretty-print:
 * `examples/_builder.py` emits `indent=2`, and the engine's own `save_document` does the same.
 *
 * The cost is the IPC payload. `vscode/schematic-main.tsx` posts the whole text to the host on
 * every graph mutation and `lastSynced()` compares that text to decide whether anything changed,
 * so this roughly 1.9x's both -- about 36 KB for a 19 KB sheet, in a `postMessage` on the same
 * machine. That is the right trade against a permanent file nobody can read a diff of.
 *
 * ## A float stays a float, because something declares it one (#268)
 *
 * Python and Rust write a float as `48.0` and JavaScript writes `48`, which used to make a saved
 * sheet differ from its generator's output at every float-valued parameter. `JSON.stringify` is
 * gone: the
 * writer is `./json-writer.ts`, which is the same output byte for byte except that it can
 * write `48.0`, and `./number-form.ts` is what tells it which numbers those are. The
 * declaration comes from the component — the engine's own library says `V` is a `number` and
 * `pole_pairs` an `integer` — because the runtime value cannot answer it: by the time this
 * function holds `48.0` it is already `48`, and no amount of looking at it will say whether
 * the author meant a real.
 *
 * A number nothing declares is written exactly as it arrived. Absence is not a signal, so an
 * undeclared parameter -- a subsystem alias, a `.SUBCKT` instance's, a key this engine has no
 * opinion about -- keeps the behaviour it had before this change rather than being guessed at.
 *
 * ## One canonical form, and where it is declared (#272)
 *
 * #268 settled what a number *is* and left two things the three writers still disagreed about:
 * key order and the spelling of an exponent. Both are settled now, and neither is settled here.
 *
 * 1. **Key order** is the schema's declared property order, read from
 *    `../generated/canonical-form.ts` by `./key-order.ts`. `canonicalize` above used to sort
 *    alphabetically, which put `"model"` before `"schema_version"` and made the first byte
 *    difference between a shipped example and the same example saved byte 5 of every one of them.
 * 2. **Number text** is ECMAScript's `Number::toString`, which `./json-writer.ts` already
 *    emitted, because `String(value)` *is* that algorithm. Nothing changed in this writer for
 *    it; what changed is that `one-canonical-form-272.test.ts` now verifies it against the
 *    format's own vectors instead of it being true by accident.
 *
 * The contract both halves come from is `docs/contract/gsim-sch-canonical-form/`, read by all
 * three writers' tests, and `docs/specs/gsim-sch-format.md` §17.4–§17.5 is the prose.
 */
export function serialize(document: ModelDocument): string {
  assertSerializableDocument(document);
  const canonical = canonicalize(document, DOCUMENT_DEFINITION);
  return `${writeJson(canonical, (path) => numberFormAt(path, document))}\n`;
}

export const serializeModel = serialize;

export default serialize;
