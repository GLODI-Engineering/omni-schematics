/**
 * The Label tool's commit (#501): name the node of a wire, or say why not.
 *
 * Its own module so the gesture in `WireEdge` and the VS Code test hook drive the same code.
 */
import { useToastStore } from "../../store/toast";
import { activeModelFromStore, mutateActiveModelFromStore } from "../model-mutation";
import { nameNode, netNameRefusal } from "./net-name";

/** Returns the refusal shown to the user, or null when the node now carries `name`. */
export function commitNodeName(wireId: string, name: string): string | null {
  const trimmed = name.trim();
  const model = activeModelFromStore();
  const refusal = netNameRefusal(trimmed, wireId, model.wires, model.blocks);
  if (refusal) {
    useToastStore.getState().pushToast(refusal);
    return refusal;
  }
  mutateActiveModelFromStore("name node", (draft) => {
    nameNode(draft.wires, wireId, trimmed);
  });
  return null;
}
