/**
 * The Run button, end to end.
 *
 * ## Where a run happens now (#159)
 *
 * The editor compiles, the extension host runs the solver. Both halves are
 * local: `../engine/engine.ts` is `gsim-core` built to WebAssembly, and
 * `run-host.ts` posts the netlist to a host that resolves the
 * `general-simulator` binary, spawns it and writes the result document beside
 * the container it produced. Nothing in the path is a Python process, which is
 * the whole of the milestone this belongs to.
 *
 * What used to be here: a WebSocket to a kernel sidecar whose job was to find
 * that same binary, spawn it, read what it printed and time it out — 794 lines
 * of Python around a process the extension host was already placed to start.
 * Neither the sidecar nor the socket client is in the tree any more (#162), and
 * the waveform store no longer reaches for a socket to fetch a signal: the
 * viewer reads the container the solver wrote (#157).
 *
 * ## Why a click must always answer
 *
 * Run used to begin by connecting to the sidecar and returning bare if that
 * failed, with the reason going to the Output panel — which starts hidden, so
 * from the outside clicking Run did nothing at all (#130). An empty schematic
 * was not checked anywhere, so that click did nothing either, for a different
 * reason the user could not tell apart. Every path through this file ends in a
 * toast, and the host answers every request it is sent, including with "I
 * cannot find the solver, and here is everywhere I looked".
 */
import {
  describeRefusal,
  diagnosticDetail,
  readDiagnostic,
  refusalText,
} from "@gensim/webview-protocol";

import { replotProbes } from "../canvas/probe-tool";
import { compileSchematic, initEngine } from "../engine/engine";
import { getWebviewInit, postToHost } from "../ipc/vscode-host";
import { analysisOfNetlist } from "../netlist/analysis-card";
import { runCodeBlocksFor } from "../netlist/run-code-blocks";
import { publishCompilerNotes } from "../problems/compiler-notes";
import { publishRunEvents } from "../problems/run-events";
import { publishRunRecords } from "../problems/run-records";
import { plotRunContainer, runIdOf } from "../results/container-plot";
import { signalLabelsFor } from "../results/signal-labels";
import { useGraphStore, useIpcStore, useUiStore } from "../store";
import { useFaultStore } from "../store/faults";
import { useSimSettingsStore } from "../store/sim-settings";
import { useToastStore } from "../store/toast";
import { type AnalysisTiming, stepForDocument, timingForAnalysis } from "./analysis-defaults";
import { hasOwnBottomPanel, revealBottomSurface } from "./bottom-surface";
import { preferExactFix } from "./refusal-fix";
import type { CodeBuildPlan, RunProvenance, RunRequest, RunResult } from "./run-host";
import { cancelRun, requestRun } from "./run-host";
import { type RunOutputSource, reportCompileFailure, reportRunLine } from "./run-output";

/**
 * Turn the sheet into netlist text, here, with the engine.
 *
 * #158. This used to be a field on the `simulate` payload: the editor posted
 * `model` and the kernel compiled it, through a Python reimplementation of
 * work `gsim-core` already did in Rust. The editor now holds the engine itself
 * (`../engine/engine.ts`), so the thing that goes over the wire is a netlist —
 * and the compile the editor performs is literally the compile `gsim_tools`
 * performs, rather than a second program that agrees with it until it does
 * not.
 *
 * Three consequences worth stating, because each was a reported failure:
 *
 *   - a document that does not compile says so **before** the host is
 *     involved, with the engine's own message (`floating-port`,
 *     `unknown-type`), instead of arriving as a `CompileError` from a process
 *     that may not even have the compiler installed (#147);
 *   - the compiler's notes — the DC references it adds for nodes nothing else
 *     ties down — are in hand at compile time rather than riding back on a
 *     result, so they are shown whether or not the solve succeeds;
 *   - the netlist is in the Output panel for every run, not only for an
 *     imported one.
 *
 * Returns `null` when the document does not compile, having already reported
 * why. The caller stops.
 */
async function netlistForRun(): Promise<{
  netlist: string;
  codeBuild: CodeBuildPlan | null;
  /**
   * Which drawn block each netlist name came from, from this same compile (#70).
   *
   * It has to come from here and not from a second call: the map describes the deck that is
   * about to be run, and a sheet edited between two compiles would produce a map of a circuit
   * nobody solved. The same argument as `codeBuild`'s, for the same reason.
   */
  provenance: RunProvenance | null;
  /** The compile's notes, which the host writes as the run's compile stage (#525). */
  notes: string[];
} | null> {
  const model = useGraphStore.getState().document.model;
  const ipc = useIpcStore.getState();

  let engine: Awaited<ReturnType<typeof initEngine>>;
  try {
    engine = await initEngine();
  } catch (error) {
    // A webview whose CSP forbids WebAssembly, or a .vsix packaged without the
    // module. Named as its own failure because the fix is nothing to do with
    // the document or the solver.
    reportRunFailure(
      "The schematic compiler did not load",
      error instanceof Error ? error.message : String(error),
      "compile",
    );
    return null;
  }

  try {
    // The workspace folder the sheet sits in, which lets its build plan reach a shared library
    // elsewhere in it (#516); none outside every folder, or in the browser harness.
    const buildRoot = getWebviewInit()?.buildRoot;
    const { netlist, notes, codeBuild, provenance } = compileSchematic(
      engine,
      model,
      buildRoot ? { buildRoot } : {},
    );
    publishCompilerNotes(notes);
    ipc.appendOutput("── Netlist ────────────────────────────────────────");
    for (const line of netlist.split("\n")) {
      ipc.appendOutput(line);
    }
    ipc.appendOutput("");
    ipc.setLastNetlist(netlist);
    // The compile's lines in the Omni Schematics channel are the host's now (#525): it writes
    // them from `RunRequest.compileNotes` after the run's start line, so the channel reads in the
    // order things happened. Forwarding them from here put them before the start.
    return {
      netlist,
      codeBuild: (codeBuild as CodeBuildPlan | null) ?? null,
      provenance: (provenance as RunProvenance | null) ?? null,
      notes,
    };
  } catch (error) {
    // The engine's own message, plus -- since #356 -- the engine's own L4 record, which names
    // the blocks and the port as *data*. Reported as a compile failure rather than a solver
    // one: nothing was solved.
    publishCompilerNotes([]);
    const said = error instanceof Error ? error.message : String(error);
    // `gsim-core`'s L4 diagnostic, carried on the thrown `Error`'s `diagnostic` property
    // (gsim-core#156). This used to be the point where the webview ran
    // `/define '([^']+)'/` over `said` to work out which block to outline -- a guess its own
    // docstring admitted to, because the wasm boundary flattened a typed `CompileError` into a
    // sentence. The record is read instead; `null` when the refusal carries none, and then the
    // message is all there is, exactly as before.
    // #539: the exact answer first, when the record is about a node renamed from its generated
    // name; see `preferExactFix`.
    const diagnostic = preferExactFix(readDiagnostic(error), engine, model);
    // The toast gets the hint and the fields too, when there are any: the panel is two panes
    // away and `hint` is the actionable half of a refusal ("give the block a parameter named
    // 'L_f'"), so withholding it until the user finds the Problems panel is withholding the
    // answer.
    const detail = diagnostic === null ? [] : diagnosticDetail(diagnostic);
    // #539: a code the refusal table knows is said as its one-line summary, the answer in it,
    // rather than as the engine's paragraph with its fields as raw `key: value` lines.
    const refusal = describeRefusal(diagnostic, said);
    const known = refusal.fix !== undefined || refusal.open !== undefined;
    reportRunFailure(
      "The schematic did not compile",
      known
        ? refusalText(refusal.summary)
        : detail.length === 0
          ? said
          : `${said}\n\n${detail.join("\n")}`,
      "compile",
    );
    // And into VS Code's own Problems panel, where every other code-block failure already
    // lands (#237, #260). A refusal happens entirely in here -- `compile()` returns `Err` and
    // no `RunRequest` is ever posted -- so the host sees nothing of it unless it is told, and
    // a define whose parameter is missing would otherwise be a line in an output channel two
    // panes from the sheet it is about.
    reportCompileFailure(said, diagnostic, documentUri());
    return null;
  }
}

/**
 * The document this webview is editing, for the result to name.
 *
 * The URI, not the model's display name: `run.source` in a `.gsim_sim_result`
 * is specified as the workspace-relative path of the `.gsim_sch` it came from,
 * and the host is the only side that knows where the workspace root is.
 */
function documentUri(): string | undefined {
  return getWebviewInit()?.documentUri;
}

function hasValidationErrors(): boolean {
  const document = useGraphStore.getState().document;
  return document.model.wires.some((wire) => wire.from.block === wire.to.block);
}

/** True when the sheet holds at least one block for a netlist to describe. */
export function hasAnythingToSimulate(): boolean {
  const model = useGraphStore.getState().document.model;
  return (model.blocks?.length ?? 0) > 0;
}

/** How an analysis in the document maps onto the engine's command line. */
type AnalysisRoute =
  | { ok: true; mode: "transient" | "dc"; analysis: "TRAN" | "OP" }
  | { ok: false; reason: string };

/**
 * The analysis the editor is asking for, and how this solver runs it.
 *
 * `general-simulator --mode` takes `dc` or `transient` and that is the whole of
 * its analysis surface. Two of the editor's four map onto it:
 *
 *   - **TRAN** is `--mode transient`, with a window.
 *   - **OP** is `--mode dc`, which solves a single operating point and emits
 *     one row. The engine has always been able to do this; the editor simply
 *     never asked, which is the half of #184 that was a routing gap rather
 *     than a missing capability.
 *
 * The other two are not routing gaps and are still refused by name:
 *
 *   - **DC sweep** over a named source has no flag. It is a loop over `--mode
 *     dc` runs with one source edited between them, which belongs in the
 *     engine's CLI rather than being improvised here by rewriting a netlist
 *     between runs.
 *   - **AC** is not a loop over anything. The engine is a piecewise-linear
 *     time-domain solver; a small-signal frequency sweep is a different
 *     analysis, not a different output format.
 *
 * Refusing by name beats sending a transient run that would answer a question
 * nobody asked.
 */
function routeAnalysis(analysisType: string): AnalysisRoute {
  const normalised = analysisType.toUpperCase();
  if (normalised === "TRAN" || normalised === "TRANSIENT") {
    return { ok: true, mode: "transient", analysis: "TRAN" };
  }
  if (normalised === "OP") {
    return { ok: true, mode: "dc", analysis: "OP" };
  }
  const what =
    normalised === "AC"
      ? "no AC sweep: it is a piecewise-linear time-domain solver, and a small-signal " +
        "frequency sweep is a different analysis rather than a different output format"
      : "no DC sweep over a source: sweeping one means running it repeatedly with that " +
        "source edited between runs, which the engine's command line has no flag for";
  return {
    ok: false,
    reason:
      `This analysis is ${normalised}, and the general-simulator binary the editor runs has ` +
      `${what}. It runs transient and operating-point analyses; set the analysis to one of ` +
      "those, or run the deck yourself with a solver that has the one you want.",
  };
}

/**
 * Tell the user a run failed, somewhere they will actually see it.
 *
 * A failed simulation used to write "Backend error: …" to the Output panel and add a Problems
 * entry, and nothing else. Both of those live in the bottom panel, which starts hidden and is
 * not mounted in every shell at all — so a run that failed looked exactly like a run that
 * never started. Reported as: *"I click on the simulation button at the top and nothing is
 * happening"*, when the backend had in fact answered in a millisecond with a precise reason.
 *
 * The toast is the part that does not depend on a panel being mounted or open. The full text
 * still goes to Output and Problems, because a solver's answer is often many lines and a toast
 * is the wrong place to read them.
 */
function reportRunFailure(
  summary: string,
  details?: string,
  source: RunOutputSource = "solver",
): void {
  const full = details && details !== summary ? `${summary}: ${details}` : summary;
  useIpcStore.getState().appendOutput(`Backend error: ${full}`);
  // Into the VS Code Output panel too (#139), where it is visible without the
  // webview's own bottom panel being open -- which, by default, it is not.
  reportRunLine(source, "error", full);
  useIpcStore.getState().setProblems([{ id: "solver-1", severity: "error", message: full }]);
  // Inside VS Code nothing more (#526): the line above is in the channel with everything around
  // it, the host revealed that channel when the run failed (#525), and the Problems view would
  // only cover it.
  if (hasOwnBottomPanel()) useUiStore.getState().focusBottomTab("core.problems");
  // First line only: a SolverNotFound answer is a whole paragraph of build instructions,
  // and the toast's job is to say that the run failed and roughly why, not to carry all of it.
  const firstLine = full.split("\n")[0] ?? full;
  useToastStore
    .getState()
    .pushToast(
      `Simulation failed — ${firstLine}${firstLine.length < full.length ? " (see Problems)" : ""}`,
      8000,
    );
}

/**
 * Draw the container a finished run wrote (#157), where it can be seen.
 *
 * ## Which webview plots
 *
 * Inside VS Code the schematic webview hosts exactly one surface — the
 * schematic — and the viewer is a *separate* panel with its own store (see
 * `App.tsx`, which pins `surfaceId` for that reason). So a schematic webview
 * that read the container would fetch its bytes, reduce them and draw a chart
 * nobody can reach. It asks for the panel instead; the host broadcasts
 * `gsim/runResult` to every webview and replays it to a panel that opens
 * afterwards, so `vscode/waveform-main.tsx` is what reads the container there.
 *
 * Outside VS Code — the browser harness, the desktop shell — the waveform tab
 * is in this same shell, so this is the only thing that can plot and it does.
 *
 * A failure to read the container is reported and nothing else: the run itself
 * succeeded, the result is on disk and its path has already been printed, so
 * telling the user the simulation failed would be false.
 */
async function plotRunResult(result: Extract<RunResult, { ok: true }>): Promise<void> {
  const ipc = useIpcStore.getState();

  if (getWebviewInit()?.role === "schematic") {
    postToHost({ type: "gsim/showWaveforms" });
    ipc.appendOutput("Opening the waveform viewer…");
    return;
  }

  try {
    const report = await plotRunContainer(result);
    ipc.appendOutput(samplesReadLine(report));
    useIpcStore.getState().setActiveEditorTab("core.waveform");
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    ipc.appendOutput(`Could not read the result's samples: ${detail}`);
    reportRunLine("solver", "error", `could not read ${result.samplesPath}: ${detail}`);
    useToastStore
      .getState()
      .pushToast(`The run finished, but its samples could not be read — ${detail}`, 8000);
  }
}

/** What the read cost, which is the claim the container format is making. */
export function samplesReadLine(report: {
  signals: string[];
  points: number;
  bytesFetched: number;
  size: number;
}): string {
  const ratio = report.size > 0 ? (100 * report.bytesFetched) / report.size : 0;
  return (
    `Plotted ${report.signals.length} signals at ${report.points} points — ` +
    `${report.bytesFetched} of ${report.size} bytes read (${ratio.toFixed(1)}%)`
  );
}

/**
 * Send one request to the host and report whatever comes back.
 *
 * The only place a run's outcome is turned into words. It was written when
 * there were two ways to start a run, which had drifted apart in what they told
 * the user — one reported a failed run as an empty plot — and then drifted in
 * what they asked for (#361); `runRequestFor` is the same idea one layer down.
 */
async function runOnHost(request: RunRequest): Promise<void> {
  const ipc = useIpcStore.getState();
  ipc.appendOutput("── Running the solver… ────────────────────────────");
  // With the request's own window, which is what the toolbar names while it runs (#397).
  ipc.setRunStartedAt(Date.now(), {
    mode: request.mode,
    ...(request.tEnd === undefined ? {} : { tEnd: request.tEnd }),
  });
  // The webview's own Output tab, which exists again (#170) and is the only
  // one a browser-hosted shell has. Inside VS Code the host reveals its channel itself (#525).
  if (hasOwnBottomPanel()) useUiStore.getState().focusBottomTab("core.output");

  // A row's result is the last run's, so a new run starts with none (#492).
  useIpcStore.getState().setRunMeasurements(null);
  const result: RunResult = await requestRun(request);
  useIpcStore.getState().setRunStartedAt(null);

  if (!result.ok) {
    reportRunFailure(result.summary, result.detail);
    return;
  }
  // The Measurements panel shows each row's result beside it.
  useIpcStore.getState().setRunMeasurements(result.measurements ?? null);

  // Findings before the verdict: a run can exit 0 having found a rating
  // exceeded, and `worstSeverity` — not the exit status — is what decides
  // which of the two sentences below the user gets.
  // Kept for the plot as well as the panel (#357): the same findings, marked
  // where they happened. `publishRunEvents` owns the Problems entries; this
  // owns what the viewer draws, and both read one list so a mark and a line in
  // the panel can never disagree about how many there were.
  useIpcStore.getState().setRunEvents(result.events);
  publishRunEvents(result.events, {
    total: result.eventsTotal,
    // So a firing names the block the user drew and not only the card the compiler emitted
    // (#70). The reply carries the map back; `request.provenance` would do as well here, and
    // the reply is used because that is the one a result-shaped consumer has.
    provenance: result.provenance,
  });
  // And the engine's own records, which VS Code's Problems panel already lists (#404).
  publishRunRecords(result.diagnostics ?? []);

  const store = useIpcStore.getState();
  for (const text of [
    `── Simulation complete (${result.signals.length} signals, ${result.rows} samples each) ──`,
    `Result: ${result.resultPath}`,
    `Samples: ${result.samplesPath} (${result.samplesBytes} bytes)`,
  ]) {
    store.appendOutput(text);
  }
  reportRunLine("solver", "info", `result written to ${result.resultPath}`);

  // The container, on screen (#157). A completed run used to stop here: the
  // samples were in a file the webview could not open, so the result said
  // where it was and nothing drew it.
  await plotRunResult(result);
  // #532: after a run every node shows the name its column has, so the plot can be read
  // against the drawing.
  useUiStore.getState().setShowNetNames(true);
  // #502: the sheet's probes plot against this run, those placed before it included. A probe
  // that cannot plot must not take the run's own report down with it.
  try {
    replotProbes({
      simId: runIdOf(result.resultPath),
      signals: result.signals ?? [],
      provenance: result.provenance ?? null,
    });
  } catch (error) {
    reportRunLine(
      "solver",
      "warning",
      `the sheet's probes could not be plotted: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const bad = result.worstSeverity === "error" || result.worstSeverity === "fatal";
  // A severity with no rule event behind it is the engine's own record (#390) -- a
  // `sample-period-below-step` warning, say. Said, so that a run which found something is not
  // reported as one that found nothing.
  const findings =
    result.eventsTotal > 0
      ? ` — ${result.eventsTotal} finding(s), see Problems`
      : result.worstSeverity !== null
        ? ` — the engine reported ${result.worstSeverity === "warning" || result.worstSeverity === "info" ? "a warning" : "an error"}, see Problems`
        : "";
  useToastStore
    .getState()
    .pushToast(
      bad
        ? `Simulation finished with errors${findings}`
        : `Simulation finished: ${result.signals.length} signals, ${result.rows} samples${findings}`,
      bad ? 8000 : 5000,
    );
  if (bad) {
    revealBottomSurface("core.problems");
  }
}

/**
 * Run the sheet: the Run button, F5, and every test hook that starts a run.
 *
 * `analysisId` names one of the sheet's declared analyses; without it the sheet's default (or
 * its first) is run. There is one way to start a run and one place that says what it asks for
 * (`runRequestFor`), because there used to be two: a `triggerRunAnalysis(analysisId)` written
 * for a Run dropdown that this repository never had, which compiled the sheet's code-block
 * build plan and then sent the solver a request without it (#361). Two ways of starting the
 * same analysis simulated two different circuits; one way cannot.
 */
export async function triggerRun(analysisId?: string, options?: RunOptions): Promise<void> {
  // The marks describe a run that is now over (#256). Cleared here rather than when the next
  // result arrives, so the canvas does not keep claiming a fault while the fix is being run.
  useFaultStore.getState().clearFaults();
  const request = await runRequestFor(analysisId, options);
  if (request !== null) {
    await runOnHost(request);
  }
}

/**
 * The request a run sends the host, or `null` when the run stops here -- having already said
 * why: an empty sheet, a sheet that does not compile, an analysis this solver cannot run.
 *
 * Everything the host is told comes from here: the netlist, the window, the code blocks and
 * their build plan (#235, #261), the provenance map (#70).
 */
/** What a caller can ask of a run beyond which analysis it is. */
export interface RunOptions {
  /**
   * Continue from the checkpoint this sheet's last run left behind, instead of starting the
   * timestep loop at the beginning (#498).
   *
   * The host owns the path and refuses the run when there is nothing there, so this stays a
   * request rather than a claim that a checkpoint exists.
   */
  resume?: boolean;
}

async function runRequestFor(
  analysisId?: string,
  options?: RunOptions,
): Promise<RunRequest | null> {
  const importedNetlist = useIpcStore.getState().importedNetlist;

  // Checked before anything is started: there is no point spawning a solver to
  // simulate nothing, and "the schematic is empty" is a better answer than
  // whatever a solver says about a netlist with no components in it.
  if (!importedNetlist && !hasAnythingToSimulate()) {
    useToastStore
      .getState()
      .pushToast("Nothing to simulate — the schematic is empty. Add a component first.");
    reportRunLine("editor", "warning", "Nothing to simulate — the schematic is empty.");
    return null;
  }

  if (!importedNetlist && hasValidationErrors()) {
    revealBottomSurface("core.problems");
    useIpcStore
      .getState()
      .setProblems([{ id: "validation-1", severity: "error", message: "Incompatible port types" }]);
    return null;
  }

  const ipc = useIpcStore.getState();
  let netlist: string;
  let codeBuild: CodeBuildPlan | null = null;
  let provenance: RunProvenance | null = null;
  let compileNotes: string[] | null = null;
  let analysis: string;
  // The window to run over: the imported deck's own `.tran` card, or the sheet's declared
  // analysis. Never the sim-settings store's, which nothing in the UI writes (#394).
  let window: { tEnd: number; tStep: number } | null = null;
  // How often the sheet wants its state saved, when it says (#498). Only a declared analysis
  // carries one: an imported `.cir` has no document to declare it in.
  let checkpointEvery: number | undefined;

  // Compiled before the solver is touched, and this ordering is the point of
  // #158. The compiler is in the editor now, so a document that cannot
  // compile is answered by the editor — instantly, with the engine's own
  // message — rather than by starting a process, sending the document to it
  // and waiting to be told that the process has no compiler installed (#147's
  // failure, and the longest route to the shortest answer).
  if (importedNetlist) {
    // File > Import SPICE netlist… — send the file verbatim, over the window its own analysis
    // card declares (#394).
    //
    // `general-simulator` reads no analysis card: it takes its mode and window from the command
    // line. So the editor reads the card and passes what it says -- the run a SPICE user expects
    // from the deck. This used to pass the sim-settings store's window instead, which nothing in
    // the UI writes, so every imported deck ran 10 ms at 10 µs whatever its `.tran` said. A deck
    // whose window cannot be read is refused, as #244 refuses a sheet. A deck whose language this
    // engine does not speak is answered by the engine's own parse error.
    const deck = analysisOfNetlist(importedNetlist);
    if (!deck.ok) {
      reportRunFailure("This deck does not say how long to run", deck.reason, "editor");
      return null;
    }
    ipc.appendOutput("── SPICE Netlist ──────────────────────────────────");
    ipc.appendOutput(`(imported netlist, ${importedNetlist.split("\n").length} lines)`);
    for (const line of importedNetlist.split("\n")) {
      ipc.appendOutput(line);
    }
    ipc.appendOutput("");
    ipc.setLastNetlist(importedNetlist);
    netlist = importedNetlist;
    analysis = deck.type;
    if (deck.type === "TRAN") {
      window = { tEnd: deck.tEnd, tStep: deck.tStep };
      for (const note of deck.notes) {
        ipc.appendOutput(`Note: ${note}`);
        reportRunLine("editor", "info", note);
      }
    }
  } else {
    // The ordinary case: compile here, with the engine, and send the netlist.
    // Not this file's own older `generateNetlist()` — a separate, ngspice-only
    // writer that predates the general-simulator catalogue and reports every
    // general-simulator block type as "UNSUPPORTED" — but `gsim-core` itself,
    // compiled to WebAssembly (#158).
    const compiled = await netlistForRun();
    if (compiled === null) {
      return null;
    }
    netlist = compiled.netlist;
    codeBuild = compiled.codeBuild;
    provenance = compiled.provenance;
    compileNotes = compiled.notes;
    // The document's own `simulation` block, not the legacy sim-settings store.
    //
    // The Simulation panel writes analyses to the *document* (`model.simulation
    // .analyses`), and nothing in the UI writes `settings.analysisType` at all --
    // no component references it. So reading the store here meant Run ignored
    // both the analysis and the window the sheet declared: a sheet asking for an
    // operating point, or for a 20 ms window at 5 ns, got the store's defaults
    // and no indication that its own declaration had been passed over. It also
    // meant #193's period-aware step, which lives in `namedAnalysis`, never
    // reached the Run button. Part of #184.
    const declared = namedAnalysis(analysisId);
    if (!declared.ok) {
      // Refused rather than run (#244): a sheet whose `t_step` the
      // editor cannot read would otherwise run at the settings panel's step --
      // 10 us against a declared 100 ns is a 100 kHz converter sampled once per
      // switching period, always at the same phase, which draws the flat line
      // of a converged run of a dead circuit.
      reportRunFailure("This sheet does not say how long to run", declared.reason, "editor");
      return null;
    }
    analysis = declared.type;
    window = { tEnd: declared.tEnd, tStep: declared.tStep };
    checkpointEvery = declared.checkpointEvery;
  }

  const route = routeAnalysis(analysis);
  if (!route.ok) {
    reportRunFailure("This solver cannot run that analysis", route.reason);
    return null;
  }

  // The sheet's code blocks and where their sources are, so the host can refuse a run whose
  // compiled library is older than the `.c` it came from (#235). The netlist cannot carry this:
  // a `cscript` block's parameter is the *binary*, and the source is not named in the document
  // at all. Empty for an imported `.cir`, which has no document behind it.
  const codeBlocks = importedNetlist
    ? []
    : runCodeBlocksFor(useGraphStore.getState().document.model.blocks);

  return {
    mode: route.mode,
    netlist,
    ...(route.mode === "transient" && window !== null
      ? { tEnd: window.tEnd, tStep: window.tStep }
      : {}),
    // Only with a transient window, for the engine's own reason: it refuses a checkpoint under
    // `--mode dc` rather than ignoring it, because a checkpoint is the state of a stepping run
    // (#498). A sheet that declares one and is then run as an operating point is run without it.
    ...(route.mode === "transient" && checkpointEvery !== undefined ? { checkpointEvery } : {}),
    // Asked for, not asserted: the host finds the file and says so when there is none (#498).
    // Transient only, for the same reason the interval is.
    ...(route.mode === "transient" && options?.resume ? { resume: true } : {}),
    analysis: route.analysis,
    source: documentUri(),
    ...(codeBlocks.length > 0 ? { codeBlocks } : {}),
    // The sheet's build, from the same compile that produced the netlist. The host builds it
    // before the solver, so a C block's library is this circuit's rather than whatever is on
    // disk (#261). `null` for an imported deck and for a sheet with no plan.
    ...(codeBuild === null ? {} : { codeBuild }),
    // The map from this same compile, so a trace and an event can name the symbol they came
    // from (#70). `null` for an imported deck, which has no document behind it and therefore
    // no map at all -- a run with none shows names and claims no component.
    ...(provenance === null ? {} : { provenance }),
    // What each signal is shown as, in the drawing's words (#531, #532), from the same map.
    ...(provenance === null
      ? {}
      : {
          signalLabels: signalLabelsFor(useGraphStore.getState().document.model, provenance),
        }),
    // The compile's notes, for the host's compile line (#525). None for an imported deck.
    ...(compileNotes === null ? {} : { compileNotes }),
  };
}

/**
 * The analysis to run, by id, or why it cannot be run.
 *
 * Priority, unchanged: the named analysis, then the document's default (or its
 * first), then the legacy sim-settings store that a v1 document has instead of
 * a `simulation` block.
 *
 * What changed with #244 is what happens when the named analysis is there but
 * its timing is not a number: that is a refusal now, not a silent fall back to
 * the settings store's own window. The store is for a document that does not
 * declare one at all.
 */
function namedAnalysis(
  analysisId?: string,
):
  | { ok: true; type: string; tEnd: number; tStep: number; checkpointEvery?: number }
  | { ok: false; reason: string } {
  const simulation = useGraphStore.getState().document.model.simulation;
  const analyses = simulation?.analyses ?? [];
  const settings = useSimSettingsStore.getState().settings;

  if (analyses.length > 0) {
    const targetId = analysisId ?? simulation?.default_analysis ?? analyses[0]?.id;
    const analysis = analyses.find((entry) => entry.id === targetId) ?? analyses[0];
    if (analysis) {
      // A transient analysis carries both. A value that is not a number is
      // refused rather than replaced by the settings panel's own -- see
      // `timingForAnalysis` for what that substitution cost (#244).
      const timing: AnalysisTiming = timingForAnalysis(analysis);
      if (!timing.ok) {
        return timing;
      }
      return {
        ok: true,
        type: String(analysis.type ?? "TRAN"),
        tEnd: timing.tEnd,
        tStep: timing.tStep,
        ...(timing.checkpointEvery === undefined
          ? {}
          : { checkpointEvery: timing.checkpointEvery }),
      };
    }
  }
  // No `simulation` block: a v1 document, or a sheet drawn from nothing. The
  // store's step is 10 us, which samples a 100 kHz converter once per period
  // and plots a flat line -- so the sheet's own declared switching period
  // refines it when there is one (#193).
  return {
    ok: true,
    type: settings.analysisType,
    tEnd: settings.tEnd,
    tStep: stepForDocument(useGraphStore.getState().document, settings.tStep),
  };
}

/**
 * Stop the run in flight.
 *
 * The host signals the solver process. This used to close the kernel socket,
 * which left the solver running as the sidecar's own child.
 */
export function triggerCancel(): void {
  cancelRun();
}

export const run = triggerRun;
export const cancel = triggerCancel;
