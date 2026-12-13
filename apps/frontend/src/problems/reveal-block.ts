/**
 * Show a finding's block on the sheet (#555): selected, and framed with room around it.
 *
 * Reached from a click in the editor's own Problems tab, and from VS Code's Problems panel through
 * the extension's link handler. The finding may be older than the sheet in front of the user, so a
 * block the sheet no longer has is said rather than silently ignored.
 */
import { useGraphStore, useUiStore } from "../store";
import { useToastStore } from "../store/toast";

export function revealBlock(blockId: string): boolean {
  const model = useGraphStore.getState().document.model;
  if (!model.blocks.some((block) => block.id === blockId)) {
    useToastStore
      .getState()
      .pushToast(`${blockId} is not on this sheet: it may have changed since the finding.`);
    return false;
  }
  // The same request a signal located from the Waveforms list makes (#531): it brings the view
  // back to the top sheet, selects the block, and fits the view to it.
  useUiStore.getState().requestLocate({ blocks: [blockId], wires: [], frame: [blockId] });
  return true;
}
