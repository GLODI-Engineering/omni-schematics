import React from "react";
import ReactDOM from "react-dom/client";
/**
 * Entry point for the schematic webview hosted by the VS Code Custom Editor
 * Provider (`omniSchematics.schematic`, registered for `*.gsim_sch`).
 *
 * Responsibilities:
 * - install the cross-webview drag bridge so library drags land here,
 * - own the `.gsim_sch` document lifecycle handshake (load / dirty / save /
 *   revert) against the Custom Editor API on the host side.
 */
import { applyRefusalAction } from "../shell/refusal-action";
import { replayForwardedChord } from "./forwarded-chord";

import App from "../App";
import { installCrossWebviewDnd } from "../canvas/dnd";
import { serialize } from "../file/serializer";
import { getWebviewInit, onHostMessage, postToHost } from "../ipc/vscode-host";
import { followVsCodeTheme } from "../ipc/vscode-theme";
import { loadCatalogFromManifest } from "../library/catalog";
import { insertCatalogBlock } from "../library/insert";
import { forwardEditorProblems } from "../problems/forward-to-host";
import { revealBlock } from "../problems/reveal-block";
import { locateSignalOnSheet } from "../results/locate-on-sheet";
import { ErrorBoundary } from "../shell/ErrorBoundary";
import { type QuickMeasure, addQuickMeasurement } from "../simulation/quick-measure";
import { useGraphStore, useIpcStore, useLibraryStore, useUiStore } from "../store";
import { useFaultStore } from "../store/faults";
import { mergeUserSymbols } from "../symbol-editor/save";
import {
  currentDocumentText,
  lastSynced,
  loadDocumentTextOrReport,
  noteSynced,
  unreadableDocument,
} from "./document-load";
import { installTestHooks } from "./test-hooks";

function installDocumentBridge(): () => void {
  const unsubscribeHost = onHostMessage((message) => {
    if (message.type === "gsim/setDocument") {
      // Via the reporting wrapper: this path had no try/catch at all, so a host
      // write of an unparseable document threw inside the message handler and
      // took the rest of it with it.
      loadDocumentTextOrReport(message.text);
    } else if (message.type === "gsim/requestDocument") {
      const text = currentDocumentText();
      noteSynced(text);
      postToHost({ type: "gsim/documentContent", requestId: message.requestId, text });
    } else if (message.type === "gsim/forwardedChord") {
      // Replayed as a real keydown so it meets the same context and focus rules a typed
      // keystroke does — see forwarded-chord.ts.
      replayForwardedChord(message.chord);
    } else if (message.type === "gsim/insertBlock") {
      const metadata = useLibraryStore.getState().catalog[message.blockName];
      if (metadata) {
        insertCatalogBlock(metadata);
      }
    }
  });

  // Any graph mutation marks the VS Code editor dirty via
  // onDidChangeCustomDocument on the host side.
  const unsubscribeGraph = useGraphStore.subscribe((state, previous) => {
    if (state.document === previous.document) {
      return;
    }
    // The data-loss path, and the reason the guard is not only about saving. If the
    // file could not be read, the store holds the empty default model; a block
    // dropped on that canvas would reach the host here as the whole document and
    // mark the editor dirty with it. The user was even invited to do it, by a toast
    // reading "Nothing to simulate -- the schematic is empty. Add a component
    // first" (#146). Nothing leaves the webview while a document is unreadable.
    if (unreadableDocument() !== null) {
      return;
    }
    const text = serialize(state.document);
    if (text === lastSynced()) {
      return;
    }
    noteSynced(text);
    postToHost({
      type: "gsim/documentChanged",
      text,
      label: state.undoStack.at(-1)?.name ?? "edit",
    });
  });

  // Surface finished simulations so the waveform panel can attach to them.
  const unsubscribeIpc = useIpcStore.subscribe((state, previous) => {
    const simId = state.lastManifest?.sim_id;
    if (simId && simId !== previous.lastManifest?.sim_id) {
      // The findings ride with the sim id (#357). The viewer is another webview
      // and reads no event stream of its own, so unless they are handed over
      // here the plot has nothing to mark -- and a second reader of
      // `events.jsonl` would be a second chance to disagree with the panel.
      postToHost({ type: "gsim/simulationFinished", simId });
    }
  });

  return () => {
    unsubscribeHost();
    unsubscribeGraph();
    unsubscribeIpc();
  };
}

function boot(): void {
  followVsCodeTheme();
  installCrossWebviewDnd();

  if (Object.keys(useLibraryStore.getState().catalog).length === 0) {
    useLibraryStore.getState().setCatalog(loadCatalogFromManifest());
  }

  // User components are files in the workspace. The host reads them before
  // this bundle runs and puts them in the init payload, so they are in the
  // library from the first paint rather than popping in afterwards; the
  // subscription below keeps up with edits made on disk.
  mergeUserSymbols(getWebviewInit()?.userSymbols ?? []);
  onHostMessage((message) => {
    if (message.type === "gsim/userSymbols") {
      mergeUserSymbols(message.metadata);
    }
    // Which blocks the last run found fault with (#256), from the same failures the host put in
    // the Problems panel. The list is complete each time, including empty: that is how a clean
    // run clears the previous run's marks.
    if (message.type === "gsim/codeBlockFaults") {
      useFaultStore.getState().setFaults(message.blocks);
    }
    // #503: a trace's Measure choice in the viewer, added to this sheet's measurements.
    if (message.type === "gsim/addMeasurement") {
      addQuickMeasurement(message.choice as QuickMeasure["id"], message.signalName, {
        ...(message.from === undefined ? {} : { from: message.from }),
        ...(message.to === undefined ? {} : { to: message.to }),
      });
      return;
    }
    // #531: a signal clicked in the viewer, shown here.
    if (message.type === "gsim/locateSignal") {
      void locateSignalOnSheet(message.signalName);
    }
    // A refused run's notification button (#539): the fix, or the place to look.
    if (message.type === "gsim/revealBlock") {
      revealBlock(message.blockId);
    }
    if (message.type === "gsim/refusalAction") {
      applyRefusalAction(message.action);
    }
    // A setting changed while the editor is open (#409): applied now, not at the next reopen.
    if (message.type === "gsim/settings") {
      useUiStore.getState().setProblemsTabShown(message.showProblemsTab);
    }
  });
  useUiStore.getState().setProblemsTabShown(getWebviewInit()?.showProblemsTab ?? true);

  // Everything the webview finds wrong reaches VS Code's Problems panel too (#409), whether or
  // not its own tab is shown: that panel and its status-bar count are the product.
  forwardEditorProblems(
    (listener) =>
      useIpcStore.subscribe((state, previous) => {
        if (state.problems !== previous.problems) listener(state.problems);
      }),
    () => useIpcStore.getState().problems,
    (problems) => postToHost({ type: "gsim/editorProblems", problems }),
  );

  const init = getWebviewInit();
  if (typeof init?.documentText === "string" && init.documentText.trim().length > 0) {
    loadDocumentTextOrReport(init.documentText);
    // #568: the sheet opens framed whole, not at the origin at 100 %.
    useUiStore.getState().requestFit();
  }

  installTestHooks();

  installDocumentBridge();

  const root = document.getElementById("root");
  if (!root) throw new Error("#root element missing");

  ReactDOM.createRoot(root).render(
    <React.StrictMode>
      <ErrorBoundary label="the schematic editor">
        <App />
      </ErrorBoundary>
    </React.StrictMode>,
  );

  postToHost({ type: "gsim/ready", role: "schematic" });
}

boot();
