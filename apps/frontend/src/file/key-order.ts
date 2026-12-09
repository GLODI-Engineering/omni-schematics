/**
 * The order a `.gsim_sch`'s keys are written in — the schema's, not the alphabet's.
 *
 * ## Why this file exists
 *
 * `docs/specs/gsim-sch-format.md` §17.4 has required a canonical key order since v2 was written.
 * The editor's writer did not implement it: `serializer.ts`'s `canonicalize` sorted every key
 * with `localeCompare`, so a saved sheet opened with `{"model": …}` where both other writers of
 * this format opened with `{"schema_version": 2, "model": …}`, and the first byte difference
 * between a shipped example and the same example saved was at byte 5 of every one of them
 * (#272).
 *
 * Alphabetical was never a worse *order* — it was a second one. The cost is that a format with
 * three writers had two notions of its own canonical form, and the one that lost is the one that
 * reads better: `schema_version` belongs first in a format that may version, which is why the
 * schema declares it first.
 *
 * ## Where the order comes from
 *
 * `../generated/canonical-form.ts`, generated from `gsim_sch.schema.json` by
 * `scripts/gen-canonical-form.mjs` and committed, with `--check` wired into `pretest`,
 * `pretypecheck` and `prebuild`. The same table is published as
 * `docs/contract/gsim-sch-canonical-form/key-order.json`, which `examples/_builder.py` reads and
 * `gsim-core` copies byte for byte (gsim-core#168) — so the three writers read one table rather
 * than three readings of one paragraph.
 *
 * This file therefore contains no key names at all, which is the point: a field added to the
 * schema reaches the writer without anyone editing the writer.
 *
 * ## The rule
 *
 * Every key the object's definition declares, in declared order; then every key it does not, in
 * lexicographic order. A key the document does not carry is skipped.
 *
 * The lexicographic half is not a leftover. `blocks[].params`, `blocks[].ic` and
 * `model.metadata` are objects whose keys are *data* — a parameter name, a node name — and no
 * schema can declare those, so only an order on the names themselves is available. §17.4 asked
 * for exactly that, and it is also what `serde_json`'s `Map` does, which is what made this the
 * half of the agreement all three writers could already reach.
 *
 * ## What it does not touch
 *
 * The *form* of a number (`48` against `48.0`) is `./number-form.ts`'s question and is decided
 * per value, not per key. Reordering keys cannot change it: nothing here looks at a value, and a
 * number reaches `./json-writer.ts` by the same path whatever position its key ends up in.
 */

import { CANONICAL_OBJECTS, ROOT_DEFINITION } from "../generated/canonical-form";

/**
 * `keys`, reordered as the format wants them for an object of type `definition`.
 *
 * `definition` is `undefined` for an object the format declares nothing about — a free-form
 * `metadata`, a parameter table — and then every key is undeclared and the answer is
 * lexicographic.
 */
export function orderedKeys(keys: ReadonlyArray<string>, definition: string | undefined): string[] {
  const declared = definition === undefined ? undefined : CANONICAL_OBJECTS[definition]?.keys;
  if (declared === undefined) return [...keys].sort(lexicographic);

  const present = new Set(keys);
  const inOrder = declared.filter((key) => present.has(key));
  const rest = keys.filter((key) => !declared.includes(key)).sort(lexicographic);
  return [...inOrder, ...rest];
}

/**
 * The definition of the object a given key of a `definition`-typed object holds, or `undefined`.
 *
 * An array is transparent here: `model.blocks` answers `Block`, which is the definition of each
 * *element*, because an array index declares nothing of its own. A caller descending into
 * `blocks[3]` therefore passes the same answer down twice, once for the array and once for the
 * element — see `canonicalize` in `./serializer.ts`.
 */
export function childDefinition(definition: string | undefined, key: string): string | undefined {
  if (definition === undefined) return undefined;
  return CANONICAL_OBJECTS[definition]?.children[key];
}

/** The definition of the document root, which the schema itself leaves unnamed. */
export const DOCUMENT_DEFINITION = ROOT_DEFINITION;

/**
 * Plain code-unit order, which is what the other two writers of this format can reproduce.
 *
 * `canonicalize` sorted with `localeCompare` before #272, and that is the one comparison the
 * agreement cannot use: it is locale-dependent by contract, so the bytes of a saved sheet would
 * have depended on the machine that saved it. `serde_json`'s `Map` is a `BTreeMap<String>`,
 * ordered by UTF-8 bytes, and Python's `sorted` orders by code point; the two agree everywhere,
 * and `<` here agrees with both for every character below U+10000. A parameter named in
 * astral-plane characters would order differently in this writer than in the other two, which is
 * noted rather than handled: no key in the format is one, and a comparator that re-encoded every
 * key on every save to cover it would cost more than it buys.
 */
export function lexicographic(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
