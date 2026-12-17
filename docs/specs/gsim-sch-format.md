# `.gsim_sch` File Format Specification (v2)

> **Status:** authoritative. This document is the contract.
> **Supersedes:** the v1 `.gsim` format, whose reference was removed with the rest of the
> pre-VS-Code documentation.
> **Migration:** hard cutover. There is no v1 loader and no migration shim.
> **Schema:** `packages/schemas/definitions/model/gsim_sch.schema.json`
> (JSON Schema 2020-12).

The `.gsim_sch` file is the canonical serialisation format for
general-simulator schematic models from v2 onward. It is a UTF-8 JSON
document. The file extension `.gsim_sch` ("schematic") replaces the v1
extension `.gsim`.

---

## Table of contents

1. [Design goals](#1-design-goals)
2. [File identification](#2-file-identification)
3. [Top-level structure](#3-top-level-structure)
4. [Model object](#4-model-object)
5. [Parameter table (`params`)](#5-parameter-table-params)
6. [Block object](#6-block-object)
7. [Wire object](#7-wire-object)
8. [Port-kind catalogue](#8-port-kind-catalogue)
9. [Net naming](#9-net-naming)
10. [Goto / From](#10-goto--from)
11. [Subsystems and hierarchy](#11-subsystems-and-hierarchy)
12. [Annotations (`lines`)](#12-annotations-lines)
13. [Simulation directives (`simulation`)](#13-simulation-directives-simulation)
14. [Fidelity tiers](#14-fidelity-tiers)
15. [Block type catalogue](#15-block-type-catalogue)
16. [Compilation pipeline](#16-compilation-pipeline)
17. [Validation rules](#17-validation-rules)
18. [v2 limitations](#18-v2-limitations)
19. [Validation errors quick reference](#19-validation-errors-quick-reference)
20. [Code-block build description (`code_build`)](#20-code-block-build-description-code_build)

---

## 1. Design goals

The v2 format is shaped by four hard requirements that v1 could not meet:

| # | Requirement | Mechanism |
|---|---|---|
| D1 | A single file is the **single source of truth** for the model. Visual editor and any textual/programmatic view must round-trip losslessly. | Canonical key ordering; integer coordinates; explicit waypoints; named nets. |
| D2 | Two component paradigms coexist: **signal-flow** (causal block diagrams) and **physical-network** (acausal, conserving-port). | Port-kind tagging on every port; `paradigm` field on every block; explicit converter blocks between paradigms. |
| D3 | The same physical concept exists at **three fidelity tiers** (ideal, behavioural, SPICE-parameterised). The user can swap tiers without re-wiring. | Separate `fidelity` field; equation templates keyed by `(type, fidelity)`. |
| D4 | The file holds everything needed to **reproduce a run**: topology, parameters, ICs, simulation directives, solver tolerances. | Top-level `params` table; top-level `simulation` block with a list of analyses. |

Secondary goals:

- **Locale-independent.** No floats in coordinates; no platform-dependent path separators in source-of-truth fields.
- **Git-diffable.** Canonical key order; one block/wire/line/param per line in pretty-printed output.
- **Hierarchy-native.** Subsystems are first-class. Hierarchy navigation does not depend on external files.
- **Forward-compatible.** Block catalogues, port kinds, and fidelity tiers are versioned through the schema; new entries do not require a `schema_version` bump.

---

## 2. File identification

| Property | Value |
|---|---|
| Extension | `.gsim_sch` |
| MIME (suggested) | `application/x-gsim-sch+json` |
| Encoding | UTF-8, no BOM |
| Indentation (writer) | 2 spaces |
| Line endings (writer) | `\n` (LF), regardless of host platform |
| Key ordering | Canonical (see §17.4); number text canonical too (see §17.5) |

The first non-whitespace bytes of every valid file are `{"schema_version":2` so a stream-aware loader can detect the format without parsing the whole document.

---

## 3. Top-level structure

```json
{
  "schema_version": 2,
  "model": { ... }
}
```

| Field | Type | Required | Notes |
|---|---|---|---|
| `schema_version` | integer | yes | Must be `2`. The v2 loader rejects any other value. There is no v1 reader. |
| `model` | object | yes | See §4. |

The loader is the engine's own `load_document` — `gsim_py.load_document` from Python, `loadDocument` from the editor's WebAssembly bundle. It takes the document's JSON text and returns it canonically re-serialised, rejecting a non-v2 `schema_version` with a clear message. There used to be a second loader here, `packages/simulator/src/simulator/compiler/gsim_sch_loader.py`, which read the same format in Python; it is gone (#158), because two readers of one format is how the format acquires two meanings.

---

## 4. Model object

```json
{
  "id": "rc-low-pass",
  "name": "RC Low-Pass Filter",
  "role": "schematic",
  "grid": 10,
  "params": [ ... ],
  "blocks": [ ... ],
  "wires":  [ ... ],
  "lines":  [ ... ],
  "nets":   [ ... ],
  "simulation": { ... },
  "metadata": {}
}
```

| Field | Type | Required | Notes |
|---|---|---|---|
| `id` | string (non-empty) | yes | Stable identifier; used as the simulation ID seed. Must match `^[A-Za-z][A-Za-z0-9_-]*$`. |
| `name` | string (non-empty) | yes | Human-readable display name. |
| `role` | `"schematic" \| "library"` | no | Document role. Absent means `"schematic"`. Top-level model only — meaningless inside a subsystem. See §4.1. |
| `grid` | integer ≥ 1 | yes | Canvas grid pitch in pixels. Does not affect simulation. |
| `params` | Param[] | yes | Model-scoped parameter table. May be empty `[]`. See §5. |
| `blocks` | Block[] | yes | May be empty `[]`. See §6. |
| `wires` | Wire[] | yes | May be empty `[]`. See §7. |
| `lines` | Annotation[] | yes | May be empty `[]`. Freeform canvas annotations. See §12. |
| `nets` | Net[] | yes | User-named nets. May be empty `[]`. See §9. |
| `simulation` | object | yes | Simulation directives. May be `{}` for models that are not directly runnable. See §13. |
| `metadata` | object | yes | Free-form key/value bag. `{}` when unused. Solver/writer must round-trip unknown keys untouched. |
| `bus_types` | BusType[] | no | Bus types declared at document level (gsim-core decision 0011), referenced by name from a `routing.bus_*` block's `bus_type` parameter. Top-level model only. Absent when empty. See §4.2. |

The model object is **also** the shape used recursively inside a subsystem (§11). At the subsystem level only, the optional fields `ports`, `parent_param_aliases` may appear; see §11. Conversely `role` (§4.1) is a **top-level-only** field.

### 4.1 Document role (`role`)

A `.gsim_sch` file is used for more than one purpose. Before `role` there was no structural way to tell a schematic meant to be opened and simulated apart from a file that only exists to be copied out of, so every consumer had to guess from the contents (dangling ports? no `simulation` block? mostly `subckt_defs`?). `role` states the author's intent explicitly.

| Value | Meaning |
|---|---|
| `"schematic"` | A top-level design, meant to be opened, edited, and simulated directly. **Default when `role` is absent.** |
| `"library"` | Reusable content, not a runnable design: a fixed-position pre-wired *stamp* to be copied into a parent schematic, and/or a carrier for reusable definitions (the schema's `subckt_defs` list). |

```json
{
  "schema_version": 2,
  "model": {
    "id": "h-bridge-3phase",
    "name": "3-Phase H-Bridge (stamp)",
    "role": "library",
    "grid": 10,
    "params": [],
    "blocks": [ ... six switches, pre-wired, with dangling boundary ports ... ],
    "wires":  [ ... ],
    "lines":  [],
    "nets":   [],
    "simulation": {},
    "metadata": {}
  }
}
```

**`role` is a hint about intent, not a structural constraint.** It neither adds nor relaxes any rule in §17. A `"library"` document is validated exactly like a `"schematic"` one: the same required fields, the same catalogue and port checks, the same param resolution. In particular `role` does **not** assert that a stamp has dangling ports, and it does not permit a `"schematic"` document to omit them. Every structural rule stays where it is.

What changes is what tooling should *do* with the file:

- A `"library"` document should not be offered for direct simulation. A frontend surfaces it in a library browser rather than as an ordinary schematic tab; a batch runner skips it.
- A `"schematic"` document behaves exactly as it always has. Because the field is optional and defaults to `"schematic"`, every existing `.gsim_sch` file remains valid and unchanged in meaning.

Fields that become advisory under `role: "library"`:

| Field | Behaviour in `"library"` mode |
|---|---|
| `simulation` | **Still allowed and still validated** per §13 and §17.6 — a stamp extracted from a working schematic legitimately carries the analyses it was cut from. But it is advisory: no consumer may auto-run a library document, and `simulation.default_analysis` has no addressee. Authors who want no ambiguity should write `{}`. |
| `nets` (`is_reference`) | A stamp is a fragment, so it commonly declares no reference net. The compiler's heuristic reference selection (§9) is not applied to a library document, because it is never compiled on its own. |
| everything else (`id`, `name`, `grid`, `params`, `blocks`, `wires`, `lines`, `metadata`, `subckt_defs`) | Unchanged. These are the payload. |

Nothing is *ignored on load* — the loader round-trips the whole document either way. "Advisory" here means "no runtime consumer acts on it," never "the writer may drop it."

That is a guarantee the engine makes, not merely an intention, and it was not always kept: until gsim-core 0.6.1 its writer silently discarded `blocks[].subsystem`, `subckt_defs[].body`, `ports` and `parent_param_aliases` — every §11 feature — so a document that went through `save_document` came back missing its subsystems. It carries them now without interpreting them, which is the distinction that matters: **modelling a field and preserving it are separate obligations, and this format requires the second of everything.** `apps/frontend/src/file/engine-agreement.test.ts` holds both writers to it.

**Validation**

- If present, `role` must be exactly `"schematic"` or `"library"`. Any other value is a hard error at load (`Invalid model role`).
- `role` may appear only on the top-level model. A nested `subsystem` model that carries `role` is rejected by the schema as an additional property.
- Absent `role` is not an error and is not rewritten on save; a writer emits `role` only if the loaded document carried it.

---

### 4.2 Bus types (`bus_types`)

A bus type is a named, **ordered** list of members. The three `routing.bus_*` blocks refer to one
by name in their `bus_type` parameter; the engine resolves every bus away before the netlist is
written (gsim-core decision 0011).

```json
"bus_types": [
  { "name": "abc", "members": ["a", "b", "c"], "doc": "three-phase set" }
]
```

| Field | Type | Required | Notes |
|---|---|---|---|
| `name` | string (non-empty) | yes | The name a block's `bus_type` refers to. |
| `members` | string[] | yes | Member names, in declared order, unique and non-blank. The order is part of the type: it fixes the bus creator's input pin order and the canonical form. Selection is always by name. |
| `doc` | string | no | Free text. |

## 5. Parameter table (`params`)

The `params` table is the model-scoped equivalent of SPICE `.PARAM`. Block parameters may reference named parameters by name; values may be expressions.

```json
"params": [
  { "name": "Rload",  "value": 1000,    "unit": "Ohm",   "doc": "Load resistor" },
  { "name": "Vcc",    "value": 5.0,     "unit": "V" },
  { "name": "Rseries","value": "{Rload * 0.1}", "unit": "Ohm" },
  { "name": "Tend",   "value": 5e-3,    "unit": "s" }
]
```

| Field | Type | Required | Notes |
|---|---|---|---|
| `name` | string | yes | Matches `^[A-Za-z_][A-Za-z0-9_]*$`. Unique within the table. Case-sensitive. |
| `value` | number \| expression | yes | Number or expression string (see §5.1). |
| `unit` | string | no | Free-form unit label. Display-only in v2; no unit checking. |
| `doc` | string | no | One-line documentation shown in the parameter editor tooltip. |

### 5.1 Value forms

A param `value` is one of:

| Form | Example | Notes |
|---|---|---|
| Numeric literal | `1000`, `1.5e-6`, `-0.25` | Stored as JSON number. |
| Expression string | `"{Rload * 2}"` | Matches `^\{.+\}$`. Evaluated by the loader (see §5.2). |
| Reference string | `"Rload"` | Matches `^[A-Za-z_][A-Za-z0-9_]*$`. Resolves to another param's value. |
| Array | `[0.0, 0.25, 0.5]`, `[[1,2],[3,4]]` | A structured constant — a lookup table, a vector, a matrix. Numbers, or arrays of them; an object or a `null` inside is not permitted. Not usable where a scalar is required; §20.2b is what it is for. |

A block param (see §6) accepts the same three forms. This makes any value position parameterisable.

### 5.2 Expression evaluation

The loader evaluates expression strings against the resolved `params` table using a restricted Python-like expression grammar:

- Operators: `+ - * /` (and `**` for power), unary `+ -`, grouping `( )`.
- Functions: `sin`, `cos`, `tan`, `exp`, `log`, `log10`, `sqrt`, `abs`, `min`, `max`, `pow`.
- Constants: `pi`, `e`.
- Identifiers resolve to other `params[*].name` entries.

There is **no** support for: attribute access, subscripts, comparisons, conditionals, string ops, function definitions, or bare `__` identifiers.

A `params` table is well-formed iff its dependency graph (param-X references param-Y) is a DAG. The loader topologically resolves; cycles are rejected with a clear error.

### 5.3 Use sites

Param names may appear in:

- Block parameter values: `"params": { "R": "Rload" }` or `"R": "{Rload * 2}"`.
- Initial conditions in `simulation.initial_conditions[*].value`.
- Analysis directives: any numeric field (sweep start/stop, t_end, t_step) accepts an expression or reference.
- Subsystem `parent_param_aliases` (§11.5).

Param names do **not** appear in coordinate fields (`position`, `waypoints`), net names, ids, or visual style fields. Coordinates remain integer literals.

---

## 6. Block object

```json
{
  "id": "r1",
  "type": "physical-electrical.passive.resistor",
  "paradigm": "physical-network",
  "domain": "physical-electrical",
  "fidelity": "ideal",
  "position": [100, 200],
  "rotation": 0,
  "mirror": "none",
  "params": { "R": "Rload" },
  "ic":     { },
  "label":  "R1",
  "subsystem": null
}
```

| Field | Type | Required | Notes |
|---|---|---|---|
| `id` | string (non-empty) | yes | Unique across the model **and all nested subsystems**. Matches `^[A-Za-z][A-Za-z0-9_-]*$`. |
| `type` | string | yes | Dot-separated namespace; see §6.1 and §15. Pattern: `^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$`. |
| `paradigm` | enum | yes | One of `signal-flow`, `physical-network`, `converter`, `hierarchy`, `routing`, `annotation`. See §6.2. |
| `domain` | enum | yes | A port-kind value (see §8). For multi-domain blocks (converters), the **primary** domain. |
| `fidelity` | enum | yes | One of `ideal`, `behavioral`, `spice`, or `n_a`. See §14. Most signal-flow and routing blocks use `n_a`. |
| `position` | `[int, int]` | yes | Canvas grid coordinates. **Floats are rejected.** |
| `rotation` | `0 \| 90 \| 180 \| 270` | yes | Degrees clockwise. |
| `mirror` | `"none" \| "x" \| "y"` | yes | Flip axis, or `"none"`. |
| `params` | object | yes | Type-specific parameter bag. Values may be numeric, expression, or param-reference (§5.1). `{}` when the type has no parameters. |
| `ic` | object | yes | Initial condition bag. `{}` when none. Keys are block-internal state names (e.g. `v`, `i`, `x`). Values follow §5.1. |
| `ratings` | object | no | Datasheet limits written on this component: `i_max`, `i_sat`, `v_max` and the `hold` / `on_violation` / `severity` modifiers, emitted as trailing `key=value` tokens on its element card. A sibling of `params`, not an entry in it: a rating stays true when the model under it changes, and a fidelity switch removes the params the target tier does not declare. Which keys a device accepts is checked by the engine at compile time. Absent when empty. |
| `label` | string | no | Free-form display label. Defaults to `id` when absent. |
| `label_pin` | object | no | Where the author put the block's name and value by hand: `{"side": "top" \| "bottom" \| "left" \| "right", "offset": [dx, dy]}`. `side` is a face after rotation, and the optional `offset` is in canvas units from that face's own place for the text. The editor writes it when a selected block's label is dragged and removes it with **Reset label position**. Its label placer leaves a pinned label alone and still measures it, so a pin that covers a wire counts in `labelCrossings`. Presentation only: never reaches the netlist. Absent when the label is placed automatically. |
| `comment_before` | string \| string[] | no | Authoring comment emitted **above** this block's card(s) in a compiled netlist, one entry per line (a single string may contain newlines). Annotation only: never affects nets, params or validation. Writers emit the array form; absent when empty. |
| `comment_after` | string \| string[] | no | As `comment_before`, emitted **below** the card(s). Independent of it. |
| `subsystem` | Model \| null | no | Only meaningful when `type` is `hierarchy.subsystem.*`. See §11. |

### 6.1 Type namespace

The `type` field uses a structured namespace. The first segment partitions the catalogue; deeper segments refine it.

```
<paradigm-root>.<category>.<kind>[.<variant>]
```

| `paradigm-root` (first segment) | Meaning |
|---|---|
| `signal-flow`         | Causal signal-flow blocks (math, continuous, discrete, logic, lookup, source, sink). |
| `physical-electrical` | Acausal electrical network components (resistor, capacitor, diode, mosfet, …). |
| `physical-translational` | Acausal mechanical-translational network components (mass, spring, damper, …). |
| `physical-rotational` | Acausal mechanical-rotational network components (inertia, spring, damper, …). |
| `physical-thermal`    | Acausal thermal network components (thermal mass, thermal resistance, …). |
| `converter`           | Cross-paradigm or cross-domain converters (signal ↔ physical, electrical ↔ rotational, …). |
| `hierarchy`           | Subsystem container, inport, outport. |
| `routing`             | Goto, From, Mux, Demux, BusCreator, BusSelector. |
| `annotation`          | Block-shaped annotations (rare; most annotations live in `model.lines`). |

The full enumerated catalogue is §15. Adding new types requires updating the block-metadata schema (`packages/schemas/definitions/blocks/block-metadata.schema.json`), not the `.gsim_sch` schema.

### 6.2 `paradigm` field

`paradigm` is **derived** from `type`: it duplicates information already encoded in the first segment of the type. It is stored explicitly so that:

- Loaders and UI code do not need to keep an in-process map from type prefix to paradigm.
- Cross-paradigm wiring rules (§8.3) can be checked without consulting the catalogue.

The loader enforces consistency: `paradigm` must match the type prefix according to the table above. A mismatch is a hard validation error.

### 6.3 `domain` field

`domain` is the **primary port-kind** carried by the block. Examples:

| Block | `paradigm` | `domain` |
|---|---|---|
| `signal-flow.math.gain` | `signal-flow` | `signal` |
| `physical-electrical.passive.resistor` | `physical-network` | `physical-electrical` |
| `converter.signal-to-physical-electrical` | `converter` | `physical-electrical` (output side) |
| `hierarchy.subsystem.atomic` | `hierarchy` | `mixed` |

For blocks with ports of mixed kinds (converters, sensors with conserving in-line ports + a signal output, subsystems), `domain` records the dominant or output-side kind; the per-port `kind` (in the block catalogue, not in `.gsim_sch`) is authoritative.

### 6.4 `fidelity` field

One of `ideal`, `behavioral`, `spice`, or `n_a` (not applicable). See §14 for the full semantics.

`fidelity` may be swapped in place without changing `id`, `position`, `wires`, or surrounding topology — provided the new fidelity's port shape matches the old one. The frontend exposes "Change fidelity" on every block whose catalogue entry declares ≥ 2 tiers.

### 6.5 `ic` (initial conditions)

Per-block ICs replace v1's ad-hoc `IC` param keys (`capacitor.params.IC`, `inductor.params.IC`). The `ic` bag is a flat map from a block-internal state variable name to a value (§5.1).

```json
"ic": { "v": 0.0, "i": 1.5 }
```

Block catalogues declare which state names are accepted; unknown keys are rejected by the loader. ICs may also be set at the model level via `simulation.initial_conditions` (§13.4); when both are present, the model-level entry wins (with a warning).

---

## 7. Wire object

```json
{
  "id": "w1",
  "from": { "block": "v1", "port": "p" },
  "to":   { "block": "r1", "port": "p" },
  "waypoints": [[10, 0], [10, 20]],
  "pinned": false,
  "net":    "vin",
  "kind":   "physical-electrical",
  "label":  null
}
```

| Field | Type | Required | Notes |
|---|---|---|---|
| `id` | string (non-empty) | yes | Unique within the model and all nested subsystems. |
| `from` | Endpoint | yes | Source block+port. See §7.1. |
| `to` | Endpoint | yes | Destination block+port. |
| `waypoints` | `[int,int][]` | yes | Orthogonal polyline control points. **Each waypoint must be integer-valued.** `[]` for straight wires. |
| `pinned` | boolean | yes | Whether the router locks waypoints. `false` for auto-routed wires. |
| `net` | string \| null | yes | Optional user-defined net label (e.g. `"VCC"`). `null` for unlabeled. See §9. |
| `kind` | enum | yes | Port-kind carried by the wire. Loader validates against the endpoint kinds (§8.4). |
| `label` | string \| null | no | Optional inline signal label drawn at the wire midpoint. |

### 7.1 Endpoint

```json
{ "block": "<block_id>", "port": "<port_id>" }
```

`port` matches the port id declared in the block's catalogue entry (e.g. `p`, `n`, `in0`, `out`, `G`, `D`, `S`).

Wires are undirected at the schema level. The compiler treats `from`/`to` symmetrically when building nets for acausal domains. For causal signal-flow wires, `from` is the source (output port), `to` is the sink (input port); this is checked at validation (§17.2).

### 7.2 Waypoints

Waypoints describe the polyline path a wire takes between its endpoints. The router enforces orthogonality: every segment is purely horizontal or purely vertical. The format requires:

- All waypoints are integer pairs.
- Consecutive waypoints (and the endpoints) differ in exactly one axis.
- An empty `waypoints` array means the wire is a straight line between endpoints (which must themselves be orthogonal-aligned, or the router inserts an L-shape at render time).

When `pinned = true`, the router treats the listed waypoints as fixed and routes around block moves by adjusting only the unpinned segments adjacent to the moved endpoint.

### 7.3 Signal-dimension propagation

Signal-flow wires carry typed dimensions (scalar `[1]`, vector `[N]`, matrix `[M, N]`, or higher-rank). Dimensions are **inferred at load time**; they are never persisted in the file (so save/load is byte-stable regardless of inference state).

#### Block port dim signatures

Every signal-flow port declares one of three signatures in the catalogue:

| Signature | Meaning |
|---|---|
| `[N]` (literal) | The port has a fixed dimension. Example: `signal-flow.lookup.table_1d.in` is always `[1]`. |
| `inherit` | The port adopts the dimension of the wire driving it (input) or another port on the same block (output). |
| `from(<port_id>)` | The port adopts the dimension of a sibling port on the same block, possibly transformed (e.g. `from(in) * 2`). |

Example signatures:

| Block | Port signatures |
|---|---|
| `signal-flow.math.gain`               | `in: inherit`, `out: from(in)` |
| `signal-flow.math.sum`                | `in0..inN: inherit, all-equal`, `out: from(in0)` |
| `signal-flow.math.dot_product`        | `in0: [N]`, `in1: [N]`, `out: [1]` |
| `routing.mux`                         | `in0..inN: inherit`, `out: sum(in*)` |
| `routing.demux`                       | `in: [N]`, `out0..outM: partition(in, outputs)` |
| `routing.bus_creator`                 | `in0..inN: inherit`, `out: bus(elements)` |
| `signal-flow.attributes.signal_specification` | `in: inherit`, `out: from(in) constrained to params.dim` |
| `signal-flow.source.constant`         | `out: shape(params.value)` |

#### Inference algorithm

```
1. Seed: every wire's dim ← unknown.
2. Sources push their declared dims forward.
3. Repeat until fixed point:
   a. For each block with all-input dims known, resolve its output dims.
   b. Check that `inherit, all-equal` groups agree; raise DimensionMismatchError on disagreement.
   c. Honour Signal Specification constraints; raise DimensionMismatchError on conflict.
4. Wires reaching fixed point with dim still unknown → DimensionUnresolvedError.
5. Algebraic loops between dim-inheriting blocks → DimensionLoopError (cycle path named).
```

The pass runs once per `load_document` call, after structural validation.

#### Wire `dim` (runtime, not persisted)

After inference, each signal-flow `IR1Connection` carries a `dim: list[int]` field. Acausal wires carry `dim = None`. The IR-1 connection schema (BE-31) is the canonical surface; on-disk wires never store a dim — the inference pass re-derives it on every load.

#### Canvas annotation

When the user enables `View → Signal dimensions`, the canvas renders each signal-flow wire's inferred dim as a small label near the source port (e.g. `[1]`, `[3]`, `[2×3]`). Unresolved wires render as `[?]` with a tooltip pointing at the root-cause block.

#### Acausal wires

Acausal physical wires (`physical-electrical`, `physical-translational`, `physical-rotational`, `physical-thermal`) do not carry a dim — their across and through variables are scalar at each node. The inference pass skips them.

---

## 8. Port-kind catalogue

Every port on every block has a **port-kind**. Wires inherit the kind from their endpoints; cross-kind connections are rejected at wire-draw time (UI) and at load time (schema).

| Kind | Through variable | Across variable | Causality | Notes |
|---|---|---|---|---|
| `signal` | — | scalar / vector / matrix | causal | Default signal-flow port. |
| `signal-bus` | — | named struct of `signal` | causal | Bundled named signals (BusCreator / BusSelector). |
| `function-call` | — | discrete event | event | Function-call subsystem trigger. |
| `physical-electrical` | current (A) | voltage (V) | acausal | Conserving electrical port. |
| `physical-translational` | force (N) | velocity (m/s) | acausal | Conserving mechanical translational port. |
| `physical-rotational` | torque (N·m) | angular velocity (rad/s) | acausal | Conserving mechanical rotational port. |
| `physical-thermal` | heat flow (W) | temperature (K) | acausal | Conserving thermal port. |
| `physical-signal` | — | scalar | causal, physical-valued | Sensor output / actuator input (bridges between acausal network and signal-flow). |
| `mixed` | — | — | — | Subsystem/composite port whose kind is the concatenation of its boundary blocks' kinds. |
| `reserved.physical-magnetic` | mmf (A) | flux (Wb) | acausal | Schema-reserved for v3. No blocks ship in v2. |
| `reserved.physical-hydraulic` | volumetric flow (m³/s) | pressure (Pa) | acausal | Schema-reserved for v3. No blocks ship in v2. |
| `reserved.physical-fluid` | mass flow (kg/s) | pressure (Pa) | acausal | Schema-reserved for v3. No blocks ship in v2. |

### 8.1 Compatibility rules

A wire is valid iff:

1. `from.port.kind == to.port.kind` (modulo `signal-bus` matching by element names), **or**
2. one of the endpoints is a subsystem `mixed` port whose internal binding is the other endpoint's kind, **or**
3. the two endpoints are a `Goto` / `From` pair with the same tag (§10) — kind is then enforced between the Goto's input and the From's output.

`reserved.*` kinds may appear in port catalogues but block instances using them are rejected by the loader in v2.

### 8.2 Direction rules (signal-flow)

For `signal`, `signal-bus`, `function-call`, and `physical-signal` ports:

- A wire must have exactly one output endpoint and at least one input endpoint.
- Fan-out (one output → many inputs) is allowed.
- Fan-in is **forbidden at the schema level**. Convergent conditional signals require a `routing.merge` block.

For acausal `physical-*` ports: no direction; both endpoints participate in the same conservation law. Any block-port combination is allowed if kinds match.

### 8.3 Cross-paradigm boundary

A `signal` wire and a `physical-electrical` wire cannot connect directly. The connection must pass through a `converter.signal-to-physical-electrical` block (or its inverse). Cross-paradigm wires are rejected:

- At wire-draw time by the canvas (immediate red-X feedback).
- At load time by the schema (kinds must match).
- At IR-1 build by the compiler (final defence).

### 8.4 Wire `kind` field

The wire's `kind` field duplicates the kind of its endpoints. It is stored to allow:

- Pure-syntactic schema validation without consulting the block catalogue.
- Display of wire colour by kind without traversing endpoints.

The loader checks that `wire.kind == from.port.kind == to.port.kind` and emits a clear error on mismatch.

---

## 9. Net naming

v1 had no user-defined nets: net names were chosen by the compiler heuristically. v2 fixes this.

```json
"nets": [
  { "name": "VCC",  "kind": "physical-electrical", "scope": "global" },
  { "name": "GND",  "kind": "physical-electrical", "scope": "global", "is_reference": true },
  { "name": "vout", "kind": "physical-electrical", "scope": "local"  }
]
```

| Field | Type | Required | Notes |
|---|---|---|---|
| `name` | string | yes | Net label. Matches `^[A-Za-z_][A-Za-z0-9_]*$`. Unique per scope. |
| `kind` | enum | yes | Port-kind of the net. All wires assigned this net must have matching `kind`. |
| `scope` | enum | yes | `global` (visible across all subsystems) or `local` (current sheet only). |
| `is_reference` | boolean | no | When `true`, this net is the reference node for its kind. Default `false`. There must be exactly one reference net per connected acausal sub-network. |

A wire is assigned to a named net by setting `wire.net = "<net.name>"`. Multiple wires sharing the same `net` are union-found into a single electrical node at compile time. If no `is_reference` net is declared for an acausal sub-network, the compiler selects one heuristically and emits an info-level note (no longer a hard error as in v1).

---

## 10. Goto / From

Named-tag signal routing. Replaces dangling wires for global signals (clocks, enables, references, telemetry).

A `Goto` block is a **signal sink** that broadcasts its input under a tag. A `From` block is a **signal source** that emits the value broadcast under that tag.

```json
{ "id": "g_clk", "type": "routing.goto",
  "paradigm": "routing", "domain": "signal", "fidelity": "n_a",
  "position": [400, 100], "rotation": 0, "mirror": "none",
  "params": { "tag": "CLK", "visibility": "global" },
  "ic": {}
}

{ "id": "f_clk_pid", "type": "routing.from",
  "paradigm": "routing", "domain": "signal", "fidelity": "n_a",
  "position": [80, 240], "rotation": 0, "mirror": "none",
  "params": { "tag": "CLK" },
  "ic": {}
}
```

### 10.1 Tag visibility

| `visibility` | Resolution scope |
|---|---|
| `local` | Only `From` blocks in the **same subsystem** as the `Goto` may bind. |
| `scoped` | The same subsystem and all its descendants. |
| `global` | Any `From` in the entire model file. |

A `Goto` with no `visibility`, or one this table does not list, is `local`. "Subsystem" means the subsystem a block is drawn inside. A `scoped` `Goto` at the top level is therefore visible everywhere, since every block descends from the top. A subcircuit definition's body (§11.7) is its own tag namespace: a `Goto` inside a definition is never seen from the sheet.

A `From` block does not declare a visibility. It binds **the one `Goto`** with its tag, and with its port-kind (§10.2), whose visibility includes the `From`'s position. There is no nearest-wins rule. Two such `Goto`s are an error (`ambiguous-from-tag`) whatever their depths, even when one is in the `From`'s own subsystem and the other reaches down from an outer level. No `Goto` at all is `unresolved-from-tag`. This is how both the compiler (gsim-core's `routing::resolve_scope`) and the editor's `resolveFrom` resolve a `From` (gsim-core#188).

**`local` tags are per level.** The same tag used by a `local` pair at the top level and by another `local` pair inside a subsystem does not collide: each `From` sees only the `Goto` beside it. Only `scoped` and `global` tags reach other levels, and only they can make a `From` ambiguous across levels.

### 10.2 Tag namespace per port-kind

Tags are partitioned by port-kind. The same tag string may exist for `signal` and for `physical-signal` independently; they do not collide. A routing block's port-kind is the `kind` of the first wire touching it (§8.4), or its own `domain` when no wire does; the compiler and the editor's `resolveFrom` read it the same way (#418). Acausal kinds (`physical-electrical`, etc.) **cannot** be routed via Goto/From — those signals must be expressed through named nets (§9).

### 10.3 Validation

- Every `From` must resolve to exactly one `Goto` (§10.1). A `From` with none is `unresolved-from-tag`. A `From` that sees two or more is `ambiguous-from-tag`, by §10.1's rule that the nearest one does not win. Both are hard errors at compile.
- A `Goto` with no matching `From` is a warning, not an error (it may be a stub).
- Goto/From pairs participate in cycle detection at IR-1 build, the same as direct wires.

---

## 11. Subsystems and hierarchy

A subsystem is a block whose `type` starts with `hierarchy.subsystem.` and whose `subsystem` field holds a nested Model object.

A body is a whole model, so it may carry its own declarations. For a **virtual** subsystem (the only variant that compiles, §11.7), the compiler settles each one when it flattens the group (gsim-core#189, #197):

- **`params` are local to the group.** Inside the group, a body parameter shadows a sheet parameter of the same name. Outside it, the parameter does not exist. Nested groups resolve level by level, and the innermost wins. A name a block reads that resolves at no level is `subsystem-bad-param`.
- **`subckt_defs` and `code_build` are hoisted to the sheet.** A definition joins the top-level `subckt_defs[]`. A build step joins `code_build.steps` and keeps the group's plan-level `includes`, `defines`, `flags` and `libs`, so they still apply to exactly the steps they were written beside. A hoisted definition is a sheet definition: its body sees the sheet's parameters, not the group's. A hoisted define whose `from` names a parameter the group shadows is refused, because once hoisted it would read the sheet's value instead.
- **An id clash is an error, never a rename.** A hoisted definition or build step whose id is already taken, by the sheet or by another group, is `subsystem-subckt-def-clash` or `subsystem-code-build-clash`, and the refusal names both owners.
- **`bus_types` are hoisted too.** A virtual subsystem's body may declare `bus_types`. When the group is flattened they are hoisted into the document's one `model.bus_types` table, at any nesting depth. A name declared more than once with the same members in the same order (a `doc` difference is ignored) is one type and is kept once. The same name with different members, or with the same members in another order, is refused with `subsystem-bus-type-clash`, naming both owners. Nothing is renamed.
- `subsystem-unsupported-content` applies only to a body `subckt_defs`, `code_build` or `bus_types` value that is not well-formed.

### 11.1 Subsystem block shape

```json
{
  "id": "ctrl1",
  "type": "hierarchy.subsystem.atomic",
  "paradigm": "hierarchy",
  "domain": "mixed",
  "fidelity": "n_a",
  "position": [200, 100],
  "rotation": 0,
  "mirror": "none",
  "params": {},
  "ic": {},
  "label": "Controller",
  "subsystem": {
    "id": "ctrl1-body",
    "name": "Controller body",
    "grid": 10,
    "params": [],
    "blocks": [ ... including hierarchy.inport / hierarchy.outport ... ],
    "wires":  [ ... ],
    "lines":  [],
    "nets":   [],
    "simulation": {},
    "metadata": {},
    "ports": [
      { "id": "u", "direction": "in",  "kind": "signal", "boundary_block": "in_u" },
      { "id": "y", "direction": "out", "kind": "signal", "boundary_block": "out_y" }
    ],
    "parent_param_aliases": [
      { "child": "Kp", "parent": "Kp_outer" }
    ]
  }
}
```

### 11.2 Subsystem variants

| `type` | Semantics | v2 scope |
|---|---|---|
| `hierarchy.subsystem.atomic`  | Treated as a single execution unit; the solver does not fuse it with siblings. | ✓ implemented |
| `hierarchy.subsystem.virtual` | Pure grouping; flattened away at IR-1 build with no semantic effect. | ✓ implemented |
| `hierarchy.subsystem.enabled` | Executes only while its enable port is true. Carries one extra port `enable` (kind `signal`, dim `[1]`). | ✓ implemented |
| `hierarchy.subsystem.triggered` | Executes on rising / falling / either edge of its trigger port. Carries one extra port `trigger` (kind `signal`, dim `[1]`). Edge selected by `params.trigger_kind` ∈ `rising` \| `falling` \| `either`. | ✓ implemented |
| `hierarchy.subsystem.iterator` | Loops N times per parent step (`for-iterator`). | ⊘ schema-reserved; rejected by loader in v2 (requires the discrete-event scheduler — v3). |

Function-call subsystems (event-driven, fired by an upstream `signal-flow.event.function_call_generator`) are **not** in v2 scope. The `function-call` port kind is reserved (§8) but no block instantiates it in v2.

### 11.3 Boundary ports

A subsystem's external ports are declared in `subsystem.ports[]`. Each entry **must** correspond to a `hierarchy.inport` or `hierarchy.outport` block inside `subsystem.blocks`, linked by `boundary_block`.

| Field | Type | Required | Notes |
|---|---|---|---|
| `id` | string | yes | Port id used by wires drawn to the subsystem block. |
| `direction` | `"in" \| "out"` | yes | Direction as seen from the parent. |
| `kind` | port-kind enum | yes | Port-kind. May be any of §8. |
| `boundary_block` | string | yes | Id of the matching `hierarchy.inport` / `hierarchy.outport` block inside the nested model. |

### 11.4 Identifier uniqueness

Block and wire ids must be unique **across the entire file** (parent model + all nested subsystems, recursively). This makes IR-1 references unambiguous without a path prefix.

A practical convention (not enforced): id prefix matches the enclosing subsystem id (e.g. `ctrl1/pid1` becomes `ctrl1_pid1`).

### 11.5 Parameter aliasing

`subsystem.parent_param_aliases[]` binds a child param to a parent param:

```json
"parent_param_aliases": [
  { "child": "Kp", "parent": "Kp_outer" }
]
```

This makes the value of the parent's `Kp_outer` flow in as the child's `Kp` whenever a block inside the subsystem references `Kp`. Aliases are resolved before the body's own `params` (§11) and before block-level expression evaluation. `parent` is read in the enclosing scope: the sheet's parameters for a top-level group, the outer group's for a nested one.

Two refusals belong to aliases:

- an alias and a body parameter with one name, in one group, is `subsystem-param-clash`;
- a `parent` that names nothing in the enclosing scope is `subsystem-bad-param`.

### 11.6 Breadcrumb navigation

The frontend renders a breadcrumb bar showing the current edit path (e.g. `RC Plant / Controller / PID Inner`). Each crumb is a click target that opens the corresponding nested model in the canvas. There is no implicit recompile when descending or ascending; the file is the single source of truth and is patched in place.

### 11.7 Subcircuit definitions (`subckt_defs`) and composite components

A **virtual subsystem** (§11.1, what Ctrl+G makes) is a grouping: since gsim-core#191 the compiler flattens it back into the sheet before anything else runs, splicing each declared port through to the wires on its boundary block, so it compiles and emits no card of its own. Since gsim-core#189 the flattening also carries the group's own declarations: its `params` and `parent_param_aliases` (resolved in the group's scope, §11 and §11.5), and its `subckt_defs`, `code_build` and `bus_types` (hoisted to the sheet, §11). The other `hierarchy.subsystem.*` variants are still refused with `unknown-type`. A **subcircuit definition** is the hierarchy that is *instantiated*. It emits `.SUBCKT`/`X` cards, it is defined once and instantiated many times, and since gsim-core 0.10.0 it can offer its inner devices' values as parameters of its own — which is what makes it a *component* rather than a group of devices.

A definition lives in the top-level `subckt_defs[]`, never on a block:

```json
"subckt_defs": [
  {
    "id": "rreal",
    "name": "RREAL",
    "ports": [
      { "id": "p", "kind": "physical-electrical" },
      { "id": "n", "kind": "physical-electrical" }
    ],
    "promoted": [
      { "name": "R", "block": "R1", "param": "R" },
      { "name": "L", "block": "L1", "param": "L" },
      { "name": "C", "block": "C1", "param": "C" }
    ],
    "blocks": [ /* the body: ordinary blocks, plus one spice-subckt.boundary */ ],
    "wires": [ /* the body's wires, including those to the boundary */ ],
    "body": ""
  }
]
```

| field | type | required | meaning |
|---|---|---|---|
| `id` | string | yes | Document-internal identity, `^[A-Za-z][A-Za-z0-9_-]*$`. A block instantiates it through `subckt_ref`. |
| `name` | string | yes | The `.SUBCKT` card's own name. May differ from `id`. |
| `ports` | SubcktPort[] | yes | The terminals, **positional**: declaration order is the `.SUBCKT` pin order and therefore the order an `X` card's connections are read in. |
| `params` | ParamEntry[] | no | Formal parameters with defaults, emitted after the ports on the `.SUBCKT` card. |
| `promoted` | PromotedParam[] | no | Inner values offered as this definition's own parameters — see below. |
| `blocks` / `wires` | Block[] / Wire[] | no | The `.gsim_sch`-native body. A definition with neither is an external subcircuit: legitimate, and not openable, because there is nothing to draw. |
| `instances` | SubcktInstance[] | no | Definitions this one instantiates, for nesting. |
| `body` | string | yes | Raw SPICE text, for a definition that has no structured body. Empty when `blocks`/`wires` carry it. |

#### A grouped subsystem and a composite, on the canvas

Until gsim-core#191 the two differed in the way that matters most: a composite compiled and a
grouped subsystem did not, and nothing on the canvas said so (#358). That difference is gone. Both
now compile, so the canvas does **not** mark either one as suspect. What still differs is what the
compile does with them, and that is a modelling choice rather than an error:

| | grouped subsystem (`hierarchy.subsystem.virtual`) | composite (`spice-subckt.instance`) |
|---|---|---|
| body lives in | the block itself, `block.subsystem` | `subckt_defs[]`, shared by every instance |
| compiles to | nothing of its own: its contents are inlined into the sheet | one `.SUBCKT` card, and one `X` card per instance |
| ports drawn from | `subsystem.ports[]`: inports left, outports right | the definition's `ports[]`: acausal left/right, causal along the bottom |
| parameters | the body's own `params`, local to the group, and `parent_param_aliases` (§11, §11.5; gsim-core#189) | promoted inner values, one set per instance |
| drawn as | a plain box with its `label` inside, like any block | a box captioned "subcircuit" and the definition's name, over a ghosted preview of the body |

So they already look different, and should: the composite's caption and preview say "this is
one definition, placed N times", which is true of it and false of a group. A grouped subsystem
is drawn as an ordinary block because, once compiled, it *is* its contents. Its body's ports are
synthesised per instance in `canvas/subsystem-metadata.ts`, the same way a composite's are in
`canvas/subckt-metadata.ts`, because the catalogue entry for the type declares none.

#### The boundary block

A body contains one block of type `spice-subckt.boundary`, standing for the definition's own edge. Wires inside the body connect to it, and its ports are the definition's declared `ports`. It is not a component: it has no catalogue entry, emits no card, and is drawn as a terminal strip rather than as a part.

#### Promotion

Each `promoted[]` entry links **an outer name** to **one inner device's parameter**:

```json
{ "name": "R", "block": "R1", "param": "R" }
```

- `name` must be writable as a netlist parameter name (`^[A-Za-z_][A-Za-z0-9_]*$`), because the solver substitutes identifiers of that shape inside `{...}` and `'...'`;
- **no default is stored.** The default is the inner device's own current value — the value a user sees when they open the composite. A second default kept here would be a different answer to the same question, and nothing would keep the two in step.

At compile time `gsim-core` rewrites a promoted definition into an ordinary parameterised one: the formal is appended to `params` with the inner value as its default, and the inner device's parameter becomes `{<name>}`. Everything downstream — the `.SUBCKT` card's formal list, an instance's `name=value` tail, §5 substitution, and the solver's own binding — then applies unchanged.

A promotion that cannot be honoured is **refused**, never dropped (`bad-promotion`): a block that is not in the body, a parameter the block does not have, two promotions claiming one outer name, a promotion colliding with a declared formal, two outer names driving one inner value, or a promotion over a value that is already a `{...}` expression. The reason is the one this format gives everywhere: a field a user sets that changes nothing is worse than a field that is not offered.

#### What is per-instance, and what is not

An instance's `params` are its own: two instances of one definition carry two sets of values, and that is the whole point of promotion. **The body is shared.** Editing inside one instance edits the definition, so every instance of it changes — which the editor says in the breadcrumb when more than one exists.

---

## 12. Annotations (`lines`)

Annotations are non-semantic, purely visual canvas elements: text labels, freeform lines, rectangles, ellipses. They do not participate in the netlist or the IR.

```json
"lines": [
  {
    "id": "anno-text-1",
    "kind": "text",
    "position": [200, 50],
    "size": [180, 24],
    "rotation": 0,
    "text": "Filter stage 1",
    "style": { "color": "#333", "font_size": 12, "bold": false, "italic": false }
  },
  {
    "id": "anno-poly-1",
    "kind": "polyline",
    "points": [[0, 0], [100, 0], [100, 50]],
    "style": { "color": "#666", "stroke_width": 1, "stroke_style": "solid", "arrow_end": "none" }
  },
  {
    "id": "anno-rect-1",
    "kind": "rectangle",
    "position": [10, 10],
    "size": [400, 200],
    "style": { "color": "#aaa", "fill": "none", "stroke_width": 1, "stroke_style": "dashed" }
  },
  {
    "id": "anno-ellipse-1",
    "kind": "ellipse",
    "position": [100, 100],
    "size": [80, 40],
    "style": { "color": "#a00", "fill": "#fee", "stroke_width": 2, "stroke_style": "solid" }
  }
]
```

| `kind` | Required geometry | Notes |
|---|---|---|
| `text`      | `position`, `size`        | Optional `text` content. Empty string is allowed. |
| `polyline`  | `points` (≥ 2 int pairs)  | Open polyline; styled with `arrow_end`. |
| `rectangle` | `position`, `size`        | Axis-aligned. |
| `ellipse`   | `position`, `size`        | Axis-aligned bounding box. |

All numeric geometry is integer-valued. Annotations have no `paradigm`, `domain`, or `fidelity` fields — they are pure UI artefacts.

---

## 13. Simulation directives (`simulation`)

The `simulation` block holds everything needed to run the model. A single file may declare multiple analyses (e.g. an `OP` followed by a `TRAN`).

```json
"simulation": {
  "default_analysis": "tr1",
  "analyses": [
    { "id": "op1", "type": "OP" },
    { "id": "tr1", "type": "TRAN",
      "t_start": 0, "t_end": "Tend", "t_step": 1e-6,
      "uic": false },
    { "id": "ac1", "type": "AC",
      "sweep": "DEC", "n_points": 100,
      "f_start": 1, "f_end": 1e6 },
    { "id": "dc1", "type": "DC",
      "source": "v1", "start": 0, "stop": 5, "step": 0.1 },
    { "id": "tr_sweep", "type": "TRAN",
      "t_end": "Tend", "t_step": 1e-6,
      "sweeps": [
        { "param": "Rload", "values": [100, 1000, 10000] }
      ] }
  ],
  "solver": {
    "abstol": 1e-12,
    "reltol": 1e-3,
    "vntol":  1e-6,
    "method": "trap",
    "method_options": {}
  },
  "initial_conditions": [
    { "kind": "node",  "name": "vout",                "value": 0.0 },
    { "kind": "block", "block": "c1", "var": "v",     "value": 0.0 }
  ],
  "output": {
    "save_all_nodes": true,
    "save_currents": ["v1"],
    "save_block_states": []
  }
}
```

### 13.1 Analyses

Every analysis has at minimum:

| Field | Type | Required | Notes |
|---|---|---|---|
| `id` | string | yes | Unique within the `analyses` list. Used to address the result set. |
| `type` | enum | yes | One of `OP`, `TRAN`, `AC`, `DC`, `NOISE`, `TF`. v2 supports `OP`, `TRAN`, `AC`, `DC`. `NOISE` and `TF` are reserved. general-simulator runs `TRAN` and `OP` only; the editor offers those two, and keeps any other analysis a file holds, with a note that it does not run (#494). |

Per-type required fields:

| `type` | Required fields |
|---|---|
| `OP`   | — |
| `TRAN` | `t_end`, `t_step`. Optional: `t_start` (default 0), `uic` (default `false`). general-simulator always starts from the deck's initial conditions and reads no `uic`, so the editor no longer offers it, and a sheet carrying `uic: true` opens with a note that it is ignored (#494). |
| `AC`   | `sweep` (`LIN`/`DEC`/`OCT`), `n_points`, `f_start`, `f_end`. |
| `DC`   | `source` (block id), `start`, `stop`, `step`. |

All numeric fields accept expressions and param references per §5.1.

### 13.2 Sweeps

Any analysis may carry a `sweeps` list. Each sweep is one of:

| Form | Fields |
|---|---|
| Parameter sweep | `{ "param": "<name>", "values": [num, ...] }` |
| Linear range    | `{ "param": "<name>", "lin": { "start": ..., "stop": ..., "n": ... } }` |
| Decade range    | `{ "param": "<name>", "dec": { "start": ..., "stop": ..., "n_per_decade": ... } }` |

Multiple sweeps in one analysis produce a Cartesian product. Sweep parameters must exist in `model.params`.

### 13.3 Solver options

```json
"solver": {
  "abstol":  1e-12,
  "reltol":  1e-3,
  "vntol":   1e-6,
  "method":  "trap",
  "method_options": { ... backend-specific ... }
}
```

`method` is one of `trap`, `gear`, `bdf`, `radau`, `rk45`, `rk23`.

**No run reads this block today** (#493). general-simulator has a fixed integrator and no method choice, and the editor runs it with a fixed step (`--dt`, the analysis's `t_step`), where tolerances do not apply. The format keeps the block so files round-trip, but the editor no longer offers it, and a sheet that carries values here opens with a note that they are ignored.

`method_options` is a free-form bag passed verbatim to the backend; round-trip-stable.

### 13.4 Initial conditions

`initial_conditions[]` accepts two shapes:

| `kind` | Fields | Resolves to |
|---|---|---|
| `node`  | `name`, `value` | Initial value on a named net (§9). |
| `block` | `block`, `var`, `value` | Per-block state IC (same key as block-level `ic`). |

When a state has both a block-level `ic` entry and a model-level `initial_conditions` entry, the model-level entry wins; the loader emits a warning.

### 13.5 Output selection

`output.save_all_nodes` (default `true`): when true, every named net's across-variable is saved. When false, only nets listed in `output.save_nodes` are saved.

`output.save_currents` (default `[]`): list of block ids whose through-variable is saved.

`output.save_block_states` (default `[]`): list of block ids whose internal states are saved.

### 13.6 Empty simulation block

A model with `simulation = {}` is **not directly runnable** — it is a library model or a subsystem definition. The IR-1 build still succeeds; only the analysis launcher rejects it.

### 13.7 Measurements

`measurements[]` lists the measurements a run makes, in order. Each entry has a `name` and a `type`; its other fields are general-simulator's own, under the engine's names, so an entry is its card written out (gsim-core#264):

```json
"measurements": [
  { "name": "Vout_rms", "type": "rms",  "out": "V(n_c1_p)", "from": 0.02, "to": 0.04 },
  { "name": "Iin",      "type": "four", "out": "I(vac)",    "fundamental": 50, "harmonics": 9 }
]
```

compiles to

```
Vout_rms kind=measure type=rms out=V(n_c1_p) from=0.02 to=0.04
Iin kind=measure type=four out=I(vac) fundamental=50 harmonics=9
```

after the circuit, and the run writes each result to its `.log` under the entry's name.

| Field | Type | Required | Notes |
|---|---|---|---|
| `name` | string | yes | One token: a letter, then letters, digits or `_`. Unique within the list. It is the card's name and the result's key in the `.log`. |
| `type` | enum | yes | One of `max`, `min`, `max_at`, `min_at`, `pp`, `avg`, `rms`, `integ`, `deriv`, `find`, `when`, `trig_targ`, `freq`, `on_time`, `off_time`, `four`, `err1`, `err2`, `error`. THD is `four`'s `NAME_thd_percent` result. |
| any other | number or string | per type | A field of the type: a number, a whole number, a signal (`V(<net>)`, `I(<device>)`, or a signal block's output), an occurrence (a positive whole number or `"last"`), or one of a choice. |

The schema checks only this shape. Which fields each type takes, their forms, which are required and which exclude each other are published by gsim-core's `capabilities().measurements`, and the compiler refuses a bad entry as `bad-measurement`, or a signal the deck does not produce as `unknown-measured-signal`, before the engine runs. Values are plain numbers: a measurement does not read sheet parameters or expressions.

### 13.8 Rules

`rules[]` lists run-time rules, in order. Each entry has a `name` and a `type`, and its other fields are general-simulator's own, under the engine's names. An entry is its card written out (gsim-core#280):

```json
"rules": [
  { "name": "vout_high", "type": "above", "target": "V(n_c1_p)", "max": 52, "severity": "error", "action": "stop" }
]
```

compiles to

```
vout_high kind=rule type=above action=stop max=52 severity=error target=V(n_c1_p)
```

after the circuit and the measurements: the name, `kind=rule`, `type`, then the other fields in key order. The run writes what fires to its event stream (`<deck>.events.jsonl` and `.txt`).

| Field | Type | Required | Notes |
|---|---|---|---|
| `name` | string | yes | One token: a letter, then letters, digits or `_`. Unique within the list, compared without case. |
| `type` | enum | yes | One of `above`, `below`, `outside`, `inside`, `forbidden_state`, `required_path`, `switch_timing`, `rate_of_change`, `body_diode`, `commutation_order`, `per_period`, `efficiency`, `zvs`, `loss_closure`. |
| any other | token or list | per type | The key is a field name: lower case letters, digits and `_`, and never `kind`. The value is one card token: a number, a string with no spaces or `=`, `true` or `false`, or a non-empty list of numbers and strings, written comma-joined (`switches=S1,S2`). |

The schema checks only this shape. gsim-core refuses a bad entry as `bad-rule`, including a bound rule (`above`, `below`, `outside`, `inside`) whose `target` the deck does not produce. general-simulator checks the rest of each type's grammar and names the rule and the field when it refuses one. The capabilities manifest lists the types as `rule_types`.

---

## 14. Fidelity tiers

The same physical concept exists at three fidelity tiers. The block catalogue declares which tiers exist for a given type; the user picks one via the `fidelity` field.

| Tier | Code | Equations | Solver cost | Typical use |
|---|---|---|---|---|
| Tier-1 | `ideal`      | Linear or simplest smooth model. No saturation, no junction physics, no temperature coefficients. | Lowest. Guaranteed convergence. | First-pass topology exploration; control-loop tuning. |
| Tier-2 | `behavioral` | Physics-based smooth model with named characteristic parameters (e.g. Vth, Cox, B-H curve). | Moderate. Smooth-by-design. | Realistic device behaviour without SPICE-level parameter extraction. |
| Tier-3 | `spice`      | Full SPICE-parameterised model (`.MODEL` card + level/version). | Highest. May require event detection. | Datasheet-level fidelity; production verification. |

| Value | Meaning |
|---|---|
| `n_a` | The block has no fidelity gradient (e.g. signal-flow blocks, hierarchy blocks, routing blocks). Stored literally so loaders never need to special-case missing tiers. |

### 14.1 Fidelity-swap contract

The frontend exposes a "Change fidelity" action on every block whose catalogue declares ≥ 2 tiers. The swap:

1. Replaces `fidelity` in place.
2. Validates the new tier's port shape matches the old tier's port shape — same port ids, same kinds, same directions.
3. If the new tier has parameters the old one did not, they are seeded with defaults from the catalogue.
4. If the old tier had parameters the new one does not, they are dropped (and the loss is reversible until the next save).

Swapping fidelity **never** edits wires, neighbour blocks, or hierarchy.

### 14.2 Smooth-models invariant

Per AGENTS.md invariant §3, equation templates must be smooth/continuous within each fidelity tier. The `ideal` tier is always smooth. The `behavioral` tier must be smooth within each operating region (event-detected switches are permitted at the IR-1 → IR-2 boundary, not in the equations themselves). The `spice` tier inherits whatever the imported `.MODEL` card declares — solver-side event handling deals with non-smooth pieces.

---

## 15. Block type catalogue

The block-metadata schema (`packages/schemas/definitions/blocks/block-metadata.schema.json`) is the authoritative catalogue. This section enumerates v2 entries by paradigm.

### 15.1 Signal-flow blocks

All signal-flow blocks have `paradigm = signal-flow`, `domain = signal` (unless noted), `fidelity = n_a`.

#### Sources

| Type | Ports | Key params |
|---|---|---|
| `signal-flow.source.constant`             | `out` | `value` |
| `signal-flow.source.step`                 | `out` | `before`, `after`, `t_step` |
| `signal-flow.source.ramp`                 | `out` | `slope`, `t_start`, `x0` |
| `signal-flow.source.sine`                 | `out` | `amplitude`, `frequency`, `phase`, `bias`, `sample_time` |
| `signal-flow.source.pulse`                | `out` | `amplitude`, `period`, `pulse_width`, `phase_delay` |
| `signal-flow.source.chirp`                | `out` | `f_start`, `f_end`, `t_end`, `phase` |
| `signal-flow.source.random_normal`        | `out` | `mean`, `variance`, `seed`, `sample_time` |
| `signal-flow.source.random_uniform`       | `out` | `lo`, `hi`, `seed`, `sample_time` |
| `signal-flow.source.band_limited_noise`   | `out` | `cov`, `sample_time`, `seed` |
| `signal-flow.source.clock`                | `out` | `display_decimation` |
| `signal-flow.source.digital_clock`        | `out` | `sample_time` |
| `signal-flow.source.from_workspace`       | `out` | `variable_name`, `sample_time`, `interpolate` |
| `signal-flow.source.from_file`            | `out` | `path`, `column`, `sample_time` |
| `signal-flow.source.repeating_sequence`   | `out` | `t`, `y` |

#### Math

| Type | Ports | Key params |
|---|---|---|
| `signal-flow.math.gain`         | `in`, `out` | `k`, `mode` (`element`/`matrix-pre`/`matrix-post`) |
| `signal-flow.math.sum`          | `in0..inN`, `out` | `signs` (e.g. `"+-+"`), `icon_shape` |
| `signal-flow.math.product`      | `in0..inN`, `out` | `signs` (e.g. `"**/"`) |
| `signal-flow.math.divide`       | `in0`, `in1`, `out` | — |
| `signal-flow.math.subtract`     | `in0`, `in1`, `out` | — |
| `signal-flow.math.abs`          | `in`, `out` | — |
| `signal-flow.math.sign`         | `in`, `out` | — |
| `signal-flow.math.unary_minus`  | `in`, `out` | — |
| `signal-flow.math.bias`         | `in`, `out` | `bias` |
| `signal-flow.math.dot_product`  | `in0`, `in1`, `out` | — |
| `signal-flow.math.math_function`| `in`, (`in2`), `out` | `operator` (`exp`, `log`, `log10`, `pow`, `sqrt`, ...) |
| `signal-flow.math.trig`         | `in`, (`in2`), `out` | `operator` (`sin`, `cos`, ..., `atan2`) |
| `signal-flow.math.rounding`     | `in`, `out` | `operator` (`floor`, `ceil`, `round`, `fix`) |
| `signal-flow.math.minmax`       | `in0..inN`, `out` | `function` (`min`/`max`) |
| `signal-flow.math.polynomial`   | `in`, `out` | `coef` |
| `signal-flow.math.reshape`      | `in`, `out` | `output_dims` |

#### Continuous

| Type | Ports | Key params |
|---|---|---|
| `signal-flow.continuous.integrator`         | `in`, `out` | `ic`, `lo`, `hi`, `external_reset` |
| `signal-flow.continuous.integrator_2nd`     | `in`, `out`, `out_x` | `ic`, `ic_dx` |
| `signal-flow.continuous.derivative`         | `in`, `out` | — |
| `signal-flow.continuous.transfer_function`  | `in`, `out` | `num`, `den` |
| `signal-flow.continuous.state_space`        | `in`, `out` | `A`, `B`, `C`, `D`, `ic` |
| `signal-flow.continuous.zero_pole`          | `in`, `out` | `zeros`, `poles`, `gain` |
| `signal-flow.continuous.transport_delay`    | `in`, `out` | `delay`, `initial_output` |
| `signal-flow.continuous.pid`                | `in`, `out` | `kp`, `ki`, `kd`, `n`, `form` (`parallel`/`ideal`), `anti_windup` |
| `signal-flow.continuous.pid_2dof`           | `r`, `y`, `out` | `kp`, `ki`, `kd`, `b`, `c`, `n` |

#### Discrete

| Type | Ports | Key params |
|---|---|---|
| `signal-flow.discrete.unit_delay`           | `in`, `out` | `ic`, `sample_time` |
| `signal-flow.discrete.delay`                | `in`, `out` | `length`, `ic`, `sample_time` |
| `signal-flow.discrete.zoh`                  | `in`, `out` | `sample_time` |
| `signal-flow.discrete.fir`                  | `in`, `out` | `coefficients`, `sample_time` |
| `signal-flow.discrete.iir`                  | `in`, `out` | `num`, `den`, `sample_time` |
| `signal-flow.discrete.integrator`           | `in`, `out` | `method` (`forward`/`backward`/`trapezoidal`), `ic`, `sample_time` |
| `signal-flow.discrete.transfer_function`    | `in`, `out` | `num`, `den`, `sample_time` |
| `signal-flow.discrete.state_space`          | `in`, `out` | `A`, `B`, `C`, `D`, `ic`, `sample_time` |
| `signal-flow.discrete.zero_pole`            | `in`, `out` | `zeros`, `poles`, `gain`, `sample_time` |
| `signal-flow.discrete.pid`                  | `in`, `out` | `kp`, `ki`, `kd`, `n`, `integrator_method`, `sample_time` |
| `signal-flow.discrete.difference`           | `in`, `out` | `sample_time` |

#### Discontinuity

| Type | Ports | Key params |
|---|---|---|
| `signal-flow.discontinuity.saturation`      | `in`, `out` | `lo`, `hi` |
| `signal-flow.discontinuity.dead_zone`       | `in`, `out` | `lo`, `hi` |
| `signal-flow.discontinuity.rate_limiter`    | `in`, `out` | `rising`, `falling` |
| `signal-flow.discontinuity.relay`           | `in`, `out` | `on_switch`, `off_switch`, `on_out`, `off_out` |
| `signal-flow.discontinuity.quantizer`       | `in`, `out` | `step` |
| `signal-flow.discontinuity.backlash`        | `in`, `out` | `width`, `initial_output` |
| `signal-flow.discontinuity.hit_crossing`    | `in`, `out` | `offset`, `direction` |
| `signal-flow.discontinuity.pwm`             | `in`, `out` | `frequency` |

#### Logic and comparison

| Type | Ports | Key params |
|---|---|---|
| `signal-flow.logic.logical_op`              | `in0..inN`, `out` | `operator` (`and`/`or`/`not`/`xor`/`nand`/`nor`) |
| `signal-flow.logic.relational_op`           | `in0`, `in1`, `out` | `operator` (`==`, `!=`, `<`, `<=`, `>`, `>=`) |
| `signal-flow.logic.compare_to_constant`     | `in`, `out` | `operator`, `value` |
| `signal-flow.logic.compare_to_zero`         | `in`, `out` | `operator` |
| `signal-flow.logic.bitwise_op`              | `in0..inN`, `out` | `operator` |
| `signal-flow.logic.bit_set`                 | `in`, `out` | `bit_index` |
| `signal-flow.logic.bit_clear`               | `in`, `out` | `bit_index` |
| `signal-flow.logic.interval_test`           | `in`, `out` | `lo`, `hi`, `closed_left`, `closed_right` |
| `signal-flow.logic.detect_change`           | `in`, `out` | — |
| `signal-flow.logic.detect_rise_positive`    | `in`, `out` | — |
| `signal-flow.logic.detect_fall_negative`    | `in`, `out` | — |

#### Lookup

| Type | Ports | Key params |
|---|---|---|
| `signal-flow.lookup.table_1d`               | `in`, `out` | `x`, `y`, `interpolation` (`linear`/`cubic`/`nearest`) |
| `signal-flow.lookup.table_2d`               | `in0`, `in1`, `out` | `x`, `y`, `z`, `interpolation` |
| `signal-flow.lookup.table_nd`               | `in0..inN`, `out` | `axes`, `values`, `interpolation` |
| `signal-flow.lookup.prelookup`              | `in`, `out` | `breakpoints` |

#### Sinks

| Type | Ports | Key params |
|---|---|---|
| `signal-flow.sink.scope`                    | `in0..inN` | — |
| `signal-flow.sink.display`                  | `in` | `decimals` |
| `signal-flow.sink.to_workspace`             | `in` | `variable_name`, `sample_time`, `max_data_points` |
| `signal-flow.sink.to_file`                  | `in` | `path`, `sample_time` |
| `signal-flow.sink.xy_graph`                 | `in0`, `in1` | `x_lim`, `y_lim` |
| `signal-flow.sink.terminator`               | `in` | — |
| `signal-flow.sink.stop_simulation`          | `in` | — |

#### Signal attributes

These blocks constrain or annotate the signal on a wire without changing its value. They participate in dimension inference (§7.3) and are how the user pins down a wire's shape.

| Type | Ports | Key params |
|---|---|---|
| `signal-flow.attributes.ic`                  | `in`, `out` | `value` (the initial value the wire takes at t=0; passthrough otherwise) |
| `signal-flow.attributes.signal_specification`| `in`, `out` | `dim` (required shape, e.g. `[3]` or `[2,3]`), `complexity` (`real`/`complex`) |
| `signal-flow.attributes.unit_conversion`     | `in`, `out` | `from_unit`, `to_unit` (free-form unit strings; numeric scale applied) |
| `signal-flow.attributes.probe`               | `in`, `width_out`, `dim_out`, `complexity_out` | — (read-only attribute readout; outputs are scalars describing the input wire) |

`signal-flow.attributes.data_type_conversion` and `signal-flow.attributes.rate_transition` are **deferred to v3** — they only become meaningful once non-`double` data types and multi-rate scheduling ship (§18).

### 15.2 Physical-electrical blocks

All have `paradigm = physical-network`, `domain = physical-electrical`.

#### Passive (tiers: `ideal`, `behavioral`, `spice`)

| Type | Ports | Key params (ideal) |
|---|---|---|
| `physical-electrical.passive.resistor`        | `p`, `n` | `R` |
| `physical-electrical.passive.capacitor`       | `p`, `n` | `C` |
| `physical-electrical.passive.inductor`        | `p`, `n` | `L` |
| `physical-electrical.passive.mutual_inductor` | `p1`, `n1`, `p2`, `n2` | `L1`, `L2`, `k` |
| `physical-electrical.passive.transformer`     | `p1`, `n1`, `p2`, `n2` | `n` (turns ratio) |
| `physical-electrical.passive.memristor`       | `p`, `n` | (fidelity-dependent) |
| `physical-electrical.passive.gyrator`         | `p1`, `n1`, `p2`, `n2` | `g` |

`behavioral` and `spice` tiers add named-physics or `.MODEL` parameters per the catalogue.

#### Sources

| Type | Ports | Key params |
|---|---|---|
| `physical-electrical.source.voltage_dc`      | `p`, `n` | `V` |
| `physical-electrical.source.current_dc`      | `p`, `n` | `I` |
| `physical-electrical.source.voltage_ac`      | `p`, `n` | `amplitude`, `frequency`, `phase`, `bias` |
| `physical-electrical.source.current_ac`      | `p`, `n` | `amplitude`, `frequency`, `phase`, `bias` |
| `physical-electrical.source.voltage_pulse`   | `p`, `n` | `v_lo`, `v_hi`, `t_delay`, `t_rise`, `t_fall`, `t_on`, `period` |
| `physical-electrical.source.voltage_pwl`     | `p`, `n` | `t`, `v` |
| `physical-electrical.source.vcvs`            | `p_out`, `n_out`, `p_ctl`, `n_ctl` | `gain` |
| `physical-electrical.source.vccs`            | `p_out`, `n_out`, `p_ctl`, `n_ctl` | `gm` |
| `physical-electrical.source.ccvs`            | `p_out`, `n_out`, `p_ctl`, `n_ctl` | `transresistance` |
| `physical-electrical.source.cccs`            | `p_out`, `n_out`, `p_ctl`, `n_ctl` | `gain` |
| `physical-electrical.source.controlled_voltage` | `p`, `n`, `ctl` | — (driven by `physical-signal` input) |
| `physical-electrical.source.controlled_current` | `p`, `n`, `ctl` | — |

#### Semiconductors (tiers: `ideal`, `behavioral`, `spice`)

| Type | Ports |
|---|---|
| `physical-electrical.semiconductor.diode`        | `p`, `n` |
| `physical-electrical.semiconductor.led`          | `p`, `n` |
| `physical-electrical.semiconductor.photodiode`   | `p`, `n`, `light` |
| `physical-electrical.semiconductor.zener`        | `p`, `n` |
| `physical-electrical.semiconductor.bjt_npn`      | `B`, `C`, `E` |
| `physical-electrical.semiconductor.bjt_pnp`      | `B`, `C`, `E` |
| `physical-electrical.semiconductor.mosfet_n`     | `G`, `D`, `S`, `B` (B optional in `ideal`) |
| `physical-electrical.semiconductor.mosfet_p`     | `G`, `D`, `S`, `B` |
| `physical-electrical.semiconductor.igbt_n`       | `G`, `C`, `E` |
| `physical-electrical.semiconductor.thyristor`    | `G`, `A`, `K` |

#### Switches and op-amps (tiers: `ideal`, `behavioral`)

| Type | Ports | Key params |
|---|---|---|
| `physical-electrical.switch.voltage_controlled` | `p`, `n`, `p_ctl`, `n_ctl` | `v_on`, `v_off`, `r_on`, `r_off` |
| `physical-electrical.switch.current_controlled` | `p`, `n`, `p_ctl`, `n_ctl` | `i_on`, `i_off`, `r_on`, `r_off` |
| `physical-electrical.switch.generic`            | `p`, `n`, `ctl` | `r_on`, `r_off`, `threshold` |
| `physical-electrical.opamp.ideal`               | `vp`, `vn`, `out` | — |
| `physical-electrical.opamp.finite_gain`         | `vp`, `vn`, `out` | `Av`, `v_sat` |
| `physical-electrical.opamp.band_limited`        | `vp`, `vn`, `out` | `gbp`, `sr`, `rin`, `rout` |
| `physical-electrical.opamp.comparator`          | `vp`, `vn`, `out` | `v_hys` |

#### Sensors

| Type | Ports |
|---|---|
| `physical-electrical.sensor.voltage`  | `p`, `n`, `out` (`physical-signal`) |
| `physical-electrical.sensor.current`  | `p`, `n`, `out` (`physical-signal`) |

#### References

| Type | Ports |
|---|---|
| `physical-electrical.reference.ground` (canonical `routing.ground`) | `gnd` |

A ground has exactly one port, `gnd`. Since gsim-core#204 a wire naming any other port on it is refused with `unknown-port`. It used to be ignored, which is how eleven of this repository's test sheets came to wire `GND.p` (#402).

#### Transmission lines

| Type | Ports | Key params |
|---|---|---|
| `physical-electrical.tline.lossless` | `p1`, `n1`, `p2`, `n2` | `Z0`, `TD` |
| `physical-electrical.tline.lossy`    | `p1`, `n1`, `p2`, `n2` | `Z0`, `TD`, `R`, `L`, `G`, `C` |

### 15.3 Physical-translational blocks (tiers: `ideal`, `behavioral`)

Domain: `physical-translational`. Through = force (N); across = velocity (m/s).

| Type | Ports | Key params |
|---|---|---|
| `physical-translational.element.mass`                 | `p`, `n` | `mass` |
| `physical-translational.element.spring`               | `p`, `n` | `stiffness` |
| `physical-translational.element.damper`               | `p`, `n` | `damping` |
| `physical-translational.element.friction`             | `p`, `n` | `coulomb`, `viscous` |
| `physical-translational.element.hard_stop`            | `p`, `n` | `lo`, `hi`, `stiffness`, `damping` |
| `physical-translational.reference.world`              | `p` | — |
| `physical-translational.source.force`                 | `p`, `n`, `ctl` | — |
| `physical-translational.source.velocity`              | `p`, `n`, `ctl` | — |
| `physical-translational.sensor.force`                 | `p`, `n`, `out` | — |
| `physical-translational.sensor.velocity`              | `p`, `n`, `out` | — |
| `physical-translational.sensor.position`              | `p`, `n`, `out` | — |

### 15.4 Physical-rotational blocks (tiers: `ideal`, `behavioral`)

Domain: `physical-rotational`. Through = torque (N·m); across = angular velocity (rad/s).

| Type | Ports | Key params |
|---|---|---|
| `physical-rotational.element.inertia`                 | `p`, `n` | `inertia` |
| `physical-rotational.element.spring`                  | `p`, `n` | `stiffness` |
| `physical-rotational.element.damper`                  | `p`, `n` | `damping` |
| `physical-rotational.element.friction`                | `p`, `n` | `coulomb`, `viscous` |
| `physical-rotational.element.hard_stop`               | `p`, `n` | `lo`, `hi`, `stiffness`, `damping` |
| `physical-rotational.reference.world`                 | `p` | — |
| `physical-rotational.source.torque`                   | `p`, `n`, `ctl` | — |
| `physical-rotational.source.angular_velocity`         | `p`, `n`, `ctl` | — |
| `physical-rotational.sensor.torque`                   | `p`, `n`, `out` | — |
| `physical-rotational.sensor.angular_velocity`         | `p`, `n`, `out` | — |
| `physical-rotational.sensor.angle`                    | `p`, `n`, `out` | — |

### 15.5 Physical-thermal blocks (tiers: `ideal`, `behavioral`)

Domain: `physical-thermal`. Through = heat flow (W); across = temperature (K).

| Type | Ports | Key params |
|---|---|---|
| `physical-thermal.element.mass`                       | `p` | `mass`, `specific_heat` |
| `physical-thermal.element.resistance`                 | `p`, `n` | `R_th` |
| `physical-thermal.element.conduction`                 | `p`, `n` | `area`, `thickness`, `k` |
| `physical-thermal.element.convection`                 | `p`, `n` | `area`, `h` |
| `physical-thermal.element.radiation`                  | `p`, `n` | `area`, `emissivity` |
| `physical-thermal.reference.absolute`                 | `p` | — |
| `physical-thermal.source.heat_flow`                   | `p`, `n` | `Q` |
| `physical-thermal.source.temperature`                 | `p`, `n` | `T` |
| `physical-thermal.source.controlled_heat_flow`        | `p`, `n`, `ctl` | — |
| `physical-thermal.source.controlled_temperature`      | `p`, `n`, `ctl` | — |
| `physical-thermal.sensor.heat_flow`                   | `p`, `n`, `out` | — |
| `physical-thermal.sensor.temperature`                 | `p`, `n`, `out` | — |

### 15.6 Converter blocks

`paradigm = converter`. Each block has one input-side port-kind and one output-side port-kind.

| Type | In-kind | Out-kind | Key params |
|---|---|---|---|
| `converter.signal_to_physical_signal`             | `signal` | `physical-signal` | `unit` |
| `converter.physical_signal_to_signal`             | `physical-signal` | `signal` | `unit` |
| `converter.rotational_to_translational`           | `physical-rotational` | `physical-translational` | `radius` |
| `converter.translational_to_rotational`           | `physical-translational` | `physical-rotational` | `radius` |
| `converter.electrical_to_rotational`              | `physical-electrical` | `physical-rotational` | `kt`, `ke` |
| `converter.rotational_to_electrical`              | `physical-rotational` | `physical-electrical` | `kt`, `ke` |
| `converter.electrical_to_translational`           | `physical-electrical` | `physical-translational` | `bl` |
| `converter.translational_to_electrical`           | `physical-translational` | `physical-electrical` | `bl` |
| `converter.electrical_to_thermal`                 | `physical-electrical` | `physical-thermal` | — (Joule heating) |

### 15.7 Routing blocks

`paradigm = routing`, `fidelity = n_a`. Domain is the kind they route (typically `signal`).

| Type | Ports | Key params |
|---|---|---|
| `routing.goto`                  | `in` | `tag`, `visibility` (`local`/`scoped`/`global`) |
| `routing.from`                  | `out` | `tag` |
| `routing.mux`                   | `in0..inN`, `out` | — |
| `routing.demux`                 | `in`, `out0..outN` | `outputs` |
| `routing.bus_creator`           | `in0..inN`, `out` | `elements` (names) |
| `routing.bus_selector`          | `in`, `out0..outN` | `elements` |
| `routing.bus_assignment`        | `in_bus`, `in0..inN`, `out` | `assigned` |
| `routing.selector`              | `in`, `out` | `indices` |
| `routing.merge`                 | `in0..inN`, `out` | `initial_output` |
| `routing.manual_switch`         | `in0`, `in1`, `out` | `current` (0/1) |
| `routing.multiport_switch`      | `ctl`, `in0..inN`, `out` | — |
| `routing.switch`                | `ctl`, `in0`, `in1`, `out` | `criteria`, `threshold` |
| `routing.data_store_memory`     | — | `name`, `initial_value` |
| `routing.data_store_read`       | `out` | `name` |
| `routing.data_store_write`      | `in` | `name` |

### 15.8 Hierarchy blocks

`paradigm = hierarchy`, `fidelity = n_a`.

| Type | Notes |
|---|---|
| `hierarchy.subsystem.atomic`     | Atomic execution unit. |
| `hierarchy.subsystem.virtual`    | Pure grouping; flattened at IR-1. |
| `hierarchy.subsystem.enabled`    | Carries an `enable` port. |
| `hierarchy.subsystem.triggered`  | Carries a `trigger` port. |
| `hierarchy.subsystem.iterator`   | Iterates per parent step. |
| `hierarchy.inport`               | Subsystem boundary input. Bound to a `subsystem.ports` entry. |
| `hierarchy.outport`              | Subsystem boundary output. |

---

## 16. Compilation pipeline

Every stage of it is `gsim-core`, and the editor runs that engine itself — built
to WebAssembly, in `packages/gsim-wasm` (#158). The stages below are its own
modules, named so that a reader of this spec can find the code implementing each
rule; they are not separate programs, and nothing between them belongs to this
repository.

```
.gsim_sch file
    │
    ▼
loadDocument                      schema_version + JSON Schema + structural rules
  document/model.rs                + param expression evaluation
    │                              (expr/{lexer,parser,eval}.rs) + alias resolution
    ▼
compile                           inline SubcktDefs   (document/subckt.rs)
  compile/mod.rs                   resolve Goto/From  (compile/routing.rs)
    │                              per-block compile  (compile/spec.rs)
    ▼
netlist text + notes + provenance
    │                             the webview posts this to the extension
    │                             host: apps/frontend/src/shell/run.ts
    ▼
general-simulator                 the solver: a subprocess the extension host
    │                             spawns, with --format samples
    │                              (apps/vscode-extension/src/solver-run.ts)
    ▼
run.gsim_samples                  written by the solver
  + result.gsim_sim_result         manifest written by the host
    │                              (apps/vscode-extension/src/result-manifest.ts)
    ▼
the waveform viewer               crates/waveform-store, also WebAssembly
```

A pipeline this spec used to describe ran `gsim_sch_loader.load` →
`gsim_sch_flatten` → `goto_from_resolve` → `ir1_builder.build`, then either
`spice_netlist_writer` into ngspice/Xyce or `signal_flow_lowerer` into a scipy
ODE. The ngspice/Xyce and scipy branches went when `general-simulator` became
the only backend (invariant 0a); the Python stages in front of them went with
#158, having been a second implementation of the four engine modules above.

A listing of IR-1 dataclasses stood here — `IR1Block`, `IR1Connection`,
`IR1Graph`, in `packages/simulator/src/simulator/ir/ir1.py`, written in the
future tense as fields that stage "gains". That module and that stage went
with the rest of the Python compiler (#158), and no reader should go looking
for them. What the engine does between `loadDocument` and netlist text is
`compile/mod.rs` in `gsim-core`, and the shape it uses in between is the
engine's business rather than this format's: nothing in a `.gsim_sch` file
depends on it, which is why this spec no longer describes one.

Flattening is still a property of the format and still holds: subsystems do
not survive it, and what reaches a netlist is leaf blocks only.

---

## 17. Validation rules

The loader rejects a file unless **all** of the following hold.

### 17.1 Structural

1. `schema_version == 2`.
2. The document validates against `gsim_sch.schema.json` (JSON Schema 2020-12, strict; `additionalProperties: false`).
3. Every `block.id` and `wire.id` is unique across the entire file (parent + all nested subsystems).
4. Every `wire.from.block` and `wire.to.block` resolves to an existing block id.
5. Every `wire.from.port` and `wire.to.port` resolves to a port id declared by the catalogue entry for the referenced block's `(type, fidelity)`.
6. Every `subsystem.ports[*].boundary_block` resolves to a `hierarchy.inport` / `hierarchy.outport` block inside the same subsystem with matching direction and kind.
7. `model.role`, if present, is `"schematic"` or `"library"` (§4.1), and appears only on the top-level model.

### 17.2 Direction and kind

1. For signal-flow wires: `from` is the source's output port, `to` is the sink's input port.
2. For acausal wires: both endpoints' port kinds match `wire.kind`.
3. No wire crosses between paradigms without a `converter.*` block.
4. Fan-in on signal-flow wires is forbidden; aggregation requires `routing.merge`, `routing.mux`, or `routing.bus_creator`.

### 17.3 Parameter resolution

1. `params[*].name` is unique within the model.
2. The `params` dependency graph is a DAG.
3. Every identifier in a param expression resolves either to another param (in the current scope, walking up subsystem aliases) or to a built-in (`pi`, `e`).
4. Block param values' identifier references resolve in the same scope.
5. No identifier resolves to `__`-prefixed names (defensive).

### 17.4 Canonical key ordering (writer)

A `.gsim_sch` writer **must** emit, in every object:

1. every key the object's schema definition declares, in **the order the schema declares it**;
2. then every key it does not declare, in **lexicographic order** (by code point).

A key the document does not carry is skipped, never materialised to a default — so `role` appears
only when the source document has it, and byte-exact roundtrip holds for a file written before
that field existed.

The order is not restated here, because a prose list is what three writers read three ways (#272).
It is generated from `packages/schemas/definitions/model/gsim_sch.schema.json` into
**`docs/contract/gsim-sch-canonical-form/key-order.json`**, which is the normative artefact: 37
object types, each with its declared key order and what its object-valued keys hold. The schema's
three variant unions (`Analysis`, `Sweep`, `ICEntry`) are resolved there into one order each, which
is sound because a union is one site in a document — an analysis entry is a TRAN or an AC, never
both. For orientation, the six orders this section used to list by hand are:

- Top (`Document`): `schema_version`, `model`.
- `Model`: `id`, `name`, `role`, `grid`, `params`, `blocks`, `wires`, `lines`, `nets`,
  `simulation`, `metadata`, `subckt_defs`, `bus_types`, `code_build`.
- `Block`: `id`, `type`, `paradigm`, `domain`, `fidelity`, `position`, `rotation`, `mirror`,
  `params`, `ic`, `ratings`, `label`, `comment_before`, `comment_after`, `subckt_ref`, `source`,
  `build`, `subsystem`.
- `Wire`: `id`, `from`, `to`, `waypoints`, `pinned`, `net`, `kind`, `label`.
- `ParamEntry`: `name`, `value`, `unit`, `doc`.
- `NetEntry`: `name`, `kind`, `scope`, `is_reference`.

Rule 2 covers the objects whose keys are *data*: a block's `params` and `ic`, `model.metadata`, a
solver's `method_options`, an annotation's `style`. No schema can declare a parameter's name, so
only an order on the names themselves is available. Wire `waypoints` and every other array retain
their own order, which is part of the document's meaning rather than of its presentation. A
`subsystem` follows `SubsystemModel`'s order, recursively.

Pretty-printed with **two spaces** of indent and a trailing newline.

### 17.5 Canonical number text (writer)

A JSON number is written with the shortest decimal digits that read back as the same IEEE-754
double — which every modern shortest-repr implementation gives for free — presented by
**ECMAScript's `Number::toString`**, ECMA-262 clause 6.1.6.1.20 at radix 10. Exponential form when
and only when

$$|x| < 10^{-6} \quad\text{or}\quad |x| \geq 10^{21},$$

equivalently when that algorithm's decimal exponent $n$ satisfies $n < -6$ or $n \geq 21$; then a
lowercase `e`, a `+` or `-` according to the exponent's sign, and the exponent's decimal digits
**with no zero padding**. Both $+0$ and $-0$ are written `0`: the sign of a zero is not part of the
format. There is no form for NaN or an infinity, and a writer must refuse rather than invent one.

So `1e-9`, `0.00001`, `0.000005`, `0.000004000000000000001`, `1e+21`, `1.7976931348623157e+308`.

ECMA-262 was chosen for one reason: of the three writers' native behaviours it is **the only one
normatively specified in a public standard**. Python's two-digit exponent padding (`1e-09`) is an
artifact of the C library under `PyOS_double_to_string`; Rust's threshold is `ryu`'s choice of when
a digit count has got long enough. Neither is a rule you could hand someone writing a fourth
writer. Measured on the five committed examples before #272, the three writers disagreed about 72
numbers, all of them in nothing but this presentation.

Whether a given number must *look* real — `48.0` rather than `48`, so a Python reader is not told
the author meant an integer — is a separate question, decided per value by the declaration
(§5.1, §6, and the component library) rather than by this rule. Where the answer is "real" and the
text above carries no `.` and no `e`, a `.0` is appended. The vectors in
**`docs/contract/gsim-sch-canonical-form/numbers.json`** carry both texts for each value, so the
composition is tested rather than assumed.

This is **not** the `.param`/netlist number grammar, where `M` is milli and mega is `MEG`. That
grammar governs the text of a netlist; this one governs the text of a JSON number in a `.gsim_sch`.

### 17.6 Simulation directives

1. `simulation.analyses[*].id` is unique within the list.
2. `simulation.default_analysis`, if present, references an analysis id.
3. Per-type required fields (§13.1) are present and well-typed.
4. Sweep params exist in `model.params`.
5. ICs reference existing nets or existing block states.

---

## 18. v2 limitations

| Limitation | Detail |
|---|---|
| No `reserved.*` port kinds | Magnetic, hydraulic, and fluid kinds are reserved in the schema but no blocks ship in v2. |
| No model references | Subsystems live inline only. An external reference mechanism (`hierarchy.model_reference`) is planned for v3. |
| Single-rate scheduling for signal-flow | All signal-flow blocks share one sample-time domain in v2. Multi-rate models require `signal-flow.attributes.rate_transition` (not in v2) and the multi-rate scheduler (v3). |
| No fixed-point types | Signal-flow signals are `double` only. Fixed-point and integer types land in v3, alongside `signal-flow.attributes.data_type_conversion`. |
| No iterator or function-call subsystems | `hierarchy.subsystem.iterator` and the function-call subsystem family are out of v2 scope; the loader rejects them. |
| No `NOISE` / `TF` analyses | The analysis enum includes them but the v2 compiler rejects them with a clear "not implemented" error. |
| No matrix operations beyond what's in §15.1 Math | `matrix_multiply`, `transpose`, `identity`, `submatrix`, and similar linear-algebra blocks are out of v2. The dim-propagation pass supports matrix-shaped wires; the operations themselves ship in v3. |
| No user-defined function blocks | inline-script-style `fcn` / `script_function` / `c_caller` / `s_function` blocks are out of v2. |
| No FMU import/export | Planned for v3. |

---

## 19. Validation errors quick reference

| Error message fragment | Cause | Fix |
|---|---|---|
| `Unsupported gsim_sch schema_version` | `schema_version` is not `2` | Set `"schema_version": 2`. |
| `Float coordinate at <path>` | A coordinate or waypoint contains a float | Use `[int, int]`. |
| `Invalid model role "<role>"` | `model.role` is present but is not `"schematic"` or `"library"` | Use one of the two values, or drop the key to get the `"schematic"` default (§4.1). |
| `Duplicate id "<id>" across subsystems` | Block/wire id reused | Make ids globally unique. |
| `Unknown port "<port>" on block "<id>"` | Wire references a port not declared by the block's catalogue | Check the catalogue entry for the `(type, fidelity)` pair. |
| `Cross-paradigm wire from <kind-a> to <kind-b>` | Direct signal ↔ physical wire | Insert the appropriate `converter.*` block. |
| `Fan-in on signal port "<id>"` | More than one wire drives a signal-flow input | Insert `routing.merge` / `routing.mux`. |
| `Param cycle: <a> → <b> → ... → <a>` | Expression dependency graph has a cycle | Break the cycle by inlining a literal. |
| `Unresolved From tag "<tag>"` | A `routing.from` has no matching `routing.goto` in scope | Add a Goto, or widen its visibility. |
| `Ambiguous From tag "<tag>"` | Multiple Gotos visible for the same tag | Tighten visibility to a single Goto. |
| `Boundary block "<id>" not found` | `subsystem.ports[*].boundary_block` does not point to an inport/outport | Add or rename the boundary block. |
| `Reserved port kind "<kind>" not yet supported` | A block uses `reserved.physical-magnetic`/`hydraulic`/`fluid` | Use a supported kind; the v2 catalogue does not ship blocks of these kinds. |
| `Analysis type "<t>" not implemented in v2` | `simulation.analyses[*].type` is `NOISE` or `TF` | Remove the analysis or wait for v3. |
| `Dimension mismatch on wire "<id>": expected <dim>, got <dim>` | Two signal-flow ports of incompatible dim wired together | Insert `routing.mux`/`demux` or fix the source block's output shape. |
| `Dimension unresolved on wire "<id>"` | Inference reached fixed point without resolving | Add a `signal-flow.attributes.signal_specification` block to pin the dim, or replace an `inherit` source. |
| `Dimension loop: <a> → <b> → ... → <a>` | Cycle of `inherit`-only blocks | Break the cycle with a Signal Specification. |
| `Subsystem variant "<t>" not implemented in v2` | A block uses `hierarchy.subsystem.iterator` or a function-call subsystem | Use atomic/virtual/enabled/triggered; iterator + function-call are v3. |
| `define '<D>' is built from model parameter '<P>', and that parameter is absent` | A `code_build` define's `from` names no `model.params` entry (§20.4) | Add the parameter, fix the spelling, or mark the define `optional` if it is genuinely meant to be absent. |
| `... that parameter is absent -- this sheet declares <n>, named ...` | Same refusal, listing the names the sheet does declare | Usually a typo in `from`. |
| `... a .gsim_sch §5.1 expression or reference that this crate does not evaluate` | A define's parameter holds `"{...}"` or a bare reference, which the reader does not resolve (§20.4) | Give the parameter a numeric value, or wait for the reader to evaluate §5.2. |
| `build step '<S>' has kind '<K>', which this version does not build` | A step kind outside §20.1 | Remove the step, or use `shared-library`. Refused rather than skipped, because skipping leaves an artifact nobody built (§20.5). |
| `build step '<S>' no block names it and no other step needs it` | A step nothing would ever run | Point a block's `build` at it, or delete it. |

---

## 20. Code-block build description (`code_build`)

How this sheet's C blocks are built. The reasoning behind every rule below is in
`GLODI-Engineering/gsim-core`'s decision record 0009, "A document-carried build for code blocks,
and the define that has to be derivable"; this section is the format.

A `cscript` block's `lib` parameter names the **compiled artifact**, not a source. Without this
section nothing in a document says what that artifact was compiled from, with which include
directories, or with which `-D` defines — and a C block is rebuilt per operating point with
defines derived from the same `params` table (§5) the netlist is generated from. A build that
omits one produces a block whose constants disagree with the circuit it is wired into, and the
run then reports a plausible wrong answer. Hence §20.4.

### 20.1 Shape

`model.code_build` is optional. Absent — which is every document written before this section —
means nothing builds this sheet's code blocks, and the sheet compiles exactly as it did.

```json
"code_build": {
  "includes": ["code", "code/generated"],
  "defines": [
    { "name": "L_F", "from": "L_f" },
    { "name": "FSW", "from": "fsw" },
    { "name": "N_PHASES", "literal": 3 }
  ],
  "libs": ["m"],
  "steps": [
    { "id": "ctrl", "kind": "shared-library", "lang": "c",
      "sources": ["code/cscript_ctrl.c", "code/control_law.c"] },
    { "id": "mod",  "kind": "shared-library", "lang": "c",
      "sources": ["code/cscript_mod.c", "code/control_law.c"],
      "flags": ["-ffast-math"] }
  ]
}
```

A block points at the step that produces its artifact, and names the file its author edits:

```json
{ "id": "CTRL", "type": "extensibility.cscript",
  "params": { "lib": "runs/case3/ctrl", "input_names": ["e"], "output_names": ["d"] },
  "source": "code/cscript_ctrl.c",
  "build": "ctrl" }
```

| Field | Where | Required | Notes |
|---|---|---|---|
| `includes` / `defines` / `flags` / `libs` | plan and step | no | A step's are **appended** to the plan's. One level of composition; a step can add, never subtract. |
| `steps` | plan | no | Handed to a builder in dependency order (§20.3). |
| `id` | step | yes | Unique within the plan. |
| `kind` | step | yes | `shared-library` is the only kind in v2. Free text, not an enum — see §20.5. |
| `lang` | step | yes for `shared-library` | `c` or `c++`. Not inferred from a file extension. |
| `sources` | step | yes for `shared-library` | Every file on the compile line, the adapter **and** the shared sources. |
| `needs` | step | no | Step ids that must have run first. |
| `source` | block | no | The file the user edits. Never emitted into a netlist. |
| `build` | block | no | A step id. Permitted only on `extensibility.cscript`. |

Every path is relative to **the schematic's own directory** — the same base the solver's working
directory uses, so a relative `lib=` in the compiled netlist and a relative `sources` entry mean
the same thing. An absolute path, and any `..` segment, is refused: a build description may not
reach outside the tree it travels in, and an absolute path breaks the moment the project is
cloned or opened over a remote.

A `shared-library` step has **no output path.** Its artifact is the `lib` of the block(s) whose
`build` names it, so the artifact is named in exactly one place. Two blocks may name one step —
they then share a library — but their `lib` must agree. A step no block names and nothing
`needs` is refused, because nothing would ever run it.

### 20.2 A define is a binding

A `defines` entry carries its value in exactly one of two fields, and they do not look alike:

| Form | Meaning |
|---|---|
| `{ "name": "L_F", "from": "L_f" }` | the value of `model.params["L_f"]` — the table the netlist is generated from |
| `{ "name": "N_PHASES", "literal": 3 }` | a constant that is not a circuit quantity, written out by the author |

Neither field, or both, is refused. There is no third form, and in particular **no form in which
a number lives both in the build and on a drawn component**: two places holding one quantity,
one of them edited, is what this section exists to prevent.

`from` names a model parameter by its bare name. A dotted `"L1.L"` is *reserved* for binding a
define to a drawn component's own parameter and is refused today, rather than read as a name that
happens to contain a dot.

A define's value is formatted by the same code that formats it onto an element card. A reader
that formats it separately is a reader whose `-D` and whose netlist disagree on `2.8e-06`.

### 20.2a The whole loop, in one example

A constant is declared **once**, in `model.params` (§5) — the same table a device value
references and a sweep sweeps. There is no parallel table for build constants, because the whole
claim is that the build and the netlist read the same dictionary.

```json
"params": [
  { "name": "L_f",      "value": 2.8e-6, "unit": "H"  },
  { "name": "fsw",      "value": 250000, "unit": "Hz" },
  { "name": "vq_table", "value": [0.0, 0.25, 0.5, 0.75, 1.0] }
]
```

The schematic uses it for a device value, by §5.1 reference:

```json
{ "id": "L1", "type": "passive.inductor", "params": { "L": "L_f" } }
```

The C source names it as a macro, and carries no number at all:

```c
#include "gsim_cscript.h"

/* L_F and FSW arrive as -D on the compile line. LUT_VQ arrives in a generated header the
   compile line force-includes, so there is no #include to write for it either. Nothing in
   this file is a literal. */
static const double vq[] = LUT_VQ;

void cscript_output(void *state, const double *in, int in_len, double dt,
                     double *out, int out_len) {
    out[0] = vq[(int)(in[0] * 4.0)] * dt / (L_F * FSW);
}
```

The plan is the one place that says which sheet constant answers to which macro:

```json
"defines": [
  { "name": "L_F",    "from": "L_f" },
  { "name": "FSW",    "from": "fsw" },
  { "name": "LUT_VQ", "from": "vq_table" }
]
```

Nothing in that list says which constant travels how. **The shape of the resolved value decides**
(§20.2b). And one compile produces all of it:

```text
L1 n1 n2 L_f                                     <- the netlist card
-DL_F=2.8e-6 -DFSW=250000                        <- the compile line, scalars
-include runs/case3/ctrl_gsim_constants.h        <- forced, so the .c writes no #include
```

```c
/* runs/case3/ctrl_gsim_constants.h — generated every run, beside the artifact, gitignored. */
#define LUT_VQ { 0, 0.25, 0.5, 0.75, 1 }
```

Change `L_f` and both change, because both came from the same read. Edit `vq_table` and the
header changes and the artifact is rebuilt. Misspell either `from` and **none** of it exists,
because the compile refused (§20.4) — the same refusal, with the same message, whichever shape
the constant had.

### 20.2b How a value reaches the macro: `-D`, or the generated header

A scalar reaches the macro as a **`-D` on the compile line**. An array — a lookup table, a
vector, a matrix, a struct initialiser — reaches it as a `#define` in a **generated header**
that the compile line **force-includes** (`-include` for clang and gcc, `/FI` for MSVC), so the
block's `.c` writes no `#include` for it.

**The author does not choose between them.** A `defines` entry says nothing about transport; the
shape of the resolved value decides. A number, a boolean or a string renders `NAME=VALUE` in the
`-D` list; an array renders `#define NAME { ... }` in the header, nesting for a nested array,
which is what a 2-D table and a struct initialiser both want. This is not a convenience — it is
what makes §20.4 apply equally to both, because there is one declaration site, one resolution
pass and one set of refusals. If the two transports were separate lists, an author's choice of
*shape* could quietly change how safe their build is.

**Neither transport rewrites the user's source.** A rewritten `.c` moves every line a `$gcc`
diagnostic, a debugger's line table or a language server points at, and the editor's whole
code-block story depends on those pointing at the file the user opened.

**The header is a build output, not a source**, and three rules follow:

- It is written **beside the artifact** — its path is derived from the block's `lib`, so
  `runs/case3/ctrl` gives `runs/case3/ctrl_gsim_constants.h` — and never into the folder the
  sources live in, where it would look like something the user wrote. A `lib` already carrying
  `.so`, `.dylib` or `.dll` yields the same name as the suffix-less stem.
- It is **regenerated every run** and belongs in `.gitignore`.
- It is part of **staleness**, compared by **content** and never by timestamp. It is rewritten
  every run, so its mtime is always fresh and a timestamp check would say nothing — while a
  library built before a lookup table changed is exactly as stale as one built before its `.c`
  changed.

A structured constant is why §5.1 permits an array at all. The engine's block grammar already
takes a list literal as a field value (`a=[[1,2],[3,4]]`), so this is the form the written format
was missing rather than a new capability. An object or a `null` anywhere inside has no spelling
on either side and is refused.

The full argument, including the option that was rejected and why, is in `gsim-core`'s decision
record 0009.

**The `defines` list is written in the document, not discovered from the source.** A reader does
not scan a `.c` for macro names: the build set would then depend on the contents of a file
outside the document, so a sheet could not be reviewed, diffed or compiled without its sources
present, and a source edited to drop a macro would silently change the build. A front end may
*offer* to fill the list from a source once, for the user to accept — the same gesture the
Inspector already uses for `input_names` / `output_names` — but what it fills in is the
declaration, and the declaration is what refuses.

### 20.3 Order, and the canonical list

Steps are handed to a builder topologically sorted: a step appears after everything it `needs`.
A `needs` naming no step, and a cycle, are both refused.

A step's effective define list is the plan's `defines` in document order, then the step's own in
document order, where a repeated `name` **replaces** the earlier entry in place rather than
adding a second `-D`. A list that repeats a name *within itself* is refused; a step overriding a
plan-level define is the one legitimate repeat. Each entry renders as `NAME=VALUE`. A define
with no value is not expressible.

This order is normative because it is an equality test: a build may leave a record beside its
artifact carrying its resolved list, and a later run compares the two to catch an artifact built
for another operating point.

### 20.4 A define that cannot be derived refuses the whole compile

**Normative.** A reader of `.gsim_sch` that resolves a build description **must** refuse to
produce a build, and must refuse to produce the netlist that build belongs to, when any
non-`optional` define cannot be resolved to a value. It must not omit the define, substitute a
default, substitute an empty value, or warn and continue. The refusal must name the define and
the parameter it would have been derived from.

A failed compile is obvious and costs a minute. A wrong constant is a plausible waveform that
can survive a whole study, and a reader that decided otherwise would produce exactly that. This
is a property of the format, not a reader's policy.

Note that a parameter whose value is a §5.1 expression or reference is **underivable for a reader
that does not evaluate §5.2** and must be refused by it, naming the unevaluated text — not
emitted verbatim onto a compile line.

A define whose value is legitimately absent is declared on the define:

```json
{ "name": "DEBUG_LOG", "from": "debug_log", "optional": true }
```

`optional` forgives exactly one thing: the parameter not being there. The define is then omitted
and its name recorded alongside the resolved list, so a build made without it never looks like a
build that forgot it. Absence on the author's side is a decision; absence on the document's side
is a mistake, and nothing in this format lets the second look like the first. An `optional`
define whose parameter *is* present but unusable is still refused.

### 20.5 An unknown step kind round-trips and refuses

Two separate obligations, and a reader owes both.

A step whose `kind` this version does not implement **must survive a round trip verbatim** —
`CodeBuildStep` is `additionalProperties: true` and `kind` is a string rather than an enum
precisely so that a reader older than the sheet does not delete the user's build on save.

And it **must be refused at compile**, not skipped. A skipped build step leaves an artifact
nobody built, which loads and runs. This is the one place the format departs from "keep what you
do not understand and carry on", and the reason is that here, carrying on has a consequence.

### 20.6 What this version does not cover

- **Python and Octave blocks have no build**, and need none — nothing compiles a `.py` or a
  `.m`. They have the same constants problem, and the format's answer to it is a future step
  kind that writes the bound defines to a file the script imports, not a second mechanism.
- **A multi-step graph** — compile a host program, run it to generate a header, then compile the
  block — is expressible (`steps`, `needs`, `kind`) and not implemented. A second `kind` adds it
  without a breaking change.
- **A sweep is a sequence, not a fan-out.** A swept parameter (§13.2) bound to a define changes
  the define's value per sweep point, which falls out of §20.2 for free. What a document cannot
  express is a *distinct artifact per point*, because `lib` is one string — so N points are N
  builds over one artifact, in sequence.
- **A build inside a subsystem is out of reach.** A `build` on a block inside `subsystem` has no
  plan to resolve against until flattening exists, and whether an inner plan merges or shadows is
  undecided.
- **`flags` is opaque and therefore not portable.** `sources`, `includes`, `defines`, `libs` and
  `lang` are the portable core; a sheet that uses `flags` builds where those flags are
  understood. A document carrying a build is also code-adjacent, so a reader that spawns a
  compiler should gate that behind whatever trust decision it already makes about a workspace.

---

*End of `.gsim_sch` v2 specification.*
