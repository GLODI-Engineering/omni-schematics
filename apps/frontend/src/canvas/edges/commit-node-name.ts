/**
 * The Label tool's commit (#501): name the node of a wire, or say why not.
 *
 * Its own module so the gesture in `WireEdge` and the VS Code test hook drive the same code.
 *
 * Since #538 the commit also carries the sheet's measurements and rules along: a reference to
 * the node's old name (the compiler's generated `n_cout_p`, or the name being replaced) is
 * rewritten to the new one in the same edit, so one undo puts both back.
 */
import { compileSchematic, engineIfLoaded, initEngine } from "../../engine/engine";
import type { Model, Wire } from "../../model/types";
import { useGraphStore, useUiStore } from "../../store";
import { useToastStore } from "../../store/toast";
import { activeModelFromStore } from "../model-mutation";
import { nameNode, netNameRefusal } from "./net-name";
import { type NetOfPorts, netAt, renameNodeReferences } from "./rename-references";

/**
 * The name the compiler gives the node `wireId` sits on, in `root` as it stands. Compiled
 * without the sheet's measurements and rules: those may name a node that no longer exists,
 * which is the very thing being repaired, and the net map does not depend on them.
 */
function compiledNodeName(
  root: Model,
  wireId: string,
  engine: NonNullable<ReturnType<typeof engineIfLoaded>>,
) {
  const wire = root.wires.find((candidate: Wire) => candidate.id === wireId);
  if (!wire) return null;
  const bare: Model = {
    ...root,
    simulation: root.simulation
      ? { ...root.simulation, measurements: [], rules: [] }
      : root.simulation,
  };
  try {
    const { provenance } = compileSchematic(engine, bare);
    const nets = (provenance as { nets?: NetOfPorts[] } | null)?.nets;
    return netAt(nets, wire.from) ?? netAt(nets, wire.to);
  } catch {
    // A sheet that does not compile for another reason: nothing to follow, and the Run will say
    // why.
    return null;
  }
}

/** Returns the refusal shown to the user, or null when the node now carries `name`. */
export function commitNodeName(wireId: string, name: string): string | null {
  const trimmed = name.trim();
  const model = activeModelFromStore();
  const refusal = netNameRefusal(trimmed, wireId, model.wires, model.blocks);
  if (refusal) {
    useToastStore.getState().pushToast(refusal);
    return refusal;
  }
  const engine = engineIfLoaded();
  if (engine) {
    applyNodeName(wireId, trimmed, engine);
  } else {
    // The compiler is what knows the generated name, and it loads once per webview. Until it
    // has, the name waits for it rather than landing without its references.
    void initEngine().then(
      (loaded) => applyNodeName(wireId, trimmed, loaded),
      () => applyNodeName(wireId, trimmed, null),
    );
  }
  return null;
}

/** Name the node and carry the sheet's references along, as one undo step. */
function applyNodeName(
  wireId: string,
  name: string,
  engine: ReturnType<typeof engineIfLoaded>,
): void {
  const graph = useGraphStore.getState();
  const path = useUiStore.getState().hierarchyPath;
  const root = graph.document.model;
  // Only a node of the top-level sheet: that is the scope the sheet's measurements read, and a
  // node inside a subsystem reaches the netlist under a prefixed name.
  const atRoot = path.length === 0;
  const before = atRoot && engine ? compiledNodeName(root, wireId, engine) : null;
  let after: string | null = name === "" ? null : name;
  if (atRoot && engine && before !== null && after === null) {
    const cleared = structuredClone(root) as Model;
    nameNode(cleared.wires, wireId, "");
    after = compiledNodeName(cleared, wireId, engine);
  }
  let rewritten = 0;
  graph.transact("name node", () => {
    graph.mutateModelAtPath(path, (draft) => {
      nameNode(draft.wires, wireId, name);
      if (atRoot && before !== null && after !== null) {
        rewritten = renameNodeReferences(draft.simulation, before, after);
      }
    });
  });
  if (rewritten > 0 && before !== null && after !== null) {
    useToastStore
      .getState()
      .pushToast(
        `${rewritten === 1 ? "1 measurement or rule field" : `${rewritten} measurement and rule fields`} now read V(${after}) instead of V(${before}).`,
      );
  }
}
