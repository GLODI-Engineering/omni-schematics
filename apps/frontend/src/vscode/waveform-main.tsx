/**
 * Entry point for the waveform/results webview panel.
 *
 * This is a *panel* opened by the `General Simulator: Show Waveforms` command
 * and not a file-backed Custom Editor, because what it shows is not one file.
 * A run writes `.gsim/runs/<run id>/` beside the schematic (#159) and the
 * picture is made from two of the files in there — the `.gsim_samples`
 * container and the `.gsim_sim_result` that indexes it — so there is no single
 * thing in the Explorer to double-click, and VS Code's dirty/save/revert
 * lifecycle would be a lie for read-only derived data. The
 * `.gsim_sim_result` *is* a document, and it has its own read-only Custom
 * Editor (`resultsEditor.ts`); this panel is where a run that just finished
 * becomes a picture without being opened by hand.
 */
import React from "react";
import ReactDOM from "react-dom/client";

import { onHostMessage, postToHost } from "../ipc/vscode-host";
import { followVsCodeTheme } from "../ipc/vscode-theme";
import { plotRunContainer } from "../results/container-plot";
import { ErrorBoundary } from "../shell/ErrorBoundary";
import { ToastHost } from "../shell/ToastHost";
import { useIpcStore } from "../store";
import { useToastStore } from "../store/toast";
import { WaveformTab } from "../waveform/WaveformTab";
import { applyPlotRequest } from "../waveform/plot-request";
import { installWaveformRenderHook } from "../waveform/render-hook";
import { installTestHooks } from "./test-hooks";

import "../styles/app.css";

function boot(): void {
  followVsCodeTheme();

  onHostMessage((message) => {
    /**
     * A run finished, so plot its container (#157).
     *
     * This panel is where a run becomes a picture inside VS Code. The run is
     * triggered in the *schematic* webview, which hosts only the schematic and
     * has a store of its own, so it asks for this panel instead of drawing
     * where nothing can be seen. `gsim/runResult` is broadcast to every
     * webview and the host replays the last one to a panel that opens
     * afterwards, so both orderings land here.
     *
     * Nothing is parsed out of the `.gsim_sim_result`: the reply names the
     * container, and the container is self-describing — its prologue carries
     * the signal names, their count and the sweep extent, which is what
     * labels the axes before a sample is fetched.
     */
    if (message.type === "gsim/runResult" && message.result.ok) {
      const result = message.result;
      // #492: the run's measurement results, beside its traces.
      useIpcStore.getState().setRunMeasurements(result.measurements ?? null);
      // #357: and what it found, for the plot to mark. From the run result
      // rather than a message of its own: this is the message the viewer is
      // guaranteed -- broadcast on every run and replayed to a panel opened
      // afterwards -- and it is the same list the Problems panel is built
      // from, so a mark and a panel line cannot disagree about how many there
      // were. The viewer reads no event stream of its own.
      useIpcStore.getState().setRunEvents(result.events ?? []);
      void plotRunContainer(result).catch((error: unknown) => {
        postToHost({
          type: "gsim/log",
          level: "error",
          message:
            `Could not read ${result.samplesPath}: ` +
            `${error instanceof Error ? error.message : String(error)}`,
        });
      });
      return;
    }

    // #502: a probe on the sheet asks for traces on the selected axes.
    if (message.type === "gsim/plotSignals") {
      void applyPlotRequest(message.request).then((outcome) => {
        if (outcome.missing.length === 0) return;
        postToHost({
          type: "gsim/log",
          level: "warn",
          message: `A probe asked for ${outcome.missing.join(", ")}, which the run does not have.`,
        });
      });
      return;
    }

    // #535: where an export went, said in a toast; a cancelled dialog says nothing.
    if (message.type === "gsim/saveExportResult") {
      if (message.error) {
        useToastStore.getState().pushToast(`The export was not saved: ${message.error}`, 8000);
      } else if (message.path) {
        useToastStore.getState().pushToast(`Saved ${message.path}`, 5000);
      }
      return;
    }

    if (message.type === "gsim/showSimulation") {
      const current = useIpcStore.getState().lastManifest;
      if (current?.sim_id !== message.simId) {
        useIpcStore.getState().setLastManifest({
          sim_id: message.simId,
          signals: [],
          t_start: 0,
          t_end: 0,
        });
      }
    }
  });

  installTestHooks();
  installWaveformRenderHook();

  const root = document.getElementById("root");
  if (!root) throw new Error("#root element missing");

  ReactDOM.createRoot(root).render(
    <React.StrictMode>
      <ErrorBoundary label="the waveform viewer">
        <WaveformTab />
        {/* #535: where an export was saved, or why not. */}
        <ToastHost />
      </ErrorBoundary>
    </React.StrictMode>,
  );

  postToHost({ type: "gsim/ready", role: "waveform" });
}

boot();
