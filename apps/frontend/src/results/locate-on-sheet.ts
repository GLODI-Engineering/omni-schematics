/**
 * Show a run's signal on the sheet in this editor (#531, click-to-locate).
 *
 * The names are the run's, so the map from names to drawn objects is the compile's. It is asked
 * again here rather than kept from the run: the editor that receives the request may have been
 * reopened since, and a sheet edited since the run is what the user is looking at now. A name the
 * sheet no longer has is said, not silently ignored.
 */
import type { RunProvenance } from "@gensim/webview-protocol";

import { compileSchematic, engineIfLoaded, initEngine } from "../engine/engine";
import { useGraphStore, useUiStore } from "../store";
import { useToastStore } from "../store/toast";
import { locateSignal } from "./locate-signal";

export async function locateSignalOnSheet(signalName: string): Promise<boolean> {
  const model = useGraphStore.getState().document.model;
  let provenance: RunProvenance | null = null;
  try {
    const engine = engineIfLoaded() ?? (await initEngine());
    provenance = (compileSchematic(engine, model).provenance as RunProvenance | null) ?? null;
  } catch {
    // A sheet that does not compile now: a node the user named, or a block by its id, can still
    // be found without the map.
  }
  const located = locateSignal(model, provenance, signalName);
  if (!located) {
    useToastStore
      .getState()
      .pushToast(`${signalName} is not on this sheet: it may have changed since the run.`);
    return false;
  }
  useUiStore.getState().requestLocate(located);
  return true;
}
