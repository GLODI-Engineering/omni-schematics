/**
 * From a name a run produced, back to the component the user drew (#70).
 *
 * The resolver lives in `@gensim/webview-protocol` since #360, because the extension host needs
 * the same answer when it writes a `.gsim_sim_result`; see its `signal-origins.ts` for the rules.
 * This module keeps the frontend's import path.
 */

export type { SignalOrigin, SignalOriginIndex } from "@gensim/webview-protocol";
export {
  blocksOfTarget,
  formatBlockPath,
  indexProvenance,
  originFieldsOf,
  originsOfSignal,
} from "@gensim/webview-protocol";
