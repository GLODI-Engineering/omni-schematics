# L4 diagnostics fixtures

Recorded diagnostics from **`gsim-core`'s own contract**, copied here byte for byte.

| | |
|---|---|
| Fixtures | `GLODI-Engineering/gsim-core`, `docs/contract/fixtures/` |
| Vocabulary | the union of `gsim-core`'s `docs/contract/codes.json` (build and compile codes) and `general-simulator`'s `docs/contract/solve-codes.json` (solve, parse, io and usage codes), under `registry/`; no code is in both (gsim-core#207) |
| Contract | `docs/contract/l4-diagnostics.md` (gsim-core#155) |
| Commits | in `UPSTREAM.json`, one per copied path |
| `schema_version` | each codes file carries its own: `codes.json` 2 (gsim-core#207 took the engine's codes out of it), `solve-codes.json` 1. Since general-simulator#226, `solve-codes.json` also has a `codes` map (code to `severity`, `stage` and `summary`) beside its `stages` lists, a `usage` stage for the command line's own refusals (`bad-value`, `incompatible-flags`, `missing-value`, `unknown-flag`), and one more `io` code, `unreadable-file`. Since 00bf0de it also has `build-warning`, a solve-stage warning for something assembly noticed and did not apply. Since general-simulator#259 it also has two solve-stage `cscript` codes for a block that states with `expect=` the defines its library was built with: `c-script-build-record-disagrees` (error) and `c-script-build-record-unreadable` (warning) |

## Why they are copied and not fetched

The contract says it plainly: *"Both producers and both consumers test against **the same bytes**.
A contract whose examples are prose is a contract two readers implement two ways — which is how
this project got here."* `gsim-core` is a separate repository and is not checked out in this
repository's CI, so the bytes are committed here. They are **data, never edited**: a fixture that
disagrees with the producer is worse than no fixture, so a change upstream is re-copied rather
than patched.

## What keeps the copy honest (#371)

The first copy recorded its commit in this README and nothing compared it with anything. It went
stale within a day, and the editor was tested against two records the engine cannot produce.
`scripts/check-l4-fixtures.mjs` now does the comparing, against the pins in `UPSTREAM.json`:

```sh
node scripts/check-l4-fixtures.mjs                     # the copy is upstream at the pinned commits
node scripts/check-l4-fixtures.mjs --against-upstream  # ... and upstream has not moved since
node scripts/check-l4-fixtures.mjs --update            # re-copy from each default branch, re-pin
```

CI runs the second form, so a file added, removed or changed on either side fails it. It
compares content rather than commit identity: an upstream commit that touches none of these files
does not redden this repository.

## What each one pins

- `build-port-kind-mismatch.json` — rule 2's document half, `where.blocks` + `where.port`.
- `compile-measurement-line-unknown-signal.json` — the same refusal read back from a measurement's text line (gsim-core#269), with `fields.column` and `fields.field`.
- `compile-unknown-measured-signal.json` — a measurement reading a signal the deck does not produce (gsim-core#264), with the nearest produced names in `fields.closest`.
- `compile-pid-integral-time-zero.json` — a compile refusal naming one block and one parameter.
- `compile-retired-param.json` — a refusal with structured `fields` and a `hint`.
- `compile-underivable-define.json` — the refusal the deleted regex existed for (#356).
- `compile-unknown-bus-member.json` — a refusal whose `fields` include an array.
- `parse-minimal.json` — rule 3: a record with `where.netlist_line` and nothing else, no `fields`.
- `solve-duty-out-of-range.json` — `severity: "warning"` on a run that completed.
- `solve-lcp-ray-termination.json` — what the engine really emits for a ray termination: a
  `reason` and no place or time, because `LcpError` is fieldless.
- `solve-non-finite-block-output.json` — rule 2's netlist half, `where.element`, plus `when`.
- `solve-sample-period-below-step.json` — a warning, reported once per block.
- `solve-table-input-out-of-range.json` — a warning, reported once per block.
- `solve-wave-capture-too-short.json` — an error: `after=` offers no `warn`.
- `unknown-code-from-a-newer-producer.json` — **rule 4**: a code no consumer has heard of, with
  nested `fields`, must render rather than crash or be dropped.

Codes with no recorded fixture yet are covered through `registry/`. Among them are
`non-finite-state`, the subsystem refusals of gsim-core#191/#192, and the four `duplicate-*` build
refusals of gsim-core#217. Every declared code is read and rendered by the tests. Two subsystem
refusals and the four `duplicate-*` refusals are also taken from the committed WebAssembly bundle.

## Who reads them

- `apps/frontend/src/shell/compile-failure.test.ts` — the webview's reading of a thrown refusal.
- `apps/vscode-extension/src/diagnostic.test.ts` — the host's Problems entry text, the drift
  check between the host's local copy of the reader and `@gensim/webview-protocol`'s, and the
  agreement between the fixtures and `registry/`.
- `apps/vscode-extension/src/code-problems.test.ts` — each record's severity as a Problems entry.
- `apps/vscode-extension/src/event-log.test.ts` and `run-simulation.test.ts` — the same records
  as lines of a run's event stream, where the engine appends them.

## One known disagreement with the producer

`compile-underivable-define.json` records `where.blocks: ["buck1", "L_F"]`, but
`gsim-core`'s `diagnostic.rs` maps `CompileError::UnderivableDefine` to `nowhere()` — it carries
`fields` and no `where` at all. The fixture is the contract's illustration of the shape; the
producer is what a run actually emits, and this editor is written against the producer: a
refusal with no `where` marks no block (rule 3). `gsim-core` knows: its own
`the_bindings_emit_the_l4_record_156.rs` exempts `where.blocks` for this one fixture, and
gsim-core#161 is the issue for filling it in. Nothing here waits on that — a record that gains
a `where` later is read by the same code, which is the whole point of reading the record.
