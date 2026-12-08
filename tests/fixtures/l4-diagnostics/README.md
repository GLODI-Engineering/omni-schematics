# L4 diagnostics fixtures

Recorded diagnostics from **`gsim-core`'s own contract**, copied here byte for byte.

| | |
|---|---|
| Source | `GLODI-Engineering/gsim-core`, `docs/contract/fixtures/` |
| Contract | `docs/contract/l4-diagnostics.md` (gsim-core#155) |
| Commit | `ca18474851968c7c66e32efd4b0e9c91f8d1a837` |
| `schema_version` | 1 (`docs/contract/codes.json`) |

## Why they are copied and not fetched

The contract says it plainly: *"Both producers and both consumers test against **the same bytes**.
A contract whose examples are prose is a contract two readers implement two ways — which is how
this project got here."* `gsim-core` is a separate repository and is not checked out in this
repository's CI, so the bytes are committed here. They are **data, never edited**: a fixture that
disagrees with the producer is worse than no fixture, so a change upstream is re-copied rather
than patched, and the commit above is what says which upstream state these are.

## What each one pins

- `build-port-kind-mismatch.json` — rule 2's document half, `where.blocks` + `where.port`.
- `compile-retired-param.json` — a refusal with structured `fields` and a `hint`.
- `compile-underivable-define.json` — the refusal the deleted regex existed for (#356).
- `parse-minimal.json` — rule 3: a record with `where.netlist_line` and nothing else, no `fields`.
- `solve-lcp-ray-termination.json` — rule 2's netlist half, plus `when`.
- `solve-warning-wave-capture-too-short.json` — `severity: "warning"`.
- `unknown-code-from-a-newer-producer.json` — **rule 4**: a code no consumer has heard of, with
  nested `fields`, must render rather than crash or be dropped.

## Who reads them

- `apps/frontend/src/shell/compile-failure.test.ts` — the webview's reading of a thrown refusal.
- `apps/vscode-extension/src/diagnostic.test.ts` — the host's Problems entry, and the drift
  check between the host's local copy of the reader and `@gensim/webview-protocol`'s.

## One known disagreement with the producer

`compile-underivable-define.json` records `where.blocks: ["buck1", "L_F"]`, but
`gsim-core`'s `diagnostic.rs` maps `CompileError::UnderivableDefine` to `nowhere()` — it carries
`fields` and no `where` at all. The fixture is the contract's illustration of the shape; the
producer is what a run actually emits, and this editor is written against the producer: a
refusal with no `where` marks no block (rule 3). `gsim-core` knows: its own
`the_bindings_emit_the_l4_record_156.rs` exempts `where.blocks` for this one fixture, and
gsim-core#161 is the issue for filling it in. Nothing here waits on that — a record that gains
a `where` later is read by the same code, which is the whole point of reading the record.
