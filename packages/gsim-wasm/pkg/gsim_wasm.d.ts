/* tslint:disable */
/* eslint-disable */

/**
 * Adds a block to `model_json` from `spec_json` (matching `NewBlockSpec`'s fields). Returns
 * `{"model": <updated Model JSON>, "block_id": "<assigned id>"}`.
 */
export function addBlock(model_json: string, spec_json: string): string;

/**
 * Adds a model-level parameter. Returns updated `Model` JSON.
 */
export function addModelParam(model_json: string, name: string, value_json: string): string;

/**
 * Adds a reusable SPICE `.SUBCKT` definition to `model_json`.
 *
 * **Shared JSON contract** (identical to `gsim-py`'s `add_subckt_def`): `def_json` is a
 * `SubcktDef` — `{"id", "name", "ports": [{"id", "kind"}], "params"?, "blocks"?, "wires"?,
 * "instances"?: [{"id", "def_ref", "connections"?, "params"?}]}`. Returns
 * `{"model": <updated Model JSON>, "def_id": "<id>"}`, mirroring `addBlock`'s
 * `{"model", "block_id"}` shape. Throws with the real error message on an invalid id/port
 * kind, a duplicate def id, or a cyclic `def_ref` graph (the thrown message names the actual
 * cycle, e.g. `"Cyclic SubcktDef reference: a -> b -> a"`).
 */
export function addSubcktDef(model_json: string, def_json: string): string;

/**
 * Arranges every block via `gsim_core::layout::layered_layout`. `bbox_map_json` is
 * `{"<block_id>": [w, h], ...}` -- the caller has already evaluated each block's GSF v2
 * contract to get its bbox; this function doesn't know about contracts. Missing block ids
 * default to `(0, 0)`, never error. Returns updated `Model` JSON.
 */
export function autoArrange(model_json: string, bbox_map_json: string, column_gap: bigint, row_gap: bigint): string;

/**
 * What this engine can compile, as JSON — see [`gsim_core::compile::capabilities`].
 *
 * # Why a front end needs this from the compiler and not from a file
 *
 * The editor used to keep its own list of supported types and their parameters. It drifted
 * until **none of the 143 catalogue types matched it**, because the two sides spelled type
 * names differently, so every block on every sheet reported "not supported by the simulator".
 * The direction was fixed then: the engine declares, the front end renders.
 *
 * `gsim-py` has exposed this since that fix; this binding did not, so a browser-hosted editor
 * could compile a document but could not ask what was compilable — and had to be handed a
 * generated JSON file instead, checked into its own repository with a drift job to notice when
 * it went stale. A generated file with a drift job is a copy with an alarm on it. This is the
 * call that makes the copy unnecessary.
 *
 * The manifest carries `universal_types` as well as `types`: the components the *editor* owns
 * rather than any library — Goto/From, a ground, a wire junction, a scope. A palette that
 * filters on engine support must not filter those out, because no engine's catalogue gets to
 * withhold them (see [`gsim_core::compile::spec::is_universal`] and decision 0006).
 */
export function capabilities(): string;

/**
 * The component library: everything a front end needs to draw a palette, plus whether this
 * engine can compile each component — see [`gsim_core::compile::library`].
 *
 * The same drift story as [`capabilities`], one layer up and with a worse symptom. The editor
 * kept its own catalogue beside this one — labels, port geometry, parameter names and defaults
 * — and the two disagreed until a switch's parameters could not agree on whether they were
 * resistances or conductances. There is one description now, and it is this one.
 */
export function catalog(): string;

/**
 * Compiles a `Model` into netlist text for `target` (currently only `"general-simulator"`).
 *
 * **Shared JSON contract** (identical to `gsim-py`'s `compile`): returns
 * `{"netlist": "<text>", "notes": [...], "provenance": {"elements": [...], "nets": [...]},
 * "code_build": {"steps": [...]} | null, "params": {"<name>": <resolved value>},
 * "block_params": {"<block id>": {"<name>": <resolved value>}}}`;
 * throws a real JS `Error` carrying the compiler's own message on failure. See
 * `gsim_core::compile::provenance` for the provenance shape and why it is carried rather than
 * re-derived on the JS side.
 */
export function compile(model_json: string, target: string): string;

/**
 * [`compile()`], with what the host knows that the document does not, as JSON:
 * `{"build_root": {"root": "<as shown to the user>", "sheet_dir": "<the sheet's directory
 * relative to it>"}}`. With a build root, a build plan may reach files elsewhere under that
 * root, and is still refused outside it (#256). Same result shape as `compile`.
 */
export function compileIn(model_json: string, target: string, options_json: string): string;

/**
 * Connects two block ports. `from_json`/`to_json` are `{"block":"...","port":"..."}`,
 * `opts_json` matches `ConnectOptions` (all fields optional -- `"{}"` is a valid default).
 * Returns `{"model": <updated Model JSON>, "wire_id": "<assigned id>"}`.
 *
 * The thrown `Error`'s message clearly states which failure case occurred (cross-paradigm /
 * dangling endpoint / duplicate id / port incompatibility) -- see
 * `gsim_core::document::BuilderError`'s `Display` impl -- so the frontend can distinguish a
 * cross-paradigm attempt (which needs immediate red-X feedback per
 * `docs/specs/gsim-sch-format.md` §8.3) from every other failure.
 *
 * A §8.1/§8.2 port-kind rejection additionally embeds the **same reason token
 * `apps/frontend/src/canvas/port-compat.ts`'s own `canConnect` returns** -- `reserved-kind`,
 * `kind-mismatch`, `fan-in-on-signal` or `dim-mismatch` -- so the canvas's existing
 * reject-flash branching needs no new vocabulary to handle a rejection that came from this
 * crate instead.
 *
 * `contractsJson` is optional (pass `undefined`/`null` to omit) and is a
 * `{"<block type>": <ComponentContract>}` object -- the same contract shape
 * `evaluateComponent` takes. The frontend already holds exactly this per block type in its own
 * catalogue, and passing it lets `connect` resolve each endpoint's real `kind` and `dim` from
 * the block's own `params`, which is what makes `kind-mismatch` exact for ordinary components
 * and `dim-mismatch` possible at all -- i.e. what makes this the same check `canConnect`
 * performs, rather than a coarser one. Omitting it changes nothing that used to work: an
 * unregistered type keeps the block-`domain`-based approximation. See
 * `gsim_core::document::port_compat` for exactly what each source of truth can decide.
 */
export function connect(model_json: string, from_json: string, to_json: string, kind: string, opts_json: string, contracts_json?: string | null): string;

/**
 * Declares a bus type on the model: `model.bus_types` gains `{"name", "members"}`
 * (`docs/decisions/0011-the-bus-type.md`). Returns the updated `Model` JSON.
 *
 * **Shared JSON contract** (identical to `gsim-py`'s `declare_bus_type`): `members_json` is a
 * JSON array of member names, kept in the order given -- the order a `routing.bus_creator`'s
 * `in0`..`in{n-1}` pins are read in. A second declaration of the same name throws with the
 * stage-`build` record `duplicate-bus-type` on the `Error`'s `diagnostic`, as `addModelParam`
 * does with `duplicate-param`.
 * The members are not checked here: a blank or repeated one is the compile-time refusal
 * `invalid-bus-type`, the same split `ModelBuilder::declare_bus_type` makes.
 */
export function declareBusType(model_json: string, name: string, members_json: string): string;

/**
 * Parses `contract_json` as a `ComponentContract` and `params_json` as a JSON object of
 * parameter values, evaluates it, and returns the resulting `EvaluatedSymbol` as JSON.
 */
export function evaluateComponent(contract_json: string, params_json: string): string;

/**
 * Instantiates an existing `SubcktDef` as a top-level `spice-subckt` block.
 *
 * **Shared JSON contract** (identical to `gsim-py`'s `instantiate_subckt`): `spec_json` is
 * `{"def_ref", "position": [x, y], "rotation"?, "domain"?, "fidelity"?, "mirror"?, "params"?,
 * "label"?, "comment_before"?, "comment_after"?, "id"?}`. Returns `{"model": <updated Model JSON>, "block_id": "<assigned id>"}`,
 * the same shape `addBlock` returns. The created block's wireable ports are exactly the
 * referenced def's `ports[].id` list — wire them with ordinary `connect` calls.
 */
export function instantiateSubckt(model_json: string, spec_json: string): string;

/**
 * `blocks_json` is `[{"id":"...","w":..,"h":..}, ...]`, `edges_json` is
 * `[["from_id","to_id"], ...]`. Returns `{"<block_id>": [x, y], ...}`.
 */
export function layeredLayout(blocks_json: string, edges_json: string, column_gap: bigint, row_gap: bigint, grid: bigint): string;

/**
 * Parses `json` via `GsimSchDocument::from_json` (rejects a non-v2 `schema_version` with a
 * clear message) and returns canonical re-serialized JSON.
 */
export function loadDocument(json: string): string;

/**
 * A measurement line read back into its entry, as JSON (#265). `producedJson`, when given, is
 * the list `producedSignals` returned, and every signal the line reads must be in it. Throws
 * with the `bad-measurement` or `unknown-measured-signal` record compile would give, plus
 * `fields.column` (1-based, in characters) and `fields.field`.
 *
 * **Shared JSON contract** (identical to `gsim-py`'s `measurement_from_text`).
 */
export function measurementFromText(line: string, produced_json?: string | null): string;

/**
 * One `simulation.measurements` entry as its line in the engine's syntax (#265):
 * `Vout_rms type=rms out=V(vout) from=20m to=40m`. Throws with the `bad-measurement` record
 * compile would give the same entry.
 *
 * **Shared JSON contract** (identical to `gsim-py`'s `measurement_to_text`).
 */
export function measurementToText(entry_json: string): string;

/**
 * Returns a fresh, empty `Model` as JSON. Cannot fail.
 */
export function newModel(id: string, name: string, grid: bigint): string;

/**
 * `existing_json` is a JSON array of `{"x":..,"y":..,"w":..,"h":..}`; `axis` is `"horizontal"`
 * or `"vertical"`. Returns `[x, y]` as JSON.
 */
export function placeWithoutOverlap(existing_json: string, w: bigint, h: bigint, desired_x: bigint, desired_y: bigint, axis: string, margin: bigint, grid: bigint): string;

/**
 * One port signature, parsed and resolved against one block's parameters (gsim-core#203).
 *
 * `params_json` is a JSON object of the block's parameter values. Returns
 * `{"sig", "form", "port"?, "param"?, "width"}`: `form` is the vocabulary's name for the form
 * (`literal`, `inherit`, `from`, `sum`, `partition`, `shape`, `rows`, `bus`) or `null` for a
 * string outside it; `port`/`param` are the names the form refers to; `width` is what the
 * parameters alone give, or `null` when the form needs the wiring. See
 * [`gsim_core::compile::port_sig::resolve`].
 *
 * This is what lets the editor's signal-dimension overlay stop parsing signature strings
 * itself: each form added to the engine reached it only when someone taught a second parser
 * by hand. Throws only for malformed `params_json`.
 */
export function portSig(sig: string, params_json: string): string;

/**
 * Every port signature the library declares for `type_name` (its id, legacy type or alias),
 * each resolved as [`port_sig`] resolves one, as a JSON object keyed by `port_sigs` key (`in*`
 * covers a group). `null` when the library does not describe the type. See
 * [`gsim_core::compile::port_sig::block_port_sigs`]. Throws only for malformed `params_json`.
 */
export function portSigs(type_name: string, params_json: string): string;

/**
 * The names a measurement on `modelJson` may read, as a sorted JSON list: the engine's output
 * columns for the deck it compiles to (#265). The editor's signal picker reads this before any
 * run. The sheet's own measurements are left out of the compile; any other refusal throws as
 * `compile` does.
 *
 * **Shared JSON contract** (identical to `gsim-py`'s `produced_signals`).
 */
export function producedSignals(model_json: string, target: string): string;

/**
 * Removes a block (and cascades wire deletion) from `model_json`. Returns updated `Model` JSON.
 */
export function removeBlock(model_json: string, block_id: string): string;

/**
 * What a draft's parameters resolve to: `declarations_json` is a model's `params` array and
 * `values_json` a JSON object of written values — one block's parameters, say — resolved
 * against it. Returns `{"params": {...}, "values": {...}}`, each entry one of
 * `{"resolved": v}`, `{"asWritten": true}` or `{"refused": "<message>"}`. See
 * [`gsim_core::params::readout`].
 *
 * # Why a front end needs this and not only [`compile()`]
 *
 * This is the binding that lets an editor delete its own §5.2 evaluator, and `#106` is the
 * record of why [`compile()`] could not. `compile` reports what every block parameter resolved
 * to, but only for a document that compiles whole; an inspector answers while the user is
 * typing, on a sheet where one wire is usually still undrawn. Served from a compile, a single
 * floating port anywhere blanked every resolved-value readout on the panel — so the editor
 * kept a second implementation of the grammar for the one case it actually displayed, which is
 * the asymmetry the engine resolving was supposed to end.
 *
 * It takes exactly what a front end has in its hands, and only that: the declarations and the
 * written values. No circuit, no ports, no analyses — nothing that can be incomplete, and
 * nothing to construct a throwaway document out of in order to borrow an evaluator.
 *
 * Errors are thrown only for malformed input JSON. A parameter that does not resolve is
 * reported as `refused` in the reply, because on a draft that is an ordinary state and not a
 * failure of the call.
 */
export function resolveParams(declarations_json: string, values_json: string): string;

/**
 * Wraps a `Model` JSON into `{"schema_version": 2, "model": ...}`, written in the
 * `.gsim_sch` canonical form -- see `gsim_core::document::canonical_json` (gsim-core#168).
 */
export function saveDocument(model_json: string): string;

/**
 * Sets a block parameter. Errors if `block_id` doesn't exist. Returns updated `Model` JSON.
 */
export function setParam(model_json: string, block_id: string, name: string, value_json: string): string;

/**
 * Returns a JSON array of `ValidationFailure` (`{"parameter":..., "message":...}`); an empty
 * array means every parameter with a `validate` rule passed. Only errors on malformed input
 * JSON -- validation failures themselves are reported in the returned array, never as a thrown
 * error.
 */
export function validateParameters(contract_json: string, params_json: string): string;

export function version(): string;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly addBlock: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly addModelParam: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number, number];
    readonly addSubcktDef: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly autoArrange: (a: number, b: number, c: number, d: number, e: bigint, f: bigint) => [number, number, number, number];
    readonly capabilities: () => [number, number];
    readonly catalog: () => [number, number];
    readonly compile: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly compileIn: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number, number];
    readonly connect: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number, l: number) => [number, number, number, number];
    readonly declareBusType: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number, number];
    readonly evaluateComponent: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly instantiateSubckt: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly layeredLayout: (a: number, b: number, c: number, d: number, e: bigint, f: bigint, g: bigint) => [number, number, number, number];
    readonly loadDocument: (a: number, b: number) => [number, number, number, number];
    readonly measurementFromText: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly measurementToText: (a: number, b: number) => [number, number, number, number];
    readonly newModel: (a: number, b: number, c: number, d: number, e: bigint) => [number, number];
    readonly placeWithoutOverlap: (a: number, b: number, c: bigint, d: bigint, e: bigint, f: bigint, g: number, h: number, i: bigint, j: bigint) => [number, number, number, number];
    readonly portSig: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly portSigs: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly producedSignals: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly removeBlock: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly resolveParams: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly saveDocument: (a: number, b: number) => [number, number, number, number];
    readonly setParam: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number, number, number];
    readonly validateParameters: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly version: () => [number, number];
    readonly __wbindgen_exn_store: (a: number) => void;
    readonly __externref_table_alloc: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
