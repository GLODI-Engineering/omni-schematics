# The canonical form of a `.gsim_sch`

Two files, which together say what bytes a writer of this format must produce for a given
document. They live here because this repository owns the format
(`docs/specs/gsim-sch-format.md`, `packages/schemas/definitions/model/gsim_sch.schema.json`), and
they are read from here by every writer's test suite rather than restated in any of them.

| | |
|---|---|
| `key-order.json` | Which key comes first. **Generated** from the schema by `scripts/gen-canonical-form.mjs`; `--check` is wired into `pretest`, `pretypecheck` and `prebuild`. |
| `numbers.json` | What a number's text is. **Hand-written**: 22 `(value, expected text)` vectors. |
| Spec | `docs/specs/gsim-sch-format.md` §17.4 (key order) and §17.5 (number text). |
| Decided | 2026-12-09, by the owner, on #272: schema-declared key order plus the ECMAScript `Number::toString` rule, shared test vectors, in all three writers. |

## Why these are bytes and not prose

§17.4 has required a canonical key order since v2 was written, and listed it in prose for six of
the format's thirty-six object types. There are three writers of this format, and they implemented
that prose three ways — the editor sorted every key alphabetically, the engine emitted `serde`'s
struct field order and a `BTreeMap`'s, and `examples/_builder.py` inherited the engine's. The same
happened to numbers: all three produce the shortest round-trip *digits*, and none of them agreed
about how to present them, so `1e-9` was `1e-09`, `1e-9` and `1e-9` depending on who wrote the
file. A user who opened a shipped example, changed nothing and saved got a diff of 72 numbers and
every key (#272, and #201 and #268 before it).

That is the failure mode `gsim-core`'s own contract skill names: *"a contract whose examples are
prose is a contract two readers implement two ways."* The fixtures are the tier-1 anchor. All three
writers test against the same bytes.

## Who reads them

| Writer | Where | What it reads |
|---|---|---|
| the editor | `apps/frontend/src/file/serializer.ts` → `key-order.ts` | `apps/frontend/src/generated/canonical-form.ts`, generated from `key-order.json`'s source, because a webview cannot read `docs/` at runtime |
| the example generators | `examples/_builder.py` | `key-order.json` directly |
| the engine | `GLODI-Engineering/gsim-core`, `crates/gsim-core/src/document/canonical_json.rs` | a byte-for-byte copy, in `crates/gsim-core/data/gsim-sch-canonical-form/` (gsim-core#168) |

The copy in `gsim-core` is the same arrangement this repository already uses in the other
direction for that repository's L4 diagnostics fixtures (`tests/fixtures/l4-diagnostics/`): the
two repositories are not checked out in each other's CI, so the bytes are committed on both sides
and a README records which upstream commit they came from. **A copy is data, never edited.** A
change here is re-copied there, not patched there.

## The rule, in one place

### Key order

Every key the object's schema definition declares, in the order the schema declares it; then every
key it does not, in lexicographic order. A key the document does not carry is skipped, never
materialised to a default.

The second half is not a leftover. `blocks[].params`, `blocks[].ic`, `model.metadata` and a
`solver.method_options` are objects whose keys are *data* — a parameter name, a node name — so the
schema cannot declare them and only an order on the names themselves is available. It is also
exactly what `serde_json`'s `Map` does without the `preserve_order` feature, which is what made
this the cheapest half of the agreement to reach.

`key-order.json` resolves the schema's three variant unions (`Analysis`, `Sweep`, `ICEntry`) into
one order each. A union is one site in a document — an analysis entry is a TRAN or an AC, never
both — so any order preserving each variant's own sequence serialises all of them correctly, and
the generator refuses rather than guesses if two variants ever disagree about two keys.

### Number text

The shortest decimal digits that read back as the same IEEE-754 double, presented by
**ECMAScript's `Number::toString`** (ECMA-262, clause 6.1.6.1.20, radix 10): exponential form when
and only when

$$|x| < 10^{-6} \quad\text{or}\quad |x| \geq 10^{21},$$

equivalently when the ECMA-262 algorithm's decimal exponent $n$ satisfies $n < -6$ or $n \geq 21$;
a lowercase `e`; a `+` or `-` according to the exponent's sign; and the exponent's digits with no
zero padding. Both $+0$ and $-0$ are written `0`.

Of the three writers' native behaviours this is **the only one normatively specified in a public
standard.** Python's two-digit exponent padding (`1e-09`) is a C-library artifact of
`PyOS_double_to_string`, and Rust's threshold is `ryu`'s choice of when a digit count has got long
enough. Neither is a rule you could hand someone writing a fourth writer; ECMA-262 is one you can
hand them a clause number for.

The practical consequence is that the editor needs no change to its number *formatting* —
`String(value)` **is** `Number::toString`, and `numbers.json` is what verifies that rather than
assuming it — while Python and Rust each need one formatter.

### The real/integral layer is separate, and is not undone by any of this

`numbers.json` carries two text columns because the format admits reals and integers and JSON does
not distinguish them. `text` is a number's text when nothing requires it to look real; `real_text`
is its text when something does, which appends `.0` when and only when `text` carries no `.` and
no `e`. Which of the two applies at a given place in a document is **not** this contract's
question: it is answered by `apps/frontend/src/file/number-form.ts` in the editor,
`_builder.py`'s `apply_declared_number_forms`, and `gsim-core`'s `document::number_form` — all of
them #268/gsim-core#107, all of them unchanged by this.

The two columns exist so that the composition is tested rather than assumed. `48.0` is `48` in one
column and `48.0` in the other, which is the whole of #268 in one row; a presentation rule that
quietly collapsed the two would make a real-valued parameter an integer for every Python consumer
of the file, which is the defect #268 fixed.

### What this is not

The `.param` / netlist number grammar — where `M` is milli and mega is `MEG` — is a different
thing entirely. That grammar governs the *text of a netlist* the engine emits and the editor's
parser mirrors, with its own parity test. This contract governs the text of a *JSON number* in a
`.gsim_sch`. Nothing here reads or writes a SPICE suffix, and nothing there reads this.
