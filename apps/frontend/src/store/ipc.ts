import type { RunEventSummary, RunMeasurementResult, RunRequest } from "@gensim/webview-protocol";
import { create } from "zustand";

import type { DcOpEntry, SimulationManifest, WaveformSlice } from "../ipc/types";

export interface PendingRequest {
  action: string;
  startedAt: number;
}

export interface ProblemEntry {
  id: string;
  severity: "error" | "warning" | "info";
  message: string;
  /**
   * The top-level block the finding is about, when it is about one (#555): the editor's
   * Problems tab and VS Code's Problems panel select it on a click.
   */
  blockId?: string;
  /**
   * When the finding happened, in seconds, for the findings that happened at a
   * time (#357): the plot can be taken there.
   *
   * The event's interpolated crossing, which is where its marker is -- so a
   * seek lands on the mark rather than near it. Absent on a compile note or a
   * port validation, which are about a document and not about an instant.
   */
  time?: number;
}

/** A run's analysis as the request put it: a transient's window, or an operating point. */
export type RunWindow = Pick<RunRequest, "mode" | "tEnd">;

export interface IpcStoreState {
  pendingIds: Map<string, PendingRequest>;
  lastManifest: SimulationManifest | null;
  waveformSlice: WaveformSlice | null;
  dcOpTable: DcOpEntry[] | null;
  /** The shown run's measurement results (#492), from its `.log`; null when it had none. */
  runMeasurements: RunMeasurementResult[] | null;
  /**
   * What the shown run *found*, for the plot to mark (#357).
   *
   * An empty array is a run that found nothing, and draws nothing: there is no
   * badge saying so, because a plot that announces "no violations" has made a
   * claim about rules nobody may have written. The Problems panel already says
   * what was checked.
   */
  runEvents: RunEventSummary[];
  output: string[];
  problems: ProblemEntry[];
  activeEditorTabId: string;
  /**
   * When the run in flight started, as `Date.now()`, or null when none is.
   *
   * Wall-clock, and deliberately not simulated time: simulated progress is
   * the number a user wants and nothing can supply it, while elapsed time is
   * something this process genuinely knows. It is also the busy marker a run
   * sets on its way out of `triggerRun`.
   */
  runStartedAt: number | null;
  /**
   * What the run in flight was asked to simulate, or null when none is (#397).
   *
   * The request's own `mode` and `tEnd`, set with `runStartedAt` and cleared with it. The
   * sim-settings store is not this: nothing in the UI writes it, a sheet runs its declared
   * analysis and an imported deck runs its `.tran` card (#394), so the store's 10 ms named a
   * window no run used.
   */
  runWindow: RunWindow | null;
  /** The exact netlist text last sent to the backend (schematic-generated or imported). */
  lastNetlist: string | null;
  /**
   * When set, triggerRun() sends this text directly instead of generating a
   * netlist from the schematic. Set by File > Import SPICE netlist…, cleared by
   * `file.clear-imported-netlist` or the banner the override now shows (#340).
   */
  importedNetlist: string | null;
  /**
   * What the imported deck was called, so the override can say which file superseded the
   * sheet rather than only that one did. Null whenever `importedNetlist` is.
   */
  importedNetlistName: string | null;
  setPending: (id: string, request: PendingRequest) => void;
  clearPending: (id: string) => void;
  setLastManifest: (manifest: SimulationManifest | null) => void;
  setWaveformSlice: (slice: WaveformSlice | null) => void;
  setDcOpTable: (table: DcOpEntry[] | null) => void;
  setRunMeasurements: (measurements: RunMeasurementResult[] | null) => void;
  setRunEvents: (events: readonly RunEventSummary[]) => void;
  appendOutput: (line: string) => void;
  setProblems: (problems: ProblemEntry[]) => void;
  setActiveEditorTab: (id: string) => void;
  /** Marks a run started, with what it simulates, or (with `null`) none in flight. */
  setRunStartedAt: (at: number | null, window?: RunWindow) => void;
  setLastNetlist: (netlist: string | null) => void;
  setImportedNetlist: (netlist: string | null, name?: string | null) => void;
  /**
   * Called from file/file-ops.ts on New/Open/Open-by-id. Simulation state
   * (the run in flight, the manifest, the netlist, the problems) belongs to
   * whichever model produced it — opening a different model must not leave
   * the Run button stuck showing "Stop" for a run against a model that is no
   * longer even loaded, nor show stale results or errors from the model just
   * left behind.
   *
   * `runStartedAt` is the stuck-busy marker it clears. It used to clear a
   * `status` of `"busy"` as well, and leave a kernel's own
   * disconnected/connecting/error state alone; there is no kernel to have one
   * (#162), and a run in flight is the only busy there is.
   */
  resetForNewModel: () => void;
}

export const useIpcStore = create<IpcStoreState>((set) => ({
  pendingIds: new Map<string, PendingRequest>(),
  lastManifest: null,
  waveformSlice: null,
  dcOpTable: null,
  runMeasurements: null,
  runEvents: [],
  output: [],
  problems: [],
  activeEditorTabId: "core.schematic",
  runStartedAt: null,
  runWindow: null,
  lastNetlist: null,
  importedNetlist: null,
  importedNetlistName: null,
  setPending: (id, request) => {
    set((state) => {
      const pendingIds = new Map(state.pendingIds);
      pendingIds.set(id, request);
      return { pendingIds };
    });
  },
  clearPending: (id) => {
    set((state) => {
      const pendingIds = new Map(state.pendingIds);
      pendingIds.delete(id);
      return { pendingIds };
    });
  },
  setLastManifest: (lastManifest) => {
    set({ lastManifest });
  },
  setWaveformSlice: (waveformSlice) => {
    set({ waveformSlice });
  },
  setDcOpTable: (dcOpTable) => {
    set({ dcOpTable });
  },
  setRunEvents: (events) => {
    set({ runEvents: [...events] });
    // Readable from the UI harness, the way `__gensim_charts` is: a scenario
    // that finds no mark on the plot has to be able to tell "the findings never
    // arrived" from "they arrived and were not drawn", and the two have
    // different causes in different processes.
    (globalThis as { __gensim_run_events?: readonly RunEventSummary[] }).__gensim_run_events =
      events;
  },

  setRunMeasurements: (measurements) => {
    set({ runMeasurements: measurements && measurements.length > 0 ? measurements : null });
  },
  appendOutput: (line) => {
    set((state) => ({ output: [...state.output, line] }));
  },
  setProblems: (problems) => {
    set({ problems });
  },
  setActiveEditorTab: (id) => {
    set({ activeEditorTabId: id });
  },
  setRunStartedAt: (runStartedAt, window) => {
    set({ runStartedAt, runWindow: runStartedAt === null ? null : (window ?? null) });
  },
  setLastNetlist: (lastNetlist) => {
    set({ lastNetlist });
  },
  setImportedNetlist: (importedNetlist, name = null) => {
    // The name goes with the text: clearing one must never leave the other behind, or the
    // banner would name a deck that is no longer overriding anything.
    set({ importedNetlist, importedNetlistName: importedNetlist === null ? null : name });
  },
  resetForNewModel: () => {
    set({
      runStartedAt: null,
      runWindow: null,
      lastManifest: null,
      lastNetlist: null,
      importedNetlist: null,
      importedNetlistName: null,
      dcOpTable: null,
      runMeasurements: null,
      runEvents: [],
      problems: [],
    });
  },
}));
