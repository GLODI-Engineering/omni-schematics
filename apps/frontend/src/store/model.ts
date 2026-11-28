/**
 * Model-level utilities for param resolution and subsystem hierarchy management.
 *
 * These helpers are kept separate from the Zustand graph store so they can be
 * imported without pulling in store boilerplate.
 */

import type {
  Block,
  Model,
  ModelDocument,
  PortKindDomain,
  SubcktDef,
  SubsystemPort,
  Wire,
} from "../model/types";
import type { Analysis, ParamEntry } from "../model/types";
// The parser in param_expression implements exactly the grammar the format
// spec defines for these strings (§5.2), and evaluates it without generating
// code — which the VS Code webview's CSP requires.
import { tryEvalExpr as evalExpr } from "../params/param_expression";

/**
 * Resolve all model-level params into a flat `name → number` map.
 *
 * Params are resolved in order; a param whose value is an identifier can only
 * reference params that appear before it (or have already been resolved).
 * Expression params are evaluated after all direct values are known.
 */
export function resolveModelParams(params: ParamEntry[]): Record<string, number> {
  const resolved: Record<string, number> = {};

  // First pass: plain numbers
  for (const p of params) {
    if (typeof p.value === "number") {
      resolved[p.name] = p.value;
    }
  }

  // Second pass: identifiers and expressions (iterate until stable)
  let changed = true;
  let iterations = 0;
  while (changed && iterations < params.length + 1) {
    changed = false;
    iterations++;
    for (const p of params) {
      if (p.name in resolved) continue;
      if (typeof p.value === "string") {
        // identifier?
        if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(p.value)) {
          if (p.value in resolved) {
            resolved[p.name] = resolved[p.value] as number;
            changed = true;
          }
        } else if (/^\{.*\}$/.test(p.value)) {
          // expression
          const result = evalExpr(p.value.slice(1, -1), resolved);
          if (result !== null) {
            resolved[p.name] = result;
            changed = true;
          }
        }
      }
    }
  }

  return resolved;
}

// ---------------------------------------------------------------------------
// Subsystem hierarchy utilities (spec §11)
// ---------------------------------------------------------------------------

/**
 * Derive the list of SubsystemPort[] for a subsystem block from the
 * hierarchy.inport / hierarchy.outport blocks inside its body.
 *
 * This keeps subsystem.ports[] in sync when the user adds/removes/renames
 * boundary blocks inside the body.
 */
export function deriveBoundaryPorts(innerBlocks: Block[]): SubsystemPort[] {
  const ports: SubsystemPort[] = [];
  for (const block of innerBlocks) {
    if (block.type === "hierarchy.inport") {
      const id = typeof block.params.id === "string" ? block.params.id : block.id;
      const kind = (
        typeof block.params.kind === "string" ? block.params.kind : "signal"
      ) as PortKindDomain;
      ports.push({ id, direction: "in", kind, boundary_block: block.id });
    } else if (block.type === "hierarchy.outport") {
      const id = typeof block.params.id === "string" ? block.params.id : block.id;
      const kind = (
        typeof block.params.kind === "string" ? block.params.kind : "signal"
      ) as PortKindDomain;
      ports.push({ id, direction: "out", kind, boundary_block: block.id });
    }
  }
  return ports;
}

/**
 * A subcircuit definition's body, as a `Model` the canvas and the inspector can take.
 *
 * A `SubcktDef` is not a `Model`: it has `blocks` and `wires` and a formal parameter list, and
 * no grid, annotations, nets or simulation settings. This is the adapter, and the fields it
 * invents are deliberately empty rather than borrowed from the sheet — a definition has no
 * analysis of its own, and showing the sheet's would say it did.
 *
 * `blocks` and `wires` are the **same array references** the definition holds, so an in-place
 * edit lands on the document. A caller that *reassigns* either one is writing to a copy, which
 * is what [`resolveModelTargetAtPath`]'s `commit` exists to fix — every mutation in this
 * repository goes through `mutateModelAtPath`, and reassignment is the shape most of them use.
 */
export function defBodyAsModel(def: SubcktDef, grid: number): Model {
  return {
    id: def.id,
    name: def.name,
    grid,
    params: def.params ?? [],
    blocks: def.blocks ?? [],
    wires: def.wires ?? [],
    lines: [],
    nets: [],
    simulation: {},
    metadata: {},
  };
}

/** The definition a block instantiates, when it instantiates one. */
export function defFor(rootModel: Model, block: Block): SubcktDef | null {
  if (block.subckt_ref === undefined) return null;
  return (rootModel.subckt_defs ?? []).find((def) => def.id === block.subckt_ref) ?? null;
}

/**
 * Whether this block is something the canvas can open: a grouped subsystem, or a composite
 * whose definition carries a structured body.
 *
 * A definition with only raw SPICE `body` text is **not** openable, and that is not a failure
 * to apologise for: there are no blocks to draw and no wires to edit. It still renders as a
 * part and still compiles.
 */
export function isOpenable(rootModel: Model, block: Block): boolean {
  if (block.subsystem) return true;
  const def = defFor(rootModel, block);
  return def !== null && (def.blocks?.length ?? 0) > 0;
}

/**
 * Navigate to the Model at `pathStack` depth starting from `rootModel`.
 * An empty pathStack returns the root model.
 * Returns null if any id in the path does not resolve to something openable.
 *
 * Two kinds of step resolve: a **subsystem** block, whose body is a `Model` held inline on the
 * block, and a **composite** block, whose body is a `SubcktDef` in the root model's
 * `subckt_defs` and reached through `subckt_ref`. The second is what makes a composite
 * openable (#275) — the engine's half of it landed in gsim-core 0.10.0, where a definition can
 * promote its inner devices' values as parameters of the outer component.
 *
 * A definition is looked up in **`rootModel`** rather than in the model being walked, because
 * `subckt_defs` lives on the document and not on a body. That also means a definition
 * instantiated from inside another definition resolves, which is how a composite built out of
 * composites opens.
 */
export function resolveModelAtPath(rootModel: Model, pathStack: string[]): Model | null {
  let current: Model = rootModel;
  for (const id of pathStack) {
    const block = current.blocks.find((b) => b.id === id);
    if (!block) return null;
    if (block.subsystem) {
      current = block.subsystem;
      continue;
    }
    const def = defFor(rootModel, block);
    if (def === null || (def.blocks?.length ?? 0) === 0) return null;
    current = defBodyAsModel(def, rootModel.grid);
  }
  return current;
}

/**
 * The model at `pathStack`, plus how to write an edit of it back into the document.
 *
 * A subsystem body *is* the object in the document, so an edit of it needs nothing further. A
 * composite's body is an adapter over a `SubcktDef` ([`defBodyAsModel`]), so a caller that
 * reassigns `blocks` or `wires` — which is how almost every mutation in this repository is
 * written — would otherwise write to an object the document does not hold. `commit` copies the
 * three fields a definition owns back onto it.
 *
 * Returning the write-back instead of hiding it behind a Proxy is deliberate: a Proxy would
 * make this work invisibly, and the next person to add a field to `SubcktDef` would have no
 * reason to think about whether an edit of it reaches the file.
 */
export function resolveModelTargetAtPath(
  rootModel: Model,
  pathStack: string[],
): { model: Model; commit: () => void } | null {
  if (pathStack.length === 0) return { model: rootModel, commit: () => {} };

  let current: Model = rootModel;
  let def: SubcktDef | null = null;
  for (const id of pathStack) {
    const block = current.blocks.find((b) => b.id === id);
    if (!block) return null;
    if (block.subsystem) {
      current = block.subsystem;
      def = null;
      continue;
    }
    const found = defFor(rootModel, block);
    if (found === null || (found.blocks?.length ?? 0) === 0) return null;
    def = found;
    current = defBodyAsModel(found, rootModel.grid);
  }

  if (def === null) return { model: current, commit: () => {} };
  const target = def;
  const view = current;
  return {
    model: view,
    commit: () => {
      target.blocks = view.blocks;
      target.wires = view.wires;
      target.params = view.params;
    },
  };
}

/**
 * Collect all block ids in `model` recursively (including nested subsystems).
 * Used for id-uniqueness checks per spec §17.1.3.
 */
export function collectAllBlockIds(model: Model): Set<string> {
  const ids = new Set<string>();
  function walk(m: Model) {
    for (const block of m.blocks) {
      ids.add(block.id);
      if (block.subsystem) walk(block.subsystem);
    }
  }
  walk(model);
  return ids;
}

/**
 * Ensure all block ids in `model` are unique across the entire hierarchy.
 * Clones with renamed ids (appends a numeric suffix) when duplicates are found.
 * Returns a new Model with any duplicates renamed.
 */
export function ensureUniqueBlockIds(model: Model): Model {
  const seen = new Set<string>();

  function fixModel(m: Model): Model {
    const renamedBlocks: Block[] = [];
    const idMap = new Map<string, string>(); // old → new

    for (const block of m.blocks) {
      let id = block.id;
      if (seen.has(id)) {
        let suffix = 2;
        while (seen.has(`${id}_${suffix}`)) suffix++;
        id = `${id}_${suffix}`;
      }
      seen.add(id);
      idMap.set(block.id, id);

      const fixedBlock: Block = { ...block, id };
      if (block.subsystem) {
        fixedBlock.subsystem = fixModel(block.subsystem);
      }
      renamedBlocks.push(fixedBlock);
    }

    // Rewrite wires that reference renamed blocks
    const renamedWires: Wire[] = m.wires.map((wire) => ({
      ...wire,
      from: { ...wire.from, block: idMap.get(wire.from.block) ?? wire.from.block },
      to: { ...wire.to, block: idMap.get(wire.to.block) ?? wire.to.block },
    }));

    return { ...m, blocks: renamedBlocks, wires: renamedWires };
  }

  return fixModel(model);
}

/**
 * Rebuild one subsystem block's parent-side port list from the
 * `hierarchy.inport` / `hierarchy.outport` blocks in its body, in place.
 *
 * `pathStack` locates the model that *holds* the subsystem block, so a
 * subsystem on the root sheet is `[]`.
 *
 * Wires are repaired at the same time, because a port list that no longer
 * matches the wires landing on it is worse than a stale one:
 * - a port whose `id` changed carries its parent wires over to the new name,
 *   matched through `boundary_block` rather than by name;
 * - a port that no longer exists takes its parent wires with it, instead of
 *   leaving a wire pointing at a port that is not there.
 */
function syncPortsInPlace(
  document: ModelDocument,
  pathStack: string[],
  subsystemBlockId: string,
): void {
  const parentModel = resolveModelAtPath(document.model, pathStack);
  if (!parentModel) return;

  const block = parentModel.blocks.find((candidate) => candidate.id === subsystemBlockId);
  if (!block?.subsystem) return;

  const oldPorts: SubsystemPort[] = block.subsystem.ports ?? [];
  const newPorts = deriveBoundaryPorts(block.subsystem.blocks);

  // boundary_block -> the port id it carried before this sync. The boundary
  // block's own id is the stable identity here; the port id is the thing the
  // user just changed, so it cannot be the key.
  const portById = new Map(oldPorts.map((p) => [p.boundary_block, p.id]));

  const renamedPortFor = (portId: string) =>
    newPorts.find((p) => portById.get(p.boundary_block) === portId);

  parentModel.wires = parentModel.wires
    .map((wire) => {
      let next = wire;
      for (const side of ["from", "to"] as const) {
        if (next[side].block !== subsystemBlockId) continue;
        const portId = next[side].port;
        const renamed = renamedPortFor(portId);
        if (renamed && renamed.id !== portId) {
          next = { ...next, [side]: { ...next[side], port: renamed.id } };
          continue;
        }
        if (!newPorts.some((p) => p.id === portId)) {
          return null;
        }
      }
      return next;
    })
    .filter((wire): wire is Wire => wire !== null);

  block.subsystem.ports = newPorts;
}

/**
 * Sync the `subsystem.ports[]` on one subsystem block to match the
 * hierarchy.inport / hierarchy.outport blocks inside its body.
 *
 * Returns a new ModelDocument with the subsystem block updated.
 */
export function syncSubsystemPorts(
  document: ModelDocument,
  pathStack: string[],
  subsystemBlockId: string,
): ModelDocument {
  const doc = structuredClone(document);
  syncPortsInPlace(doc, pathStack, subsystemBlockId);
  return doc;
}

/**
 * Re-derive the ports of every subsystem along `path`, in place and deepest
 * first.
 *
 * This is what makes a parent-side block follow its body. The derivation
 * itself has existed since grouping was written, but it only ever ran once,
 * at `Ctrl+G`: a port added, renamed or deleted inside a body afterwards left
 * the parent block unchanged, with nowhere to attach the wire that should
 * feed it. Every edit inside a body now ends here.
 *
 * `path` is the hierarchy path that was just edited, so editing the root
 * sheet (`[]`) does nothing, as it should -- the root has no parent block.
 */
export function syncAncestorSubsystemPorts(document: ModelDocument, path: string[]): void {
  for (let depth = path.length - 1; depth >= 0; depth--) {
    const subsystemBlockId = path[depth];
    if (subsystemBlockId === undefined) continue;
    syncPortsInPlace(document, path.slice(0, depth), subsystemBlockId);
  }
}

// ---------------------------------------------------------------------------
// Simulation utilities (spec §13)
// ---------------------------------------------------------------------------

/**
 * Convert a v2 Analysis object into the analysis fields of a run request.
 */
export function analysisToPayload(analysis: Analysis): Record<string, unknown> {
  switch (analysis.type) {
    case "TRAN":
      return {
        analysis_type: "TRAN",
        t_end: analysis.t_end,
        t_step: analysis.t_step,
        uic: analysis.uic,
      };
    case "AC":
      return {
        analysis_type: "AC",
        ac_fstart: analysis.f_start,
        ac_fstop: analysis.f_end,
        ac_points: analysis.n_points,
      };
    case "DC":
      return {
        analysis_type: "DC",
        dc_source: analysis.source,
        dc_start: analysis.start,
        dc_stop: analysis.stop,
        dc_step: analysis.step,
      };
    case "OP":
      return { analysis_type: "OP" };
    default:
      return { analysis_type: "OP" };
  }
}
