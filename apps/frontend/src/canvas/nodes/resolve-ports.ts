/**
 * Param-driven port expansion.
 *
 * Some block types do not have a fixed port list: the count comes from one of the
 * block's own parameters. `control.sum` declares `ports.variadic_inputs` with
 * `count_from: signs`, so a block with `signs = "+-"` has two inputs and one with
 * `signs = "++-"` has three. The script-hosted blocks (`extensibility.pyblock` and
 * friends) do the same in both directions, from `input_names` / `output_names`.
 *
 * The metadata schema has always described this ("The frontend instantiates one
 * port per element of the controlling param") and `catalog-core` already validates
 * that `count_from` names a real string/vector/integer param — but nothing ever
 * instantiated the ports. `getMetadataPortCenters` read `ports.inputs` / `ports.outputs`
 * literally, so `control.sum` rendered with **no input handles at all** (its static
 * `inputs` list is empty) and a `pyblock` always rendered exactly one input and one
 * output however many its params declared. Wires to the missing ports could not
 * resolve an endpoint and fell back to node-centre coordinates, drawing as diagonal
 * "invalid" strokes across the sheet.
 *
 * Expanded ports are spread evenly along their side with `offset = extent * (i+1)/(n+1)`.
 * That is not a new convention: it is the spacing the hand-authored port lists in the
 * catalog already use (`control.transform.park`'s four inputs sit at 18/35/53/70 on an
 * 88-tall bbox, i.e. 88*i/5), so a variadic block lines up with a fixed one of the same
 * height.
 */

import { conditionHolds } from "../../inspector/param-visibility";
import type { BlockMetadata, BlockPort, ParamValue, PortKindDomain } from "../../model/types";
import { parseMatrixLiteral } from "../../netlist/matrix-literal";
import { busTypeMembers } from "./bus-types-source";

/**
 * How many ports a `count_from` param value implies.
 *
 * `count_of: "columns"` (#420) counts a matrix's columns: gsim-core's state-space blocks take one
 * input per column of `b`, and counting its entries would give its rows. The column count is the
 * first row's length; a flat array is one column, which is general-mna's shorthand for a
 * single-input `b`. A matrix still being typed is a literal string, and is read as one.
 */
export function variadicCount(
  value: ParamValue | undefined,
  countOf: "entries" | "columns" | "bus_members" = "entries",
): number {
  if (countOf === "columns") return columnCount(value);
  // #450: one port per member of the bus type the param names, from `model.bus_types`.
  if (countOf === "bus_members") return busTypeMembers(value).length;
  if (typeof value === "number") return Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0;
  if (typeof value === "string") return value.length;
  if (Array.isArray(value)) return value.length;
  return 0;
}

function columnCount(value: ParamValue | undefined): number {
  let matrix: unknown = value;
  if (typeof value === "string") {
    const parsed = parseMatrixLiteral(value);
    if (!parsed.ok) return 0;
    matrix = parsed.value;
  }
  if (!Array.isArray(matrix) || matrix.length === 0) return 0;
  const first = matrix[0];
  return Array.isArray(first) ? first.length : 1;
}

/** What an expanded group's labels come from: a bus type's member names, or the param itself. */
function labelSource(
  value: ParamValue | undefined,
  countOf: "entries" | "columns" | "bus_members" | undefined,
): ParamValue | undefined {
  return countOf === "bus_members" ? busTypeMembers(value) : value;
}

/**
 * The bbox step that lands a terminal on a grid intersection (#473): the canvas grid
 * (`router/ortho-route.ts`'s `GRID`, 20) over `SYMBOL_SCALE` (2). A literal rather than an
 * import, because `port-hit-test` imports this module.
 */
export const PORT_GRID = 10;

/**
 * Where `count` ports go along a side `extent` long: evenly spaced, centred, and every one on
 * a grid step (#473).
 *
 * They used to sit at `extent * (i+1)/(n+1)`, which is rarely a multiple of `PORT_GRID`: a
 * file source's two outputs on its 40-tall box sat at 13 and 27, so their lead tips were off
 * the grid every other terminal is on. A wire to an aligned input then had to step a few units
 * right at the pin. The pitch is now the widest whole number of grid steps that the old
 * spacing allows, and never less than `MIN_PORT_PITCH`; `resolveBlockBbox` makes room for that.
 */
export function gridOffsets(extent: number, count: number): number[] {
  const step = Math.floor(extent / (count + 1) / PORT_GRID) * PORT_GRID;
  const pitch = Math.max(MIN_PORT_PITCH, step);
  const start = Math.max(
    PORT_GRID,
    Math.round((extent - (count - 1) * pitch) / 2 / PORT_GRID) * PORT_GRID,
  );
  return Array.from({ length: count }, (_, i) => start + i * pitch);
}

function expand(
  template: BlockPort,
  count: number,
  bbox: [number, number],
  names: ParamValue | undefined,
): BlockPort[] {
  const side = template.side ?? "left";
  // Left/right ports are spaced down the block's height; top/bottom across its width.
  const extent = side === "left" || side === "right" ? bbox[1] : bbox[0];
  const labels = Array.isArray(names) ? names : undefined;
  const offsets = gridOffsets(extent, count);
  const out: BlockPort[] = [];
  for (let i = 0; i < count; i++) {
    const label = labels?.[i];
    out.push({
      ...template,
      id: `${template.id}${i}`,
      // A `vector` count_from param (pyblock's `input_names`) carries the real port
      // names, so use them as labels. A string one (sum's `signs`) does not.
      label: typeof label === "string" && label.length > 0 ? label : template.label,
      side,
      offset: offsets[i] ?? 0,
    });
  }
  return out;
}

export interface ResolvedPorts {
  inputs: BlockPort[];
  outputs: BlockPort[];
}

/**
 * The ports a block instance actually has, given its parameter values.
 *
 * Returns the metadata's own `inputs`/`outputs` untouched when the type declares no
 * variadic group — which is every type but `control.sum` and the `extensibility.*`
 * family — so this is a no-op for the overwhelming majority of blocks.
 */
/**
 * Applies a port's `domain_from`: the name of a param that selects its kind
 * domain at runtime.
 *
 * A boundary port's paradigm is the author's choice, not the component's —
 * `hierarchy.inport` offers five domains in its `kind` param — but the port
 * could only declare one domain statically, and declared `signal`. So a
 * physical boundary port carried a signal kind: it drew the causal arrowhead
 * instead of the acausal terminal, and the wire leaving it took the signal
 * colour into a physical net.
 */
function applyDomainFrom(ports: BlockPort[], params: Record<string, ParamValue>): BlockPort[] {
  // Returns the *same array* when nothing is overridden. Not an optimisation:
  // `BlockNode` memoises on metadata identity, so allocating a fresh array for
  // every block on every resolve would defeat that for the whole catalog, and
  // `resolve-ports`' own test pins the identity for exactly that reason.
  let changed = false;
  const resolved = ports.map((port) => {
    const source = port.domain_from;
    if (!source) return port;
    const chosen = params[source];
    if (typeof chosen !== "string" || chosen.length === 0) return port;
    changed = true;
    return { ...port, kind: { ...port.kind, domain: chosen as PortKindDomain } };
  });
  return changed ? resolved : ports;
}

/**
 * Drops the ports whose `visible_when` does not hold for these param values (#510).
 *
 * `control.pid`'s clamp pins exist only while `clamp` is `signal`: with a fixed clamp they mean
 * nothing, and the engine does not read a wire to them. A hidden port is not drawn and is not
 * part of any net, so a wire still landing on one shows as a wire to a port the block does not
 * have, and `findUnknownPortRefs` says which parameter hides it.
 *
 * Returns the same array when nothing is hidden, for the reason `applyDomainFrom` does.
 */
function applyVisibleWhen(
  ports: BlockPort[],
  metadata: BlockMetadata,
  params: Record<string, ParamValue>,
): BlockPort[] {
  if (!ports.some((port) => port.visible_when)) return ports;
  const shown = ports.filter((port) =>
    conditionHolds(port.visible_when, metadata.params ?? [], params),
  );
  return shown.length === ports.length ? ports : shown;
}

/** Whether `port` of `metadata` exists for a block carrying `params` (#510). */
export function isPortVisible(
  port: BlockPort,
  metadata: BlockMetadata,
  params: Record<string, ParamValue> = {},
): boolean {
  return conditionHolds(port.visible_when, metadata.params ?? [], params);
}

export function resolveBlockPorts(
  metadata: BlockMetadata,
  params: Record<string, ParamValue> = {},
): ResolvedPorts {
  const resolved = resolveAllPorts(metadata, params);
  const inputs = applyVisibleWhen(resolved.inputs, metadata, params);
  const outputs = applyVisibleWhen(resolved.outputs, metadata, params);
  return inputs === resolved.inputs && outputs === resolved.outputs
    ? resolved
    : { inputs, outputs };
}

function resolveAllPorts(
  metadata: BlockMetadata,
  params: Record<string, ParamValue>,
): ResolvedPorts {
  const declared = metadata.ports;
  const variadicIn = declared?.variadic_inputs;
  const variadicOut = declared?.variadic_outputs;
  if (!variadicIn && !variadicOut) {
    return {
      inputs: applyDomainFrom(declared?.inputs ?? [], params),
      outputs: applyDomainFrom(declared?.outputs ?? [], params),
    };
  }

  const bbox = resolveBlockBbox(metadata, params);
  let inputs = declared?.inputs ?? [];
  let outputs = declared?.outputs ?? [];

  // An expanded port replaces a static one of the same id. `extensibility.pyblock`
  // declares a static `in0`/`out0` so a block with no params still draws something;
  // once `input_names` is set, the expansion owns those ids.
  const merge = (statics: BlockPort[], expanded: BlockPort[]): BlockPort[] => {
    const taken = new Set(expanded.map((p) => p.id));
    return [...statics.filter((p) => !taken.has(p.id)), ...expanded];
  };

  if (variadicIn) {
    const source = labelSource(params[variadicIn.count_from], variadicIn.count_of);
    const count = variadicCount(params[variadicIn.count_from], variadicIn.count_of);
    // A count of 0 (param absent, or an empty/0 value) leaves the static list alone
    // rather than silently deleting every port the type draws.
    if (count > 0) {
      inputs = merge(inputs, expand(variadicIn.template, count, bbox, source));
    }
  }
  if (variadicOut) {
    const source = labelSource(params[variadicOut.count_from], variadicOut.count_of);
    const count = variadicCount(params[variadicOut.count_from], variadicOut.count_of);
    if (count > 0) {
      outputs = merge(outputs, expand(variadicOut.template, count, bbox, source));
    }
  }
  return { inputs: applyDomainFrom(inputs, params), outputs: applyDomainFrom(outputs, params) };
}

/**
 * Minimum spacing, in pre-scale bbox units, between two adjacent ports on the same side.
 *
 * Ports are drawn with a 10px label (Port.tsx) and the whole symbol is magnified by
 * SYMBOL_SCALE = 2, so two stacked labels need about 12 units. Ports also sit on grid steps
 * of `PORT_GRID` (#473), so the pitch is the first whole number of steps above that: 20.
 *
 * This is a floor, not a target. A block whose declared bbox already gives its ports at
 * least this much room keeps that bbox exactly, so no fixed-port block in the catalog is
 * affected; it only matters for a variadic block, whose port count the authored bbox
 * cannot have anticipated (`extensibility.pyblock` declares 70x40 but a block with four
 * `input_names` would have to fit four ports into 40 units, a pitch of 8).
 */
export const MIN_PORT_PITCH = 20;

/**
 * The bbox a block instance should be drawn at, grown if its resolved port count does not
 * fit the declared one. Returns `metadata.symbol.bbox` itself when no growth is needed.
 */
export function resolveBlockBbox(
  metadata: BlockMetadata,
  params: Record<string, ParamValue> = {},
): [number, number] {
  const declared = metadata.symbol.bbox;
  const variadicIn = metadata.ports?.variadic_inputs;
  const variadicOut = metadata.ports?.variadic_outputs;
  if (!variadicIn && !variadicOut) {
    return declared;
  }

  // Counted straight from the params and the templates' sides. Calling resolveBlockPorts
  // here would recurse: it sizes its offsets against this function's result.
  const onAxis = (axis: "v" | "h") => {
    let most = 0;
    for (const group of [variadicIn, variadicOut]) {
      if (!group) continue;
      const side = group.template.side ?? "left";
      const groupAxis = side === "left" || side === "right" ? "v" : "h";
      if (groupAxis !== axis) continue;
      const count = variadicCount(params[group.count_from], group.count_of);
      // Static ports on the same side share the extent.
      const statics = (group === variadicIn ? metadata.ports.inputs : metadata.ports.outputs)
        .filter((p) => (p.side ?? "left") === side)
        .filter(
          (p) =>
            !p.id.startsWith(group.template.id) ||
            Number.isNaN(Number(p.id.slice(group.template.id.length))),
        );
      most = Math.max(most, count + statics.length);
    }
    return most;
  };

  // `gridOffsets` leaves half a pitch at each end, so n ports need n pitches of extent. A
  // multiple of the pitch is a multiple of the grid, so a port on the far side stays on it.
  const vertical = onAxis("v");
  const horizontal = onAxis("h");
  const w = Math.max(declared[0], horizontal * MIN_PORT_PITCH);
  const h = Math.max(declared[1], vertical * MIN_PORT_PITCH);
  return w === declared[0] && h === declared[1] ? declared : [w, h];
}

export default resolveBlockPorts;
