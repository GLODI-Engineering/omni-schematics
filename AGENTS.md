# Agent Guidelines

You are working on **Omni Schematics** — a schematic editor that targets
exactly one host, **VS Code**, and drives an engine that is a separate
program. Today that engine is
[`general-simulator`](https://github.com/GLODI-Engineering/general-simulator),
which is headless; the editor is named apart from it because it is built to
drive others. Keep the two straight when you write: the editor is Omni
Schematics, the engine keeps its own name, and
`omniSchematics.generalSimulatorPath` is a setting of the first naming the
second. Full architecture: `docs/specs/`.

This file lists only what mechanical checks cannot enforce.

## Authority order

When guidance conflicts, follow this order:

1. **Mechanical gates** — `scripts/gates.sh` (under "Building and testing"
   below), pre-commit hooks, CI, type checkers, schema validators. If a gate
   fails, fix the cause; never bypass.
2. **This file** — invariants that cannot be mechanized.
3. **[`.agents/skills/`](.agents/skills/README.md)** — documentation, and every
   deletion or rename, follows
   [`write-documentation`](.agents/skills/write-documentation/SKILL.md); every
   gate, check and copied file follows
   [`write-a-gate`](.agents/skills/write-a-gate/SKILL.md). Both are copies of
   gsim-core's, checked by `scripts/check-skill-copies.sh`. Change them there
   first.
4. **Architecture docs** — `docs/specs/` and `docs/agent-rules/`.

If you are fighting a gate, the gate is probably right.

## Project layout

```
apps/frontend         React/Vite webview bundles — the canvas, inspector,
                      library, waveform viewer and symbol editor
apps/vscode-extension The extension host: custom editor, views, commands,
                      and the solver it spawns on Run
packages/             gsim-wasm (the engine, built to WebAssembly — the
                      editor's compiler), waveform-wasm (the decimator and
                      the `.gsim_samples` reader), webview-protocol, schemas
crates/waveform-store The decimator and container reader, in Rust
docs/                 specs/ (architecture), guides/, decisions/, journal/
tests/                cross-package integration, e2e, validation
```

Languages: TypeScript (pnpm workspace) and Rust (`crates/waveform-store`). The
single source of truth for schemas is `packages/schemas/definitions/`.

**There is no Python in this repository** beyond `examples/build_*.py`, the
generators that author the committed examples with `gsim-tools` from a venv of
your own. `apps/kernel-sidecar/` and the `packages/` that served it —
`simulator`, `gsim-model` and the Python half of `schemas` — are deleted, with
the root `pyproject.toml` and `uv`; `docs/DEVELOPMENT.md` §2 says where each
part went. Nothing the editor does starts an interpreter, and a change that
would reintroduce one needs to say so out loud.

## Invariant 0a — `general-simulator` is the contract

**The engine is the ground truth. The front end conforms to it, not the other
way round, and not to several backends at once.**

An earlier attempt made the front end target ngspice, Xyce and
`general-simulator` simultaneously. Three taxonomies, three sets of
parameter names and three notions of what a block *is* had to be reconciled
by hand in the UI, and the result was unmanageable. ngspice and Xyce support
comes back later, if it comes back, as a translation *from* this contract.

What that means in practice:

- `gsim-core`'s compile registry (`crates/gsim-core/src/compile/spec.rs`) is
  the authority on what a block is and what it compiles to. When the catalog
  and the registry disagree, the registry wins and the catalog is wrong.
- **The editor compiles with the engine, not with a copy of it** (#158).
  `packages/gsim-wasm` is `gsim-core`'s own `crates/gsim-wasm` built to
  WebAssembly, and `packages/gsim-wasm/compile.js` is the single route from a
  document to a netlist — taken by the webview, by
  `scripts/check-examples.mjs` and by the release workflow alike. A second
  implementation of any part of that route, in any language, is the thing this
  invariant exists to prevent: there were two, they drifted twice (#143,
  #153), and both times a sheet that looked correct in the palette would not
  compile. Put nothing between a document and the compiler.
- The library offers what the engine declares, and nothing else. The
  catalogue is `apps/frontend/src/library/engine-catalog.json`, generated from
  the engine's own `catalog()` by `scripts/gen-engine-catalog.mjs`. CI's
  `engine-catalogue-drift` job fails when the committed copy stops matching the
  engine. Older spellings such as `physical-electrical.source.voltage_dc`
  resolve through the aliases the engine declares. A type the catalogue lacks
  draws as an "unknown block" placeholder that carries the engine's hint, and
  `every-fixture-names-a-catalogued-type-477.test.ts` keeps the test fixtures
  free of such types.
  <!-- anchored: apps/frontend/src/library/catalog.ts :: import engineCatalog from "./engine-catalog.json"; -->
  <!-- anchored: .github/workflows/ci.yml :: engine-catalogue-drift: -->
  <!-- anchored: apps/frontend/src/library/catalog-core.ts :: for (const alias of metadata.aliases ?? []) -->
  <!-- anchored: apps/frontend/src/library/every-fixture-names-a-catalogued-type-477.test.ts :: !(block.type in catalog) -->
- Parameter names come from the registry too: a DC source takes `V`, an
  inductor `L` and `IC`, an ideal diode `v_f`/`g_on`/`g_off`/`v_breakdown`/
  `g_breakdown`, and an ideal switch `r_on` for its channel plus
  `body_v_f`/`body_g_on`/`body_g_off`/`body_v_breakdown`/`body_g_breakdown`
  for its intrinsic diode and `v_gs_th` for its gate threshold. Inventing
  friendlier names in the front end re-creates the mess this invariant
  exists to prevent.
- Those names are careful on purpose. A switch's body-diode fields used to
  be spelled exactly as a standalone diode's, and `v_th` in particular read
  as the MOSFET gate threshold ($V_{GS(th)}$) to every engineer while
  meaning the body diode's forward drop -- so `v_th=5` written for a 5 V
  gate gave a switch that still turned on at 0.5 and a body diode with a
  5 V forward drop. See GLODI-Engineering/general-mna#27. Never reintroduce
  a name whose owning device is not in the name.
- Engine rules that look like restrictions are part of the contract. A
  switch gate is an electrical pin driven by a `source.voltage.signal` with
  its `p` on the gate and its `n` on the switch's source terminal; the old
  `converter.sig2phys` drive is refused since gsim-core 0.21.0
  (`sig2phys-retired`, gsim-core#287). The front end should make that shape
  easy, not paper over it.

## Invariant 0 — VS Code is the only host

This repo exists because the previous one tried to be a website, a Tauri
desktop app and a VS Code extension at once, and was good at none of them.
Do not reintroduce that.

- **No second host.** No Tauri, no Electron, no hosted web app. There is one
  deployable: the `.vsix`.
- **Do not rebuild what VS Code already is.** No in-webview file explorer,
  search panel, output console, settings dialog, title bar or tab strip. If
  VS Code has a surface for it, use VS Code's API for it: `Diagnostic` for
  problems, `OutputChannel` for logs, `TreeView` for trees, `workspace.fs`
  for files, the workbench command palette for commands.
- **`apps/frontend/index.html` + `src/main.tsx` are a dev/test harness, not
  a product surface.** They exist so the canvas can be developed with HMR
  and exercised by Playwright, which cannot drive a webview. Nothing in the
  harness may become load-bearing for the extension, and it is excluded
  from the `.vsix`.

## Architectural invariants

1. **Optimistic canvas.** `apps/frontend/src/canvas/` never synchronously
   awaits the solver or the compiler. All such interaction is async.
   → `docs/agent-rules/architecture-invariants.md#optimistic-canvas`

2. ~~**Smooth component models only.**~~ *Retired in #155.* It governed
   equation templates in `packages/components/`, a package whose every `.py`
   file was an empty `__init__.py`; the component library lives in the Rust
   engine, which is now the only place the rule can be held. The numbers below
   are unchanged on purpose — invariant 6 is cited by name from six files.
   → `docs/agent-rules/architecture-invariants.md#smooth-models`

3. **The webview generates no JavaScript at runtime.** The CSP has no
   `'unsafe-eval'`, and `apps/vscode-extension/src/webview-html.test.ts`
   asserts it stays absent. A dependency that compiles code at runtime (a
   JSON-schema compiler, a templating engine, a charting library that
   compiles accessors) makes the webview render *nothing at all*, with no
   error visible outside the webview. Precompile it or replace it — see
   `apps/frontend/scripts/gen-validators.mjs` for the pattern.

   `'wasm-unsafe-eval'` *is* there, and is not the same grant: it permits
   compiling a WebAssembly module and nothing else, which is what the editor's
   own compiler needs (#158). The two directives are independent in CSP3. A
   request for `'unsafe-eval'` is still a no.

4. **Tpetra, not Epetra.** Epetra was removed from Trilinos end of 2025.
   New code in `packages/engine-*/` uses Tpetra + Kokkos + Belos.

5. **No hook bypass in automation.** `scripts/` and `.github/workflows/`
   must not contain `--no-verify`, `--no-gpg-sign`, `SKIP=`, etc.

## Invariant 6 — rendering quality is a correctness property

A schematic that simulates correctly but looks like a sketch is a failed
feature. `docs/specs/schematic-rendering-spec.md` is the contract: grid
discipline, orthogonal wires, pin-exact endpoints, stroke hierarchy,
label placement, junction dots.

**You may not claim rendering work is done without looking at a render.**
Produce a PNG (`scripts/render-schematic.mjs`), open the image, and judge
it. Unit tests cannot see that two labels overlap or that a wire crosses a
symbol body.

Look at *this* checkout's render: the script refuses a preview server that is
serving another build, because a preview left behind by another clone answers
on the same port and the PNG would be of its code (#485).

## Commit conventions

Conventional Commits enforced by the `commit-msg` hook. Types: `feat`,
`fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`,
`revert`. Scope optional. `!` after type for breaking changes.

```
feat(canvas): add orthogonal wire router
fix(solver): handle stdout chunks > 64KB
refactor!: rename IR-1 schema fields
```

## Development cycle

The gates below say how code is written. This says how the work is recorded, which
matters for the same reason: someone reads it later, and what they can reconstruct
is what was written down.

1. **A large instruction becomes a milestone**, named for the outcome rather than
   the task ("The GUI bridge — a run's findings reach the schematic", not
   "implement the event plumbing").
2. **One issue per deliverable phase or decision**, each stating the problem rather
   than the patch. The instruction as a whole — its reasoning, what it leaves open —
   is an issue in that milestone too, and the rest reference it with `Part of #N`.
3. **A branch and a pull request per issue**, the description ending `Closes #N`,
   assigned to the milestone. Nothing lands on the default branch directly.
4. **The merge closes the issue.** Closing it by hand loses the link between the
   issue and the commit that answered it, which is the whole point of the exercise.
5. **Anything found but not done becomes its own issue**, not a sentence in a pull
   request body. A merged pull request's prose is invisible; an open issue is not. A
   deliberate omission with a reason is worth more than a half-finished corner of a
   change.
6. **Gates run before pushing** (`scripts/gates.sh`), never after. A red branch spends someone's CI and
   tells the reader the author did not look.

Finish this repository's open pull request before starting new work in it, so review
has one thing to hold at a time.

One gate here exists only in CI and is worth knowing about before a rename or a
contribution change: the **integration suite** needs a real VS Code instance, so the
53 unit tests can pass while a contributed id is stale. See #81's follow-up commit for
what that looks like when it bites.

## Session journal

`docs/journal/` is a chronological work log, one file per calendar month
(`docs/journal/YYYY-MM.md`), with rules and an index in
`docs/journal/README.md`. **Read the newest month file's top entry at the
start of any session that continues prior work**, and write a new entry
after every commit. It exists so a cold session can reconstruct what
happened and why without re-deriving context.

## Building and testing

```sh
pnpm install
./scripts/gates.sh             # the gate, and what CI's `gates` job runs
pnpm e2e                       # Playwright against the dev harness
xvfb-run -a pnpm test:extension:integration   # real VS Code, @vscode/test-electron
pnpm package                   # .vsix
```

`scripts/gates.sh` is the gate. Run it before pushing. Its header lists what it
leaves to other CI jobs, and why. If the gate changes, change that file. Do not
list commands here: `scripts/check-documented-gate-is-ci.sh` fails if a list
comes back.

The engine binary is not bundled and is not on `PATH`. Point the resolution
chain at your own build:

```sh
export GENSIM_GENERAL_SIMULATOR_PATH=/path/to/general-simulator
```

Without it the tests that need a real run skip; everything else runs.

Both launchers that start a real VS Code -- `tests/packaged-vsix/run.mjs` and
`apps/vscode-extension/src/integration/runTests.ts` -- exit explicitly when they
succeed, and must keep doing so. A download attempt the CDN aborts leaves behind
a `tar` child that `@vscode/test-electron` never kills, blocked on a stdin that
will never close; its handles hold the event loop open, `xvfb-run` waits on the
process, and the `| tee` in CI never sees EOF. A run whose tests all passed then
holds its job until the time limit -- and until #548 there was no limit, so two
such runs were cancelled by hand after 38 and 59 minutes (#547).
<!-- anchored: tests/packaged-vsix/run.mjs :: () => process.exit(0), -->
<!-- anchored: apps/vscode-extension/src/integration/runTests.ts :: () => process.exit(0)), -->

## What NOT to do

- Don't bypass pre-commit hooks with `--no-verify`. Fix the issue.
- Don't introduce abstractions without an existing call site. Three similar
  lines beats a premature abstraction.
- Don't add backwards-compatibility shims for code that has never shipped.
- Don't comment WHAT code does. Name things clearly. Comment only the
  non-obvious WHY.
- Don't claim a task complete if CI is red, or rendering work complete
  without having looked at a render.
- Don't name private repositories, or commercial tools used as internal
  references, anywhere in this repo. It is published.
