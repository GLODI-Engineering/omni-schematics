/**
 * Message protocol between the General Simulator webviews and the VS Code
 * extension host.
 *
 * **One declaration.** This used to exist twice — here and in
 * `apps/vscode-extension/src/protocol.ts` — because the two apps build
 * separately (a Vite bundle against plain `tsc` for the Node extension host)
 * and a relative import across that boundary is rejected by the extension's
 * `rootDir`, even for a type. Resolving it as a workspace package through
 * `node_modules` is not, so both sides now import this file and the wire format
 * has a single source.
 *
 * Adding a message means editing one union. Nothing has to be kept in sync.
 */

import type { Diagnostic } from "./diagnostic";
import type { RefusalAction } from "./refusal";

export type {
  Diagnostic,
  DiagnosticSeverity,
  DiagnosticStage,
  DiagnosticWhen,
  DiagnosticWhere,
} from "./diagnostic";
export {
  DIAGNOSTIC_STAGES,
  describeDiagnostic,
  diagnosticBlocks,
  diagnosticDetail,
  readDiagnostic,
} from "./diagnostic";

export type { Refusal, RefusalAction, RefusalPart } from "./refusal";
export { describeRefusal, errorLogLine, refusalText } from "./refusal";
export type { SignalOrigin, SignalOriginFields, SignalOriginIndex } from "./signal-origins";
export {
  blocksOfTarget,
  formatBlockPath,
  indexProvenance,
  originFieldsOf,
  originsOfSignal,
} from "./signal-origins";

/** Which surface a webview is hosting. */
export type WebviewRole = "schematic" | "library" | "waveform" | "results";

/** Injected into every webview as `window.__GSIM_INIT__` before the bundle runs. */
export interface WebviewInit {
  role: WebviewRole;
  /** Present for the schematic custom editor: the `.gsim_sch` file's URI string. */
  documentUri?: string;
  /** Present for the schematic custom editor: the on-disk document contents. */
  documentText?: string;
  /** User-authored components read from the workspace before React mounts. */
  userSymbols?: unknown[];
  /**
   * Set only by the @vscode/test-electron integration harness. Installs the
   * `gsim/test/exec` handler so the extension host can drive this webview's
   * real DOM and stores from an integration test.
   */
  testMode?: boolean;
  /**
   * Whether the webview shows its own Problems tab (#409), from the
   * `omniSchematics.problems.showEditorTab` setting. Absent means shown, which is the default
   * and what the browser harness always does. The findings reach VS Code's Problems panel
   * either way (`gsim/editorProblems`); this only decides whether the webview repeats them.
   */
  showProblemsTab?: boolean;
  /**
   * Present for a schematic inside a workspace folder (#516): the folder, as the user sees it,
   * and the sheet's directory relative to it. The engine lets the sheet's build plan reach files
   * anywhere under that root and refuses a path that leaves it (gsim-core#256). Absent outside
   * every folder, which keeps the engine's old rule.
   */
  buildRoot?: BuildRoot;
}

/** What `compileIn` checks build paths against (gsim-core#256). */
export interface BuildRoot {
  /** The root as shown to the user: the workspace folder's name. */
  root: string;
  /** The sheet's directory relative to the root, `/`-separated; `""` for the root itself. */
  sheetDir: string;
}

// ---------------------------------------------------------------------------
// webview -> extension host
// ---------------------------------------------------------------------------

/**
 * One trace a probe asks for (#502): a signal of the run by its engine name, or the difference of
 * two, which the viewer computes from their samples.
 */
export interface PlotSignalSpec {
  /** The engine's name, as the run's signal list spells it: `V(n_cout_p)`, `I(l1)`. */
  name: string;
  /** For a differential probe, the two signals whose difference this is: `name` is a-b. */
  difference?: [string, string];
}

/** #502: plot these signals of run `simId` on the viewer's selected axes. */
export interface PlotSignalsRequest {
  simId: string;
  signals: PlotSignalSpec[];
  /**
   * Leave out a signal already on any axes. Set when a run replots the sheet's remembered probes,
   * so each run does not stack another copy of every probe's trace.
   */
  onlyIfAbsent?: boolean;
}

export type HostBoundMessage =
  /** The webview finished mounting and is ready to receive host messages. */
  | { type: "gsim/ready"; role: WebviewRole }
  /**
   * The in-app File actions, handed off to VS Code when the app runs inside a
   * Custom Editor. VS Code — not this app's storage adapter — owns the
   * document lifecycle there, so New/Open/Save/Close become requests for the
   * workbench's own commands. See `file/host-file-actions.ts`.
   */
  | { type: "gsim/newSchematic" }
  | { type: "gsim/openSchematic" }
  | { type: "gsim/saveDocument"; as?: boolean }
  | { type: "gsim/closeDocument" }
  /** The schematic document was edited in the webview; marks the editor dirty. */
  | { type: "gsim/documentChanged"; text: string; label: string }
  /** Reply to a `gsim/requestDocument`. */
  | { type: "gsim/documentContent"; requestId: string; text: string }
  /** A library-item drag began; the host brokers the payload to other webviews. */
  | { type: "gsim/dragStart"; blockName: string; label: string }
  /** The library-item drag ended (dropped or cancelled). */
  | { type: "gsim/dragEnd" }
  /** Click-to-insert from the library sidebar into the active schematic editor. */
  | { type: "gsim/insertBlock"; blockName: string }
  /**
   * A simulation finished; carries the sim id the waveform panel should attach to.
   *
   * `events` rides with it (#357) so the viewer can mark what the run found. It
   * travels rather than being read again because **the webview reads no event
   * stream**: the host parsed `events.jsonl` once, into the records the
   * schematic's Problems tab is already listing, and a second reader of the
   * same file is a second chance to disagree with it. The viewer is a separate
   * webview in VS Code, so the findings have to be handed to it by someone.
   */
  | { type: "gsim/simulationFinished"; simId: string }
  /**
   * Run this netlist (#159). The webview compiled it; the host runs the solver.
   *
   * The netlist travels **one way, already compiled, as a string**. Nothing is
   * passed back into the webview to ask what a block means: the engine runs
   * where it is already loaded (`engine/engine.ts`), and the host does what a
   * webview cannot — resolve a binary, spawn it, read and write files, own an
   * Output channel. That division is the decision recorded on #175, and the
   * packaging reason behind it is in `apps/vscode-extension/src/protocol.ts`.
   */
  | { type: "gsim/runSimulation"; requestId: string; request: RunRequest }
  /**
   * Stop the run with this `requestId`.
   *
   * The Stop button used to close a socket to a Python sidecar, which left the
   * solver running as that process's own child. The host holds the child
   * process now, so stopping means signalling it — and `SIGTERM` rather than
   * `SIGKILL`,
   * because the container's footer is written last and a politely killed run
   * leaves a file the reader reports as truncated rather than as rubbish.
   */
  | { type: "gsim/cancelRun"; requestId: string }
  /**
   * Lines a run produced, for the VS Code Output panel (#139).
   *
   * What the webview itself reports — a document that will not compile, an
   * empty sheet — is known only to the webview, so the host sees nothing of it
   * unless it is told. Output used to go only to the webview's own
   * bottom-panel Output tab, which is not the VS Code Output panel and is not
   * mounted in every shell. The solver's own two streams reach the channel
   * directly, because the host is what spawns it.
   */
  | { type: "gsim/output"; lines: RunOutputLine[] }
  /**
   * The sheet did not compile, so there is no run (#260).
   *
   * A compile refusal is the one code-block failure that happens entirely in the webview —
   * `gsim-core`'s own `compile()` returns `Err` and no `RunRequest` is ever posted — so the
   * host never sees it on a run transcript and its Problems-panel machinery (#237) never hears
   * about it. A define whose model parameter is missing is exactly this case, and decision
   * 0009 makes it a refusal on purpose: a block compiled without that define would disagree
   * with the circuit it is wired into, and the run would report a confident wrong answer.
   *
   * `diagnostic` is the engine's own L4 record (#356): its stable `code`, the blocks the
   * compiler says the refusal is about, and the variant's named `fields`. It replaces a
   * `blocks` list the webview used to reconstruct by running `/define '([^']+)'/` over this
   * same `message` — the regex is deleted, and so is the list. The host reads `where.blocks`
   * for the Problems entry *and* for #256's canvas marks, from this one event rather than from
   * a second one that could drift from it.
   *
   * Absent when the refusal carries no record: `loadDocument`'s own serde errors ("missing
   * field `paradigm`") are about the *call*, not about anything the user drew, and the engine
   * throws those as a plain message by design. Then there is a message and no place, which is
   * contract rule 3 — nothing is marked rather than something being guessed.
   *
   * `message` stays on the wire beside it, and stays the entry's first line. It is byte for
   * byte what the engine threw before the record existed, so a refusal with no record reads
   * exactly as it always did.
   *
   * `source` is the `.gsim_sch`'s URI, carried for the same reason `RunRequest.source` is: the
   * host places the entry on the sheet, and a compile failure arrives with no request to take
   * the document from. Absent for a sheet that has never been saved, which then has nowhere to
   * put a squiggle and keeps the output channel only.
   */
  | {
      type: "gsim/compileFailed";
      message: string;
      diagnostic?: Diagnostic;
      source?: string;
    }
  /**
   * Show the Problems panel, because the user clicked a block's fault mark (#256).
   *
   * The mark says *which block*; the panel says *what is wrong*. Clicking reveals the panel
   * rather than opening anything itself, so there is one answer to "what is wrong here" and not
   * two — the webview must not grow a second copy of the Problems panel (Invariant 0).
   */
  | { type: "gsim/showProblems" }
  /**
   * Bring the Omni Schematics output channel forward (#526). Inside VS Code the editor has no
   * Output tab of its own; the run log is the channel (#525).
   */
  | { type: "gsim/showRunOutput" }
  /** Show or hide VS Code's own panel, which is what the editor's bottom-panel key does there (#526). */
  | { type: "gsim/togglePanel" }
  /**
   * What the webview itself found wrong with the sheet (#409): the canvas port check, the
   * compiler's notes, a run's rule events -- every entry of its Problems list that the host did
   * not send it. The host publishes them on the `.gsim_sch` in VS Code's Problems panel, so the
   * two views list the same findings.
   *
   * The complete list each time, and an empty one when the sheet is clean: the host replaces
   * what it published last, so a fixed wire stops being reported.
   */
  | {
      type: "gsim/editorProblems";
      /** `blockId`: the top-level block the finding is about, when there is one (#555). */
      problems: {
        id: string;
        severity: "error" | "warning" | "info";
        message: string;
        blockId?: string;
      }[];
    }
  /**
   * Persist an authored component to `.gsim/symbols/<name>.gsim_sym` in the
   * workspace. Without this the symbol editor's output lived only in the
   * running catalog and was lost on reload.
   */
  | { type: "gsim/saveSymbol"; name: string; metadata: unknown }
  /**
   * Read a scripted block's source, so the editor can show what ports it
   * looks like it expects. The host confines the path to the workspace.
   *
   * `relativeTo` is the schematic the path was written in — a block parameter
   * is relative to the sheet, not to the workspace root, and the two are only
   * the same directory by accident. Absent, or not found there, the host falls
   * back to the workspace root, which is where this resolved before #212.
   */
  | { type: "gsim/readSource"; requestId: string; path: string; relativeTo?: string }
  /**
   * Open a scripted block's source in a VS Code text editor (#212).
   *
   * The reason the editor is in VS Code at all: a `pyfunc` is a Python file,
   * and the user wants Python tooling on it rather than a text box of our own.
   * So this asks for nothing clever — `openTextDocument` plus
   * `showTextDocument`, and the language extensions attach by file extension.
   *
   * `candidates` is a list because a `cscript` block's parameter is `lib`, a
   * compiled `.so`, and the source beside it is a convention rather than a
   * fact (see `apps/frontend/src/netlist/code-source.ts`). The host opens the
   * first that exists. `create` is the one it offers to write, with `stub` as
   * the contents — composed in the webview, which is where the knowledge of
   * what each language's entry point must look like already lives
   * (`netlist/code-ports.ts`).
   *
   * **The host decides whether the path is acceptable, not the webview.** A
   * `.gsim_sch` may have been opened from anywhere and its parameters are
   * untrusted strings; a document must not be able to make the extension open
   * or create an arbitrary file. The host confines both to the workspace, and
   * asks before opening anything outside it.
   */
  | {
      type: "gsim/openBlockSource";
      requestId: string;
      /** Only for the host's log, so a refusal names the block. */
      blockId: string;
      /** Relative to `relativeTo`, or absolute. Best first. */
      candidates: string[];
      /** Which of `candidates` to offer to create. */
      create: string;
      /** What to write when creating it. */
      stub: string;
      /** URI of the schematic the paths are relative to. */
      relativeTo?: string;
    }
  /**
   * Byte ranges of a `.gsim_samples` container (#157).
   *
   * The division this message exists for: a webview can run WebAssembly but
   * cannot read a file, and the extension host can read a file but cannot
   * load the WebAssembly — `vsce package --no-dependencies` ships no
   * `node_modules`, so a value import of a workspace package from the host
   * throws `Cannot find module` on every machine but a developer's (#175).
   *
   * So the webview plans and the host fetches. `crates/waveform-store`
   * computes which ranges a window needs from the stripe directory alone —
   * index arithmetic, with no sample value taking part — and they arrive here
   * as a list. An empty `ranges` asks only for the file's size, which is the
   * first thing a reader needs and the one number it cannot derive.
   */
  /**
   * Ask the user for a file, for a parameter the catalogue types `path` (#107).
   *
   * The webview cannot open a native dialog, so it asks the host to run
   * `showOpenDialog` and hand back what was chosen. Only the host knows the
   * window; only the user picks the file. Nothing is read here -- the answer
   * is a path, which then goes into the document like a typed one.
   *
   * The reply carries an **absolute** path. A relative one would be resolved
   * by the solver against the directory the simulation runs in, which is not
   * the directory the dialog was opened in and not the sheet's either, so the
   * picked file and the file the run reads could differ. Absolute sidesteps
   * that; a hand-typed relative path still means what it always meant, since
   * the text box is unchanged.
   *
   * `label` is the parameter's label, so the dialog can say which field is
   * being filled when several are on screen. `relativeTo` is the schematic,
   * which is where the dialog opens -- a capture usually sits beside the sheet
   * that reads it.
   */
  | { type: "gsim/pickFile"; requestId: string; label: string; relativeTo?: string }
  | { type: "gsim/readSamples"; requestId: string; request: SamplesReadRequest }
  /** Open the waveform panel. */
  | { type: "gsim/showWaveforms" }
  /**
   * #502: a probe on the sheet asks the viewer to plot some of a run's signals, on its selected
   * axes. The host forwards it to the viewer, opening one first if there is none.
   */
  | { type: "gsim/plotSignals"; request: PlotSignalsRequest }
  /**
   * #535: save an exported figure or table. A webview cannot download, so the host asks where
   * through VS Code's save dialog (the sheet's folder, the sheet's name in front of `fileName`)
   * and writes `base64`. It answers with `gsim/saveExportResult`.
   */
  | { type: "gsim/saveExport"; fileName: string; mime: string; base64: string }
  /**
   * #531: the viewer asks to show one of the run's signals on the sheet that ran. The host
   * forwards it to that schematic's editor, bringing its tab forward without taking the focus.
   */
  | { type: "gsim/locateSignal"; signalName: string }
  /**
   * #503: the viewer asks to measure one of the run's signals (a right-clicked trace or signal
   * row). The host forwards it to the editor of the sheet that ran, which adds the row to the
   * sheet's measurements and opens the panel on it. `choice` is one of the Measure menu's ids
   * (`rms`, `avg`, `min`, `max`, `pp`, `thd`, `four`, `more`); `from`/`to` the trace's visible
   * window, in seconds, when it was zoomed.
   */
  | { type: "gsim/addMeasurement"; signalName: string; choice: string; from?: number; to?: number }
  | { type: "gsim/log"; level: "info" | "warn" | "error"; message: string }
  /**
   * The webview was handed a document it could not read.
   *
   * Distinct from `gsim/log` because the two have different audiences. `gsim/log`
   * is appended to the extension's own lifecycle channel, which is closed by
   * default and right for diagnostics nobody needs unless they go looking. A file the user
   * just opened and which did not load is not that: it is the one thing they are
   * waiting to be told. Routed through `gsim/log` alone, the editor showed an
   * empty canvas and a toast saying the schematic was empty -- true of the store,
   * and the opposite of helpful (#146).
   */
  | { type: "gsim/documentUnreadable"; reason: string }
  /** Integration-harness only: reply to a `gsim/test/exec`. */
  | { type: "gsim/test/report"; requestId: string; ok: boolean; result: unknown };

/**
 * Where a line of run output came from.
 *
 * Carried so the Output panel can distinguish a compiler diagnostic from a
 * solver complaint -- they read identically as bare text and mean entirely
 * different things to whoever has to fix them.
 *
 * - `solver`  the simulation engine's own messages
 * - `build`   compiling a `cscript` / `pyblock` / `octfunc` code block
 * - `compile` turning the schematic into a netlist
 * - `editor`  the front end's own reporting, e.g. "the schematic is empty"
 *
 * `kernel` was a fifth, for the Python sidecar's own lifecycle. Nothing can
 * produce one (#162).
 */
export type RunOutputSource = "solver" | "build" | "compile" | "editor";

/** Severity, mapped onto the output channel's own levels. */
export type RunOutputSeverity = "info" | "warning" | "error";

export interface RunOutputLine {
  source: RunOutputSource;
  severity: RunOutputSeverity;
  text: string;
}

/** What became of a `gsim/openBlockSource`. */
export type OpenBlockSourceResult =
  | {
      ok: true;
      /** The path that was opened, as the host resolved it. */
      path: string;
      /** True when the file did not exist and the user agreed to create it. */
      created: boolean;
    }
  | { ok: false; reason: string };

// ---------------------------------------------------------------------------
// Running a simulation in the extension host (#159)
// ---------------------------------------------------------------------------

/**
 * What the host needs to run one analysis, and nothing more.
 *
 * `transient` is the only member because `--mode dc|transient` is the whole of
 * the solver's analysis surface and `solver-run.ts` builds a transient command
 * line. An AC sweep, a DC sweep and an operating point have no route through
 * this binary, so the editor refuses them in the webview with that as the
 * reason rather than sending something the host would have to guess at.
 */
/**
 * One code block on the sheet, and where its source is, so the host can tell whether the
 * artifact it is about to run was built from it (#235).
 *
 * The netlist cannot answer this. A `cscript` block's parameter is `lib` — a compiled library —
 * and the source is not named in the document at all, so only the webview, which holds the
 * block and this editor's convention for finding its `.c`, can say where to look. (That the
 * convention is a convention rather than a fact the document states is
 * `GLODI-Engineering/omni-schematics#222`; `inferredSource` carries that distinction through so
 * the host's message can be honest about it.)
 *
 * Paths are **relative to the schematic**, like every path a block carries, and the host
 * resolves them against the schematic's own folder — the same directory it spawns the solver in
 * (#234).
 *
 * ## This field is provisional, and `sourceCandidates` is a guess
 *
 * Say it here rather than leave it to be discovered: **`sourceCandidates` is a list the webview
 * derives by convention** (`blocks/<stem>.c`, then beside the library, then the sheet's folder,
 * then `src/`, each with a `.cpp` alternative), and a convention that travels in a protocol
 * message looks exactly like a fact to whoever reads it next. It is not a fact. A project with
 * its sources in `code/` and its artifacts in `code/runs/<case>/` matches none of those folders,
 * and this field will say so by listing candidates none of which exist.
 *
 * It shipped ahead of the tidier design on purpose: the staleness refusal removes a silent wrong
 * result today, and `GLODI-Engineering/omni-schematics#222` — the `source` parameter that would
 * make the link something the **document states** — is a cross-repo change needing a component
 * library entry in the engine and a release behind it. Blocking a wrong-answer fix on that is
 * the wrong trade.
 *
 * So: **expect this field to be replaced** by a document-stated source once #222 lands, and do
 * not build anything on it that needs `sourceCandidates` to be true rather than plausible.
 * `inferredSource` is what carries the distinction to a consumer, and the one feature built on
 * this field so far — the staleness check — says "could not find the source, and the list I
 * looked in is this editor's convention rather than something the document states" instead of
 * implying it checked.
 */
export interface RunCodeBlock {
  /** The block's id on the sheet, which is also the name the netlist gives it. */
  blockId: string;
  /** Which of the three languages, as `code-source.ts` decides it from the block type. */
  language: "c" | "python" | "octave";
  /**
   * A `cscript` block's `lib=`, as written. Absent for the other four, whose `path=` already
   * names the file the user edits, so there is no artifact to go stale against it.
   */
  artifact?: string;
  /** Where the source might be, best first. The first that exists is the one meant. */
  sourceCandidates: string[];
  /**
   * Whether `sourceCandidates` is this editor's convention rather than something the document
   * states. True for `cscript` today, and the reason a host message has to say "could not find
   * a source" rather than "the source is up to date".
   */
  inferredSource: boolean;
}

/**
 * What kind of card claimed a netlist name — `gsim-core`'s `CardRole`, flattened onto the entry.
 *
 * A `string` rather than a closed union on purpose: this travels across a process boundary from
 * an engine that may grow a sixth kind, and a consumer that only indexes by name must not be
 * made to care.
 */
export type RunProvenanceRole = string;

/** One netlist name, and the drawn object it came from. */
export interface RunProvenanceElement {
  /** The name as the **flattened** deck spells it: `Rload`, or `X1.Rload` inside an instance. */
  element: string;
  /**
   * Block ids from the top-level sheet inward. The last is the block that produced the card,
   * the ones before it are the subcircuit instances it sits inside. Never empty.
   */
  blocks: string[];
  role?: RunProvenanceRole;
  /** On a `part` only: which half of a composite — a transformer's `pri`/`sec`. */
  suffix?: string;
  /** On an `output` only: the drawn signal port the card is the value of — a sensor's `i`. */
  port?: string;
  /** The `.SUBCKT` whose body it came from; absent at the top level. */
  def?: string;
}

/** One drawn port, as a document address. */
export interface RunProvenancePort {
  blocks: string[];
  port: string;
}

/** One net, and every drawn port sitting on it. */
export interface RunProvenanceNet {
  /** The node name as the flattened deck spells it. `"0"` is the reference node. */
  net: string;
  ports: RunProvenancePort[];
}

/**
 * Which drawn block each netlist name came from: layer L0 of `general-simulator`'s output
 * contract, as `gsim-core`'s compiler emits it.
 *
 * Structurally the same as `@gensim/gsim-wasm/compile`'s `CompileProvenance`, and restated here
 * for the reason `CodeBuildPlan` is: this package is the wire, and the wire may not depend on
 * the engine bundle. The webview hands the map over untouched and the host carries it back on the
 * result, so the viewer — which is a different webview, with its own store, and which never saw
 * the compile — can resolve a signal name to a block. The host reads only `elements`, to give a
 * solve record's `where.element` its drawn block (#399).
 *
 * Absent for an imported `.cir`, which has no document behind it and therefore no L0 at all.
 * A consumer that gets none shows names and must not pretend to know components.
 */
export interface RunProvenance {
  elements?: RunProvenanceElement[];
  nets?: RunProvenanceNet[];
}

export interface RunRequest {
  /**
   * Which of the engine's two analyses to run.
   *
   * `general-simulator --mode` takes exactly these two: `transient` runs the
   * timestep loop, `dc` solves a single operating point and emits one row.
   * They are not variations on one command line -- `--tfinal` and `--dt` mean
   * nothing to `dc` -- which is why this is a discriminator and not a flag.
   */
  mode: "transient" | "dc";
  /** The netlist, as the engine compiled it. The host writes it to a file verbatim. */
  netlist: string;
  /** The transient window. Absent for `dc`, which has no window. */
  tEnd?: number;
  /** The transient step. Absent for `dc`, which takes a single solve. */
  tStep?: number;
  /**
   * Seconds of **simulated** time between checkpoints, from the analysis's `checkpoint_every`
   * (#498).
   *
   * Simulated, not wall-clock: the engine's `--checkpoint-every` counts the run's own `t`, so a
   * run asked for one every 1 ms writes at 1 ms, 2 ms and so on however long each takes. Absent
   * means no checkpoint is written, which is what every run did before this field existed.
   *
   * Only under `transient`. The engine refuses a checkpoint under `--mode dc` outright -- a
   * checkpoint is the state of a stepping run, and `dc` solves one point -- so the host does not
   * send one there.
   */
  checkpointEvery?: number;
  /**
   * Continue from the checkpoint this sheet's last run left behind, rather than starting the
   * timestep loop at `t_start` (#498).
   *
   * A flag and not a path, because the path is not the webview's to know: the checkpoint lives in
   * the run directory, which the host derives from the sheet, and a webview that named files
   * would be a second opinion about where a run's output goes. The host resolves it, and refuses
   * the run with a sentence when there is nothing to resume from.
   *
   * The engine continues **bit-identically** to a larger `--tfinal`, which is the whole value of
   * the feature: a multi-hour converter run that was closed or killed is extended rather than
   * started again. So `tEnd` must be past the point the checkpoint reached -- the engine says so
   * itself when it is not -- and the deck must be the one the checkpoint was taken from, which
   * the engine enforces with a hash rather than trusting either side.
   *
   * Absent for every run that is not an explicit resume.
   */
  resume?: boolean;
  /**
   * URI of the `.gsim_sch` this came from, when it came from one.
   *
   * A URI rather than a path because that is what the webview has
   * (`WebviewInit.documentUri`), and the host turns it into the
   * workspace-relative path the result schema asks for. A webview cannot: it
   * does not know where the workspace root is.
   */
  source?: string;
  /**
   * Analysis name recorded in the result document -- `TRAN` or `OP` -- and what
   * a reader shows. Distinct from `mode`: `mode` is the engine's command line,
   * this is the document's vocabulary, and the two need not stay in step if the
   * engine ever grows an analysis the format already names.
   */
  analysis: string;
  /**
   * The sheet's code blocks and where their sources are, so the host can refuse a run whose
   * compiled library is older than the `.c` it came from (#235).
   *
   * Optional, and absent for an imported netlist: a `.cir` opened from disk has no document
   * behind it, so there are no blocks to ask about. A host that gets no list checks nothing,
   * which is the behaviour before this field existed.
   */
  codeBlocks?: RunCodeBlock[];
  /**
   * The sheet's build, as the **same** `compile()` call that produced the netlist resolved it.
   *
   * `gsim-core`'s decision 0009: a `-D` a code block is compiled with and the number on a
   * netlist card come from one read of the parameters, which is the only arrangement under
   * which they cannot disagree. The host builds these steps before the solver, so a C block's
   * library is the one this circuit needs rather than whatever is on disk (#261).
   *
   * Absent for an imported `.cir` (no document to carry a plan) and for every sheet written
   * before 0009, which is most of them: a host that gets none builds nothing, exactly as
   * before this field existed.
   */
  codeBuild?: CodeBuildPlan;
  /**
   * The compiler's document-to-netlist map, from the **same** `compile()` call that produced the
   * netlist (#70).
   *
   * It rides out with the request and back on the result because the webview that compiles is
   * not the webview that draws: inside VS Code the schematic editor runs the compile and a
   * separate panel reads the container, so the map has to cross the host to get there. The host
   * reads it for one thing only: to lift a solve record's `where.element` to the drawn block the
   * canvas marks (#399).
   *
   * Absent for an imported `.cir`.
   */
  provenance?: RunProvenance;
  /**
   * What each signal is shown as, keyed by its engine name in lower case (#531, #532): a node
   * nobody named as the part and pin it is on, `V(C1.p)`, a branch current by its designator,
   * `I(L1)`. Built by the webview that compiled, which is the one that knows the drawing; the
   * host writes it into the result document and echoes it to the viewer. A name with no entry
   * is shown as it is. Absent for an imported `.cir`.
   */
  signalLabels?: Record<string, string>;
  /**
   * The notes the same `compile()` call returned (#525): the DC references it added, a
   * deprecated gate drive (#518). The host writes them to the Omni Schematics channel as the
   * run's compile stage. Absent for an imported `.cir`, which was not compiled here.
   */
  compileNotes?: string[];
}

/** One product of the sheet's build, as `gsim-core` resolved it. Paths are relative to the sheet. */
export interface CodeBuildStep {
  id: string;
  kind: string;
  lang: string;
  sources: string[];
  includes: string[];
  /** Flagless `NAME=VALUE` tokens in 0009 §7's canonical order; the builder adds its own flag. */
  defines: string[];
  /** `optional` defines whose parameter was absent — left out on purpose, and recorded as such. */
  omitted_defines: string[];
  flags: string[];
  libs: string[];
  needs: string[];
  /** The block's own `lib`: the one place a sheet names its artifact. */
  artifact: string;
  blocks: string[];
  /** Present exactly when a bound define resolved to a value `-D` carries badly. */
  header?: { path: string; defines: string[] };
}

/** The sheet's build, in dependency order: a step appears after everything it `needs`. */
export interface CodeBuildPlan {
  steps: CodeBuildStep[];
}

/** Why a run did not produce a result. Each needs a different thing of the user. */
export type RunFailureKind =
  /** No `general-simulator` binary anywhere the host looked. */
  | "solver-not-found"
  /** A binary was found and the spawn itself failed. */
  | "could-not-start"
  /** It ran and exited non-zero, or was killed. */
  | "failed"
  /** It was still running when the host's limit expired. */
  | "timed-out"
  /** It exited 0 and wrote no readable container, which is a bug in it or in us. */
  | "no-result";

/**
 * One rule event, as the webview needs it for the Problems panel.
 *
 * A narrowing of `event-log.ts`'s `RuleEvent`: the fields a list entry shows,
 * with the solver-step fields left behind until something seeks to them.
 */
export interface RunEventSummary {
  rule: string;
  target: string;
  severity: string;
  /** Interpolated crossing time, in seconds. Where a **marker** goes. */
  time: number;
  value: number;
  limit: number;
  unit: string;
  detail: string;
  /**
   * `"enter" | "leave" | "instant"`, as the engine spelled it (#357).
   *
   * An `enter` and the `leave` that follows it are two edges of one violation,
   * and a viewer that draws them as two unrelated marks has turned a duration
   * into a pair of instants. Absent on a record that predates this field, or
   * from an engine that writes none, in which case a reader has a mark and no
   * claim about what it bounds.
   */
  kind?: string;
  /**
   * The solver step the event was noticed in. Where a **seek** goes (#357).
   *
   * Not derivable from `time`: `time` is interpolated to the crossing, and the
   * step boundary is elsewhere. Both travel so a viewer never re-derives
   * either, which is the output contract's own instruction.
   */
  step?: number;
  /** That step's own boundary time, before interpolation. */
  stepTime?: number;
  /**
   * On a `leave`: how long the condition held, in seconds.
   *
   * `null` is "the interval is not over", which is information -- an `enter`
   * with no `leave` is a violation the run ended inside of, and its band is
   * drawn to the end of the run rather than not drawn.
   */
  duration?: number | null;
}

/**
 * One `kind=measure` result from the run's `.log` (#492), with what the deck's card says about
 * it: the unit its type and signal give, and the window it was taken over.
 */
export interface RunMeasurementResult {
  /** The `.log` key: the card's name, or `NAME_suffix` for a type with several results. */
  name: string;
  /** null when the engine wrote `nan`: the measurement could not be taken over that window. */
  value: number | null;
  /** "" when the signal is a block's output, which carries no unit. */
  unit: string;
  /** "0.02 s to 0.04 s", "at 0.01 s", or "whole run". */
  window: string;
  /** The card's `type=`, when a card names this result. */
  type?: string;
  /** The signal the card measures, as the deck spells it: `am_i`, `V(n1)` (#594). */
  signal?: string;
  /** That signal as the drawing names it, `Am1.i`, when the drawing names it otherwise. */
  signalLabel?: string;
  /** A comparison's reference signal (`ref=` of `err1`/`err2`/`error`), as the deck spells it (#109). */
  reference?: string;
  /** That reference as the drawing names it, when the drawing names it otherwise. */
  referenceLabel?: string;
  /** What a comparison's number is: "L2 norm of the difference", "RMS relative error". */
  norm?: string;
}

export type RunResult =
  | {
      ok: true;
      /** Absolute path of the `.gsim_sim_result` document the host wrote. */
      resultPath: string;
      /**
       * The same result beside the sheet, `<sheet>.gsim_sim_result` (#534), when it could be
       * written there. Absent when the setting is off, the run has no sheet, or the folder
       * refused the write.
       */
      besideResultPath?: string;
      /** Absolute path of the `.gsim_samples` container it points at. */
      samplesPath: string;
      /** Bytes that container occupies, so a reply can be reported without a second read. */
      samplesBytes: number;
      /** Samples per signal, read from the container's own footer. */
      rows: number;
      /** Signal names the container holds, in its order. */
      signals: string[];
      /**
       * Highest severity any rule event or engine L4 record reached (#390), or
       * null when the run reported none. This, not the exit status, is what decides whether the user is
       * told "finished" or "finished with errors": a run can exit 0 having
       * found a rating exceeded.
       */
      worstSeverity: "info" | "warning" | "error" | "fatal" | null;
      /** Every event the log held, capped; `eventsTotal` is the real count. */
      events: RunEventSummary[];
      eventsTotal: number;
      /**
       * The engine's L4 records from the run's event stream (#390), each `where.element` already
       * lifted to its drawn block where the compile's map names it (#399). Absent when the run
       * wrote none.
       *
       * The host turns them into VS Code's Problems entries; they ride back here so the webview's
       * own Problems tab lists the same findings (#404). The webview reads no event stream itself.
       */
      diagnostics?: Diagnostic[];
      /**
       * The compiler's map, exactly as `RunRequest.provenance` carried it in (#70).
       *
       * Echoed rather than re-derived or re-read: it is what lets a signal name out of the
       * container, and an event's `target`, be pointed back at the block the user drew. Absent
       * when the request carried none — an imported deck has no L0, and a run with no map shows
       * names rather than guessing.
       */
      provenance?: RunProvenance;
      /** `RunRequest.signalLabels`, echoed for the viewer (#531, #532). */
      signalLabels?: Record<string, string>;
      /** The run's measurement results (#492), from its `.log`. Absent when it has none. */
      measurements?: RunMeasurementResult[];
    }
  | {
      ok: false;
      kind: RunFailureKind;
      /** One line, for a toast. */
      summary: string;
      /**
       * The rest, for the Problems panel and the Output channel. A
       * `solver-not-found` carries everywhere the host looked and how to build
       * a binary, which is always the user's next question and must not be
       * flattened away.
       */
      detail?: string;
    };

// ---------------------------------------------------------------------------
// Reading a sample container the webview cannot open (#157)
// ---------------------------------------------------------------------------

/** One byte range, as `crates/waveform-store` planned it. */
export interface SamplesRange {
  /** File offset. A `number` carries any integer below 2^53, nine petabytes. */
  offset: number;
  length: number;
}

/**
 * Which bytes of which container, and how the host is to find it.
 *
 * `path` is either absolute — what `RunResult.samplesPath` carries, from a run
 * this host itself performed — or relative, in which case it is resolved
 * against the directory of `relativeTo`. The second form is what a
 * `.gsim_sim_result` holds: its `data.path` is relative to the document, and
 * resolving it is the host's job because only the host knows where that
 * document is on disk. Either way the host decides what the path means and
 * refuses one that leaves the directory it was anchored to; the webview is
 * handed documents from anywhere and is not the right place to adjudicate
 * that.
 */
export interface SamplesReadRequest {
  path: string;
  /** URI of the document `path` is relative to, when it is relative. */
  relativeTo?: string;
  /** Empty asks only for the size. */
  ranges: SamplesRange[];
}

/**
 * The bytes, base64 of each range, in the order they were asked for.
 *
 * Base64 rather than a `Uint8Array`: a webview's `postMessage` is specified in
 * terms of JSON-serialisable values, and a typed array survives the trip as an
 * object with numeric keys on some hosts and as an array on others. A window
 * at a plot's point budget is tens of kilobytes whatever the file's length —
 * that is the property the container exists for — so the third of a byte that
 * base64 adds buys a format that cannot be misread.
 */
export type SamplesReadResult =
  | { ok: true; size: number; chunks: { offset: number; base64: string }[] }
  | { ok: false; summary: string };

// ---------------------------------------------------------------------------
// extension host -> webview
// ---------------------------------------------------------------------------

export type WebviewBoundMessage =
  /**
   * The settings a webview reads, sent again whenever one changes (#409), so a change applies
   * to an open editor without reopening it.
   */
  | { type: "gsim/settings"; showProblemsTab: boolean }
  /** Replace the schematic document (initial load, revert, external file change). */
  | { type: "gsim/setDocument"; text: string }
  /** Host asks the webview to serialise its current document (save / backup). */
  | { type: "gsim/requestDocument"; requestId: string }
  /**
   * Cross-webview drag bridge: the extension host broadcasts the block being
   * dragged out of the library view so the schematic webview can complete the
   * drop. `blockName: null` means the drag ended.
   */
  | { type: "gsim/dragState"; blockName: string | null; label?: string }
  /** Insert a block into this schematic editor (relayed library click). */
  | { type: "gsim/insertBlock"; blockName: string }
  /**
   * A keyboard shortcut VS Code claimed, handed to the schematic instead.
   *
   * A webview only sees a keystroke the workbench did not take first, so every chord VS Code
   * binds at the workbench level — `Ctrl+R` is its recent-files list — never reached the
   * canvas. The extension contributes those chords with a `when` clause limited to a focused
   * schematic and relays them here.
   *
   * `chord` is the schematic keymap's own spelling, e.g. `Ctrl+Shift+R`.
   */
  | { type: "gsim/forwardedChord"; chord: string }
  | { type: "gsim/showSimulation"; simId: string }
  /** #502: a probe's request, forwarded to the viewer. */
  | { type: "gsim/plotSignals"; request: PlotSignalsRequest }
  /** #531: the viewer's request, forwarded to the editor of the sheet that ran. */
  | { type: "gsim/locateSignal"; signalName: string }
  /** #503: the viewer's Measure request, forwarded to the editor of the sheet that ran. */
  | { type: "gsim/addMeasurement"; signalName: string; choice: string; from?: number; to?: number }
  /** #555: a finding followed from VS Code's Problems panel: select its block and frame it. */
  | { type: "gsim/revealBlock"; blockId: string }
  /** #535: where an export was saved, or why not; `path` null when the user cancelled. */
  | { type: "gsim/saveExportResult"; path: string | null; error?: string }
  /**
   * The answer to a `gsim/runSimulation` (#159), which always arrives.
   *
   * One reply per request, carrying an outcome rather than resolving or
   * rejecting: every way a run can end is something the user needs told, and a
   * Run click that produces no message at all is the failure mode this whole
   * path exists to end (#130, #147).
   */
  | { type: "gsim/runResult"; requestId: string; result: RunResult }
  /**
   * The blocks the last run found fault with, for the canvas to mark (#256).
   *
   * Sent whenever the host publishes to the `DiagnosticCollection` — from the **same failures**,
   * never from a second scan of the transcript. Two readers of the same output eventually
   * disagree, and then a block is marked with no entry to explain it, or an entry names a file
   * no block admits to.
   *
   * An empty list is meaningful and is sent: it is how the marks from the previous run are
   * cleared when this one succeeds.
   */
  /**
   * A button of a refused run's notification (#539), for the webview that owns the document:
   * apply the fix, or open the place the refusal is about.
   */
  | { type: "gsim/refusalAction"; action: RefusalAction }
  | {
      type: "gsim/codeBlockFaults";
      /**
       * One entry per fault. `id` is a drawn block on the top sheet or, for a fault the compile
       * found, wherever the producer placed it. `path`, when present, is the compile's identity
       * path for a fault inside a subcircuit instance -- `["X1", "TBL"]`, outermost first (#401):
       * the webview marks the block at each open level that contains the fault, or the faulty
       * block itself, and never a block that merely shares the last id.
       */
      blocks: { id: string; severity: "error" | "warning"; path?: string[] }[];
    }
  /** The workspace's user components changed — merge them into the catalog. */
  | { type: "gsim/userSymbols"; metadata: unknown[] }
  /** A component was written to disk; carries the file it landed in. */
  | { type: "gsim/symbolSaved"; name: string; path: string }
  /** Answer to `gsim/readSource`: the file's text, or why it could not be read. */
  | { type: "gsim/sourceContent"; requestId: string; text?: string; error?: string }
  /**
   * Answer to `gsim/openBlockSource`, which always arrives.
   *
   * An outcome rather than a resolve-or-reject, for the reason `gsim/runResult`
   * gives: a double-click that produces nothing at all is indistinguishable
   * from a double-click the editor did not notice, and the user repeats it.
   */
  | { type: "gsim/blockSourceOpened"; requestId: string; result: OpenBlockSourceResult }
  /**
   * Answer to `gsim/pickFile`, which always arrives (#107).
   *
   * `path` is `null` when the user cancelled, and the field keeps whatever it
   * held -- a cancelled dialog must not clear a path somebody typed. It is
   * also `null` when there was no window to open a dialog in, for the reason
   * `gsim/blockSourceOpened` gives: a button that produces nothing at all is
   * indistinguishable from one the editor did not notice.
   */
  | { type: "gsim/filePicked"; requestId: string; path: string | null }
  /**
   * Answer to a `gsim/readSamples` (#157), which always arrives.
   *
   * An outcome rather than a resolve-or-reject, for the reason `gsim/runResult`
   * gives: a viewer waiting on bytes that never come shows an empty plot, and
   * an empty plot presented as a result is the failure FE-146 reported.
   */
  | { type: "gsim/samplesBytes"; requestId: string; result: SamplesReadResult }
  | { type: "gsim/symbolSaveFailed"; name: string; reason: string }
  /** Integration-harness only: run a probe inside this webview. */
  | { type: "gsim/test/exec"; requestId: string; op: string; args?: Record<string, unknown> };

export const GSIM_INIT_GLOBAL = "__GSIM_INIT__";

/**
 * Narrow an untrusted `message` from a webview to the protocol.
 *
 * Shape only — it asserts the envelope is an object carrying a `gsim/`-prefixed
 * `type`, not that the payload matches that type's own shape.
 */
export function isHostBoundMessage(value: unknown): value is HostBoundMessage {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { type?: unknown }).type === "string" &&
    (value as { type: string }).type.startsWith("gsim/")
  );
}
