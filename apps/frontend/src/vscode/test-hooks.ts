/**
 * Integration-harness probes, installed only when the extension host sets
 * `__GSIM_INIT__.testMode` (it does that solely under
 * `@vscode/test-electron`, gated on the `GSIM_INTEGRATION_TEST` env var).
 *
 * These let an integration test reach into a *real* webview — real Chromium,
 * real bundle, real React tree, real zustand stores — and assert on concrete
 * state rather than on the absence of errors in a log. Every probe travels the
 * production `postMessage` path through `GsimHost`, so the harness exercises
 * the same fan-out the product uses.
 */
import { getActiveDragBlock, setActiveDragBlock } from "../canvas/dnd";
import { commitNodeName } from "../canvas/edges/commit-node-name";
import { openBlockSource } from "../canvas/open-block-source";
import { readProbes, writeProbes } from "../canvas/probes";
import { serialize } from "../file/serializer";
import {
  getWebviewInit,
  postToHost,
  requestOpenBlockSource,
  requestSource,
} from "../ipc/vscode-host";
import {
  containerBytesFetched,
  containerLastWindowBytes,
  exactSamples,
  requestContainerWindow,
} from "../results/container-plot";
import { type RunOutputLine, reportRunOutput } from "../shell/run-output";
import { useGraphStore, useIpcStore, useLibraryStore, useUiStore } from "../store";
import { portCenterForWireEndpoint } from "../store/graph";
import { useToastStore } from "../store/toast";
import { useWaveformStore } from "../store/waveform";

type Probe = (args: Record<string, unknown>) => unknown;

function el(selector: string): Element | null {
  return document.querySelector(selector);
}

/**
 * Dispatch a real `drop` DragEvent on the canvas, with an *empty*
 * `DataTransfer` — exactly the situation a cross-webview drag produces, where
 * `getData()` yields nothing and the payload must come from the extension
 * host's `gsim/dragState` broadcast.
 */
function dispatchCanvasDrop(args: Record<string, unknown>): unknown {
  const target = el(".canvas-flow") as HTMLElement | null;
  if (!target) {
    throw new Error("canvas-flow element not present");
  }
  const rect = target.getBoundingClientRect();
  const clientX = typeof args.clientX === "number" ? args.clientX : rect.left + 120;
  const clientY = typeof args.clientY === "number" ? args.clientY : rect.top + 120;

  const before = useGraphStore.getState().document.model.blocks.length;
  const event = new DragEvent("drop", {
    bubbles: true,
    cancelable: true,
    clientX,
    clientY,
    dataTransfer: new DataTransfer(),
  });
  target.dispatchEvent(event);
  const after = useGraphStore.getState().document.model.blocks.length;

  return {
    before,
    after,
    inserted: after - before,
    lastBlockType: useGraphStore.getState().document.model.blocks.at(-1)?.type ?? null,
    canvasRect: { width: rect.width, height: rect.height },
  };
}

/**
 * Drag a component out of the *toolbar* and drop it on the canvas, inside
 * this one webview.
 *
 * Distinct from `dispatchCanvasDrop`, which models the cross-webview case
 * with an empty DataTransfer and the payload arriving through the host. Here
 * source and target are in the same document, so the whole gesture —
 * `dragstart`, `dragover`, `drop` — shares one DataTransfer, which is what a
 * hand produces and what the toolbar had no handler for until #3.
 */
function dispatchToolbarDrag(args: Record<string, unknown>): unknown {
  const button = el(".schematic-toolbar__component") as HTMLElement | null;
  const target = el(".canvas-flow") as HTMLElement | null;
  if (!button) throw new Error("no toolbar component button present");
  if (!target) throw new Error("canvas-flow element not present");

  const rect = target.getBoundingClientRect();
  const clientX = typeof args.clientX === "number" ? args.clientX : rect.left + 200;
  const clientY = typeof args.clientY === "number" ? args.clientY : rect.top + 160;

  const before = useGraphStore.getState().document.model.blocks.length;
  const transfer = new DataTransfer();

  button.dispatchEvent(
    new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: transfer }),
  );
  const draggedAfterStart = getActiveDragBlock();

  target.dispatchEvent(
    new DragEvent("dragover", {
      bubbles: true,
      cancelable: true,
      clientX,
      clientY,
      dataTransfer: transfer,
    }),
  );
  target.dispatchEvent(
    new DragEvent("drop", {
      bubbles: true,
      cancelable: true,
      clientX,
      clientY,
      dataTransfer: transfer,
    }),
  );

  const after = useGraphStore.getState().document.model.blocks.length;
  return {
    before,
    after,
    inserted: after - before,
    lastBlockType: useGraphStore.getState().document.model.blocks.at(-1)?.type ?? null,
    // Proof the fix is in this build at all, rather than the drag merely
    // failing for some other reason.
    draggableAttr: button.getAttribute("draggable"),
    draggedAfterStart,
  };
}

/**
 * Ask the extension host for a workspace file, the way the inspector does
 * when it offers to read a scripted block's ports from its source.
 *
 * Exists so the host half of that round trip can be tested at all: the
 * browser suite has no extension host, so without this the file read, the
 * workspace confinement and the reply are covered by nothing.
 */
async function readSourceProbe(args: Record<string, unknown>): Promise<unknown> {
  const path = typeof args.path === "string" ? args.path : "";
  const text = await requestSource(path, 10_000);
  return { ok: text !== null, length: text?.length ?? 0, text: text?.slice(0, 400) ?? null };
}

/**
 * What the waveform viewer is actually showing, read off the live charts.
 *
 * `__gensim_charts` is the map of mounted uPlot instances — the real ones,
 * drawing into a real canvas in a real Chromium. Reading `chart.data` is the
 * one way to assert that the points the container gave up reached the plot,
 * rather than that a store was written to. Peaks are reported per series
 * because losing one is the failure that matters in power electronics (#157):
 * a transient one sample wide is the thing that destroys the device.
 */
function waveformReport(): unknown {
  const store = useWaveformStore.getState();
  const charts = (globalThis as { __gensim_charts?: Map<string, { data: unknown[] }> })
    .__gensim_charts;

  const traces: {
    axesId: string;
    series: number;
    points: number;
    peaks: { min: number; max: number }[];
  }[] = [];
  for (const [axesId, chart] of charts ?? []) {
    const data = chart.data as (Float64Array | number[])[];
    const peaks = data.slice(1).map((series) => {
      let min = Number.POSITIVE_INFINITY;
      let max = Number.NEGATIVE_INFINITY;
      for (let i = 0; i < series.length; i++) {
        const value = series[i] as number;
        if (!Number.isFinite(value)) continue;
        if (value < min) min = value;
        if (value > max) max = value;
      }
      return { min, max };
    });
    traces.push({
      axesId,
      series: Math.max(0, data.length - 1),
      points: (data[0] as { length: number } | undefined)?.length ?? 0,
      peaks,
    });
  }

  return {
    simId: store.currentSimId,
    figures: store.figures.size,
    axes: store.axes.size,
    cached: [...store.signalCache.entries()].map(([key, signal]) => ({
      key,
      samples: signal.values.length,
      unit: signal.unit,
      quantity: signal.quantity,
    })),
    // Cumulative, and the per-window cost beside it: a session's every read
    // added up will exceed a short container, while one window never does.
    bytesFetched: containerBytesFetched(store.currentSimId ?? ""),
    lastWindowBytes: containerLastWindowBytes(store.currentSimId ?? ""),
    traces,
  };
}

/** For each block id, whether its node is drawn wholly inside the canvas (#568). */
function blocksOnScreen(ids: readonly string[]): Record<string, boolean> {
  const pane = document.querySelector(".react-flow")?.getBoundingClientRect();
  const out: Record<string, boolean> = {};
  for (const id of ids) {
    const node = document
      .querySelector(`.react-flow__node[data-id="${CSS.escape(id)}"]`)
      ?.getBoundingClientRect();
    out[id] =
      !!pane &&
      !!node &&
      node.left >= pane.left &&
      node.right <= pane.right &&
      node.top >= pane.top &&
      node.bottom <= pane.bottom;
  }
  return out;
}

/** The port `misportWire` replaced, to put back (#555). */
let misported: { wireId: string; end: "from" | "to"; port: string } | null = null;

const PROBES: Record<string, Probe> = {
  /**
   * What the viewer is drawing, from the live charts (#157).
   *
   * Only a real webview has a uPlot instance with data in it, so this is the
   * one place "the run plotted" can be asserted rather than inferred from a
   * store write.
   */
  waveform: () => waveformReport(),

  /**
   * Zoom one axes to a fraction of the run's extent and report what that cost.
   *
   * The claim the container format makes, measured: a narrower window fetches
   * fewer bytes than the whole extent does, because which ranges a window
   * needs is decided from the stripe directory and index arithmetic rather
   * than by reading the file.
   */
  zoomWaveform: async (args: Record<string, unknown>) => {
    const fraction = typeof args.fraction === "number" ? args.fraction : 0.1;
    const maxPoints = typeof args.maxPoints === "number" ? args.maxPoints : 3000;
    const store = useWaveformStore.getState();
    const simId = store.currentSimId ?? "";

    const refs = [...store.axes.values()].flatMap((axes) => axes.signals);
    const signal =
      refs.length > 0 ? store.signalCache.get(`${simId}::${refs[0]?.signalName}`) : undefined;
    const time = signal?.time;
    if (!time || time.length < 2) {
      throw new Error("no cached signal to take an extent from");
    }
    const from = time[0] as number;
    const to = time[time.length - 1] as number;
    const span = (to - from) * fraction;

    const before = containerBytesFetched(simId);
    const fetched = await requestContainerWindow(refs, [from, from + span], maxPoints);
    return {
      window: [from, from + span],
      extent: [from, to],
      fraction,
      maxPoints,
      bytesFetched: fetched,
      totalBefore: before,
      totalAfter: containerBytesFetched(simId),
      report: waveformReport(),
    };
  },

  /**
   * #533: plot one signal, zoom its axes to `[from, to]`, and read back what the measurement strip
   * says once it has settled: the span it names and the RMS it shows. `reference` is the RMS over
   * the same span from a read of the whole run, filtered by time here, so it does not share the
   * window read the strip makes.
   */
  stripAfterZoom: async (args: Record<string, unknown>) => {
    const name = String(args.signal ?? "");
    const from = Number(args.from);
    const to = Number(args.to);
    const store = useWaveformStore.getState();
    const simId = store.currentSimId ?? "";
    const axesId = [...store.axes.keys()][0];
    if (!axesId) throw new Error("no axes");
    store.resetAxesSignals(axesId, [{ simId, signalName: name }]);
    // The chart is rebuilt for the new signal. The zoom is set at once, before the rebuild has
    // reported its own range: since #559 the rebuilt chart keeps it rather than writing the whole
    // run back over it, so it must hold without being set again.
    useWaveformStore.getState().setAxesZoom(axesId, from, to);
    const kept = () => {
      const axes = useWaveformStore.getState().axes.get(axesId);
      return axes?.xMin === from && axes?.xMax === to;
    };
    for (let tick = 0; tick < 10; tick += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      if (!kept()) throw new Error("the zoom was undone by the rebuilt chart (#559)");
    }

    const whole = await exactSamples(simId, [name], null);
    const values = whole?.columns.get(name);
    if (!whole || !values) throw new Error(`no container read for ${name}`);
    let sum = 0;
    let n = 0;
    whole.time.forEach((t, index) => {
      if (t < from || t > to) return;
      const value = values[index] as number;
      sum += value * value;
      n += 1;
    });
    const reference = Math.sqrt(sum / n);

    const strip = () => {
      const table = document.querySelector(".measurements-bar__table");
      const headers = [...(table?.querySelectorAll("thead th") ?? [])].map((th) => th.textContent);
      const row = table?.querySelector("tbody tr");
      const cells = [...(row?.querySelectorAll("th, td") ?? [])].map((c) => c.textContent ?? "");
      return {
        span: document.querySelector('[data-testid="measurement-span"]')?.textContent ?? "",
        rms: cells[headers.indexOf("RMS")] ?? "",
      };
    };
    let read = strip();
    const deadline = performance.now() + 5000;
    let last = "";
    while (performance.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      read = strip();
      if (read.span.startsWith("View ") && read.rms && `${read.span}|${read.rms}` === last) break;
      last = `${read.span}|${read.rms}`;
    }
    return { ...read, reference, samples: n, rows: whole.time.length };
  },

  /**
   * #530: press a fit gesture the way a person does, then count what the charts do for `ms`.
   * `instances` is how many chart objects were live (a re-init makes a new one), `draws` how many
   * times any of them drew, and `scales` the x range each ends on. A plot that settles draws a few
   * times while the fit and its window read land, then not at all.
   */
  fitSettles: async (args: Record<string, unknown>) => {
    const gesture = typeof args.gesture === "string" ? args.gesture : "fit-x";
    const settleMs = typeof args.settleMs === "number" ? args.settleMs : 1500;
    const watchMs = typeof args.watchMs === "number" ? args.watchMs : 1500;
    type Chart = {
      hooks: Record<string, Array<() => void>>;
      scales: Record<string, { min?: number; max?: number }>;
      over: HTMLElement;
    };
    const charts = () =>
      (globalThis as { __gensim_charts?: Map<string, Chart> }).__gensim_charts ??
      new Map<string, Chart>();
    const seen = new Set<Chart>();
    let draws = 0;
    const hook = () => {
      for (const chart of charts().values()) {
        if (seen.has(chart)) continue;
        seen.add(chart);
        chart.hooks.draw = chart.hooks.draw ?? [];
        chart.hooks.draw.push(() => {
          draws += 1;
        });
      }
    };
    const watch = async (ms: number) => {
      const end = performance.now() + ms;
      while (performance.now() < end) {
        hook();
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    };
    // The owner's case: these signals together on the first axes, two units on one chart.
    if (Array.isArray(args.plot)) {
      const store = useWaveformStore.getState();
      const simId = store.currentSimId ?? "";
      const first = [...store.axes.keys()][0];
      if (first) {
        store.resetAxesSignals(
          first,
          (args.plot as string[]).map((signalName) => ({ simId, signalName })),
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    hook();
    if (gesture === "idle") {
      // Nothing pressed: the owner saw the plot flicker like this too (#530).
    } else if (gesture === "fit-x" || gesture === "fit-y") {
      const label = gesture === "fit-x" ? "Fit all axes horizontally" : "Fit all axes vertically";
      const button = document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
      if (!button) throw new Error(`no "${label}" button`);
      button.click();
    } else {
      const first = [...charts().values()][0];
      if (!first) throw new Error("no chart to gesture on");
      const box = first.over.getBoundingClientRect();
      const at = {
        clientX: box.left + box.width / 2,
        clientY: box.top + box.height / 2,
        bubbles: true,
      };
      if (gesture === "dblclick") first.over.dispatchEvent(new MouseEvent("dblclick", at));
      else
        first.over.dispatchEvent(
          new WheelEvent("wheel", { ...at, deltaY: -120, cancelable: true }),
        );
    }
    await watch(settleMs);
    const landed = { instances: seen.size, draws };
    seen.clear();
    draws = 0;
    await watch(watchMs);
    return {
      landed,
      quiet: { instances: seen.size, draws },
      scales: [...charts().values()].map((chart) => [chart.scales.x?.min, chart.scales.x?.max]),
    };
  },

  /** The whole extent again, at the same budget, for the comparison above. */
  fullWaveform: async (args: Record<string, unknown>) => {
    const maxPoints = typeof args.maxPoints === "number" ? args.maxPoints : 3000;
    const store = useWaveformStore.getState();
    const simId = store.currentSimId ?? "";
    const refs = [...store.axes.values()].flatMap((axes) => axes.signals);
    const fetched = await requestContainerWindow(refs, null, maxPoints);
    return {
      maxPoints,
      bytesFetched: fetched,
      total: containerBytesFetched(simId),
      report: waveformReport(),
    };
  },

  /**
   * Emit labelled run output, so the webview -> host -> Output panel path can
   * be tested end to end (#139).
   *
   * Exists because nothing else can reach it: the browser suite has no
   * extension host, and VS Code offers no API to read an output channel back,
   * so without driving the real path from inside a real webview this feature
   * would be covered only by unit tests of its two halves.
   */
  emitRunOutput: (args: Record<string, unknown>) => {
    const lines = Array.isArray(args.lines) ? (args.lines as RunOutputLine[]) : [];
    reportRunOutput(lines);
    return { sent: lines.length };
  },

  /**
   * Press Run, for real, and report what the editor was left saying (#159).
   *
   * The production path, nothing stubbed: the engine compiles this webview's
   * document to a netlist in WebAssembly, `gsim/runSimulation` crosses the
   * real webview boundary, the extension host resolves the
   * `general-simulator` binary and spawns it, and the reply comes back on
   * `gsim/runResult`. Only a real VS Code has that boundary and only a real
   * host can spawn a process, so this is the one place the whole of Run is
   * exercised at once.
   *
   * What comes back is what a user would see: the toasts, the Output tab's
   * lines and the Problems entries. The files the run left on disk are
   * asserted by the test, from the workspace, which is the half a webview
   * cannot see.
   */
  run: async (args: Record<string, unknown>) => {
    useToastStore.setState({ toasts: [] });
    // A longer, finer run when the test asks for one. The container's stripes
    // are a fixed number of rows, so a 1,000-sample run is a *single* stripe
    // and every window of it reads that one stripe -- true, and useless for
    // asserting that a narrower window costs less.
    //
    // Written to the *document*, which is where the Simulation panel writes and
    // where `triggerRun` now reads (#184). This used to set the sim-settings
    // store and claim in a comment that it was "the same rung the Simulation
    // panel sets" -- it was not: no component writes `analysisType` at all, and
    // the panel edits `model.simulation.analyses`. The hook now drives the same
    // path a person does.
    if (typeof args.tEnd === "number" && typeof args.tStep === "number") {
      const graph = useGraphStore.getState();
      const simulation = graph.document.model.simulation ?? {};
      graph.setSimulation({
        ...simulation,
        default_analysis: "test_tran",
        analyses: [{ id: "test_tran", type: "TRAN", t_end: args.tEnd, t_step: args.tStep }],
      } as never);
    }
    // #492: a sheet's measurements, written where the Measurements editor writes them.
    if (Array.isArray(args.measurements)) {
      const graph = useGraphStore.getState();
      const simulation = graph.document.model.simulation ?? {};
      graph.setSimulation({ ...simulation, measurements: args.measurements } as never);
    }
    const { triggerRun } = await import("../shell/run");
    await triggerRun();
    return {
      toasts: useToastStore.getState().toasts.map((toast) => toast.message),
      output: useIpcStore.getState().output,
      problems: useIpcStore
        .getState()
        .problems.map((problem) => ({ severity: problem.severity, message: problem.message })),
      netlist: useIpcStore.getState().lastNetlist,
    };
  },

  /** Proof the React app actually mounted and painted inside this webview. */
  mounted: () => {
    const root = document.getElementById("root");
    return {
      role: getWebviewInit()?.role ?? null,
      rootExists: root !== null,
      childElementCount: root?.childElementCount ?? 0,
      textLength: (root?.textContent ?? "").length,
      hasCanvas: el(".canvas-flow") !== null,
      hasLibrary: el(".library-activity") !== null,
      hasLibraryItems: document.querySelectorAll(".library-item").length,
      hasWaveform: el(".waveform-tab") !== null || el(".waveform-empty") !== null,
      hasMainToolbar: el(".main-toolbar") !== null,
      // The build root the host named for this sheet (#516); null outside every folder.
      buildRoot: getWebviewInit()?.buildRoot ?? null,
    };
  },

  /** Number of catalog entries the webview loaded from the manifest. */
  catalogSize: () => Object.keys(useLibraryStore.getState().catalog).length,

  /** Read the module-level drag tracker that the host bridge writes into. */
  dragState: () => getActiveDragBlock(),

  /**
   * Drive the *production* drag-source path: this is exactly what
   * `SidebarItem.onDragStart` calls, so it posts a real `gsim/dragStart` to
   * the extension host.
   */
  simulateDragStart: (args) => {
    const blockName = String(args.blockName ?? "");
    setActiveDragBlock(blockName, args.label ? String(args.label) : undefined);
    return getActiveDragBlock();
  },

  simulateDragEnd: () => {
    setActiveDragBlock(null);
    return getActiveDragBlock();
  },

  dispatchCanvasDrop,
  dispatchToolbarDrag,
  readSource: readSourceProbe,

  /**
   * Put a scripted block on the sheet, so the double-click below has one.
   *
   * The catalogue's own metadata is used where it has an entry, so the node
   * renders the way it would for a user; the parameters come from the test
   * because they are what the block's source resolution reads.
   */
  insertScriptedBlock: (args) => {
    const type = String(args.type ?? "extensibility.cscript");
    const id = String(args.id ?? "cs1");
    const params = (args.params ?? {}) as Record<string, unknown>;
    const graph = useGraphStore.getState();
    graph.transact("insert scripted block", () => {
      graph.addBlock({
        id,
        type,
        label: id,
        position: [120, 120],
        rotation: 0,
        mirror: "none",
        fidelity: "ideal",
        params,
      } as never);
    });
    return { id, blocks: useGraphStore.getState().document.model.blocks.length };
  },

  /**
   * Double-click the block's real node in the real canvas.
   *
   * The gesture, not the handler: a `dblclick` dispatched on the React Flow
   * node element, which is what a hand produces and the only way to assert
   * that the handler is wired to the node at all.
   */
  doubleClickBlock: (args) => {
    const id = String(args.blockId ?? "");
    const node =
      document.querySelector(`[data-testid="rf__node-${id}"]`) ??
      document.querySelector(`.react-flow__node[data-id="${id}"]`);
    if (!node) throw new Error(`no canvas node for block ${id}`);
    useToastStore.setState({ toasts: [] });
    node.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
    return { dispatched: id };
  },

  /**
   * The Label tool's commit on a wire (#501): the same function the gesture calls. Returns the
   * refusal, or null when the wire's node now carries the name.
   */
  nameNode: (args) => ({
    refusal: commitNodeName(String(args.wireId ?? ""), String(args.name ?? "")),
  }),

  /**
   * #532: name a node the way a person does, by double-clicking one of its wires on the canvas
   * and typing into the editor that opens. Real DOM events on the drawn wire, not the commit
   * function; returns the toasts the attempt left (a refusal is one).
   */
  doubleClickWire: async (args) => {
    const id = String(args.wireId ?? "");
    let edge: Element | null = null;
    for (let i = 0; i < 100 && !edge?.querySelector(".wire-edge__hit"); i += 1) {
      edge = document.querySelector(`g.wire-edge[data-wire-id="${id}"]`);
      if (!edge) await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const hit = edge?.querySelector(".wire-edge__hit");
    if (!hit) throw new Error(`no drawn wire ${id}`);
    useToastStore.setState({ toasts: [] });
    hit.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true }));
    let input: HTMLInputElement | null = null;
    for (let i = 0; i < 50 && !input; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      input = edge?.querySelector<HTMLInputElement>(".wire-edge__label-input") ?? null;
    }
    if (!input) throw new Error(`double-clicking wire ${id} opened no name editor`);
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setValue?.call(input, String(args.name ?? ""));
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 300));
    return { toasts: useToastStore.getState().toasts.map((toast) => toast.message) };
  },

  /**
   * #502: use a probe tool the way a person does: press its toolbar button, then click each
   * target on the canvas (a wire for the Voltage probe, a part for the Current probe), with real
   * DOM events on the drawn elements. Returns the toasts the clicks left.
   */
  probeClicks: async (args) => {
    const tool = args.tool === "current" ? "Current probe" : "Voltage probe";
    const targets = Array.isArray(args.targets) ? (args.targets as string[]) : [];
    useToastStore.setState({ toasts: [] });
    const button = document.querySelector<HTMLButtonElement>(`button[aria-label="${tool}"]`);
    if (!button) throw new Error(`no "${tool}" button`);
    if (button.getAttribute("aria-pressed") !== "true") button.click();
    await new Promise((resolve) => setTimeout(resolve, 100));
    for (const id of targets) {
      const element =
        args.tool === "current"
          ? document.querySelector(`.react-flow__node[data-id="${id}"]`)
          : document.querySelector(`g.wire-edge[data-wire-id="${id}"] .wire-edge__hit`);
      if (!element) throw new Error(`nothing drawn for ${id}`);
      const box = element.getBoundingClientRect();
      const at = {
        bubbles: true,
        cancelable: true,
        clientX: box.left + box.width / 2,
        clientY: box.top + box.height / 2,
        altKey: args.alt === true,
      };
      element.dispatchEvent(new MouseEvent("mousedown", at));
      element.dispatchEvent(new MouseEvent("mouseup", at));
      element.dispatchEvent(new MouseEvent("click", at));
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    return {
      toasts: useToastStore.getState().toasts.map((toast) => toast.message),
      tool: useUiStore.getState().canvasTool,
    };
  },

  /** #502: the sheet's probes, and then none: a test leaves the document as it found it. */
  clearProbes: () => {
    const graph = useGraphStore.getState();
    const before = readProbes(graph.document.model).map((probe) => probe.label);
    useUiStore.getState().setCanvasTool("select");
    graph.mutateModelAtPath([], (model) => writeProbes(model, []));
    return before;
  },

  /** #502: select the viewer's `index`-th axes the way a click does, and name it. */
  selectAxes: (args) => {
    const panels = [...document.querySelectorAll<HTMLElement>("[data-axes-id]")];
    const panel = panels[Number(args.index ?? 0)];
    if (!panel) throw new Error(`no axes ${String(args.index)} of ${panels.length}`);
    panel.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    return {
      axesId: panel.getAttribute("data-axes-id"),
      active: useWaveformStore.getState().activeAxesId,
    };
  },

  /**
   * #535: export the viewer's first figure through its menu, the way a right-click does: open
   * the menu on the plot and press the item named `item`. The host writes the file.
   */
  exportFromMenu: async (args) => {
    const over = document.querySelector<HTMLElement>(".u-over");
    if (!over) throw new Error("no plot to right-click");
    const box = over.getBoundingClientRect();
    over.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        button: 2,
        clientX: box.left + box.width / 2,
        clientY: box.top + box.height / 2,
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    const name = String(args.item ?? "Export figure as PNG at 1x");
    const item = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="menu"] [role="menuitem"]'),
    ].find(
      (button) => (button.getAttribute("aria-label") ?? button.textContent ?? "").trim() === name,
    );
    if (!item) throw new Error(`no menu item "${name}"`);
    item.click();
    return { clicked: name };
  },

  /** #502: the signals on one axes, by engine name and as shown. */
  axesSignals: (args) => {
    const axes = useWaveformStore.getState().axes.get(String(args.axesId ?? ""));
    return (axes?.signals ?? []).map((ref) => ref.signalName);
  },

  /** How many wires the canvas has drawn: none while the webview is hidden. */
  drawnWireCount: () => document.querySelectorAll("g.wire-edge[data-wire-id]").length,

  /** #532: every node name drawn on the sheet, and whether the editor chose it. */
  netNames: () =>
    [...document.querySelectorAll<SVGTextElement>("[data-net-name]")].map((tag) => ({
      text: tag.textContent ?? "",
      auto: tag.classList.contains("is-auto"),
    })),

  /** #531, #532: the signal list's and the legends' names, as drawn in the viewer. */
  signalNames: () => ({
    list: [...document.querySelectorAll(".signal-row__name")].map((row) => row.textContent ?? ""),
    legend: [...document.querySelectorAll(".axes-legend__name")].map(
      (row) => row.textContent ?? "",
    ),
  }),

  /** The measurement results table as drawn (#492): one row of cell texts per result. */
  measurementsTable: () =>
    [...document.querySelectorAll(".run-measurements__table tbody tr")].map((row) =>
      [...row.querySelectorAll("td")].map((cell) => cell.textContent ?? ""),
    ),

  /**
   * #526: lay a text note that reads as a name on a wire's middle, or take it off again
   * (`remove`). The canvas raises its #532 warning, which inside VS Code must reach the window's
   * Problems panel now that the editor has no Problems tab of its own.
   */
  textOnWire: async (args) => {
    const id = "probe-526-note";
    const graph = useGraphStore.getState();
    if (args.remove === true) {
      graph.mutateModelAtPath([], (model) => {
        model.lines = (model.lines ?? []).filter((line) => line.id !== id);
      });
      return { removed: id };
    }
    const model = graph.document.model;
    const wire = model.wires.find((candidate) => candidate.id === String(args.wireId ?? ""));
    if (!wire) throw new Error(`no wire ${String(args.wireId)}`);
    const from = portCenterForWireEndpoint(model, wire.from);
    const to = portCenterForWireEndpoint(model, wire.to);
    if (!from || !to) throw new Error(`wire ${wire.id} has no drawn ends`);
    const position: [number, number] = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2];
    const note = { id, kind: "text", text: String(args.text ?? "Vout"), position } as never;
    // In place: the store's mutators change the model they are handed and ignore a return.
    graph.mutateModelAtPath([], (current) => {
      current.lines = [...(current.lines ?? []).filter((line) => line.id !== id), note];
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    return {
      added: id,
      position,
      problems: useIpcStore.getState().problems.map((problem) => problem.id),
    };
  },

  /**
   * The editor's bottom panel inside VS Code (#526): whether it is drawn, before and after the
   * keys that used to open it (F7, and Ctrl+` for its Output tab), which now ask the host for
   * VS Code's own panel and the Omni Schematics channel instead.
   */
  /**
   * #555: point one end of a wire at a port its block does not have, so the canvas raises a
   * finding about that block; `{ restore: true }` puts the port back.
   */
  misportWire: async (args) => {
    const graph = useGraphStore.getState();
    if (args.restore === true) {
      const saved = misported;
      misported = null;
      if (saved) {
        graph.mutateModelAtPath([], (model) => {
          const wire = model.wires.find((candidate) => candidate.id === saved.wireId);
          if (wire) wire[saved.end].port = saved.port;
        });
      }
      return { restored: saved?.wireId ?? null };
    }
    const wireId = String(args.wireId ?? "");
    const end = args.end === "to" ? "to" : "from";
    const wire = graph.document.model.wires.find((candidate) => candidate.id === wireId);
    if (!wire) throw new Error(`no wire ${wireId}`);
    misported = { wireId, end, port: wire[end].port };
    graph.mutateModelAtPath([], (model) => {
      const target = model.wires.find((candidate) => candidate.id === wireId);
      if (target) target[end].port = "no_such_port";
    });
    return { block: wire[end].block };
  },

  /** #531: click a signal's row in the viewer's list, by its engine name. */
  clickSignalRow: async (args) => {
    const signal = String(args.signal ?? "");
    const rows = [...document.querySelectorAll<HTMLElement>(".signal-row")];
    const row = rows.find((candidate) => {
      const title = candidate.getAttribute("title") ?? "";
      return title.split("\n")[0] === signal || title.includes(`engine name: ${signal}\n`);
    });
    if (!row) throw new Error(`no row for ${signal} among ${rows.length}`);
    row.click();
    return true;
  },

  /**
   * #503: right-click a signal's row in the viewer's list and pick a Measure choice, as a person
   * does: the menu is opened by a real `contextmenu` event and the choice clicked in it.
   */
  measureSignalRow: async (args) => {
    const signal = String(args.signal ?? "");
    const choice = String(args.choice ?? "rms");
    const rows = [...document.querySelectorAll<HTMLElement>(".signal-row")];
    const row = rows.find((candidate) => {
      const title = candidate.getAttribute("title") ?? "";
      return title.split("\n")[0] === signal || title.includes(`engine name: ${signal}\n`);
    });
    if (!row) throw new Error(`no row for ${signal} among ${rows.length}`);
    const box = row.getBoundingClientRect();
    row.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: box.left + 10,
        clientY: box.top + 5,
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    const button = document.querySelector<HTMLButtonElement>(
      `.signal-browser__context-menu [data-measure="${choice}"]`,
    );
    if (!button) throw new Error("the row's menu has no Measure entries");
    button.click();
    return true;
  },

  /** #503: the sheet's measurements and the Simulation dialog's state; `remove` takes one out. */
  measurements: async (args) => {
    const graph = useGraphStore.getState();
    const simulation = graph.document.model.simulation;
    const entries = [...(simulation.measurements ?? [])];
    const dialog = useUiStore.getState().simulationDialog;
    if (typeof args.remove === "string") {
      graph.transact("test: remove a measurement", () => {
        graph.setSimulation({
          ...simulation,
          measurements: entries.filter((entry) => entry.name !== args.remove),
        });
      });
      useUiStore.getState().closeSimulationDialog();
    }
    return { entries, dialog };
  },

  /** #531: what the last locate asked this editor to show, and what is selected now. */
  /** #568: move the view, as the store's zoom-100 does: `{ x, y, zoom }`. */
  setView: async (args) => {
    useUiStore.getState().setPan({ x: Number(args.x ?? 0), y: Number(args.y ?? 0) });
    useUiStore.getState().setZoom(Number(args.zoom ?? 1));
    await new Promise((resolve) => setTimeout(resolve, 300));
    return document.querySelector<HTMLElement>(".react-flow__viewport")?.style.transform ?? "";
  },

  /** #568: which of the open level's blocks are drawn wholly inside the canvas. */
  sheetOnScreen: async () =>
    blocksOnScreen(useGraphStore.getState().document.model.blocks.map((block) => block.id)),

  locateRequest: async (args) => {
    const ui = useUiStore.getState();
    if (args.clear) {
      ui.clearSelection();
      ui.clearLocate();
    }
    return {
      request: ui.locateRequest,
      selection: [...ui.selection],
      wires: [...ui.selectedWireIds],
      highlighted: [...document.querySelectorAll("g.wire-edge.is-located")].map(
        (edge) => edge.getAttribute("data-wire-id") ?? "",
      ),
      // #568: whether each located block is drawn inside the canvas, and the view's transform:
      // a selection the view does not show is not "shown on the schematic".
      onScreen: blocksOnScreen(ui.locateRequest?.frame ?? []),
      viewport: document.querySelector<HTMLElement>(".react-flow__viewport")?.style.transform ?? "",
    };
  },

  bottomSurfaces: async () => {
    const drawn = () => document.querySelector('[aria-label="Bottom panel"]') !== null;
    const before = drawn();
    const press = (init: KeyboardEventInit) =>
      window.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, ...init }));
    press({ key: "`", code: "Backquote", ctrlKey: true });
    press({ key: "F7", code: "F7" });
    // And F7 back, so the window's panel is as it was.
    press({ key: "F7", code: "F7" });
    await new Promise((resolve) => setTimeout(resolve, 100));
    return { before, after: drawn() };
  },

  /**
   * The Simulation editor's Measurements panel as drawn (#492): opens it the way a person does
   * (the toolbar's Simulation button, then the Measurements tab), reads each row's name and
   * result, and closes it again.
   */
  measurementsPanel: async () => {
    const opened = document.querySelector(".measurements-editor") === null;
    if (opened) {
      document.querySelector<HTMLButtonElement>('button[aria-label="Simulation"]')?.click();
      await new Promise((resolve) => setTimeout(resolve, 100));
      [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
        .find((tab) => tab.textContent === "Measurements")
        ?.click();
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const rows = [...document.querySelectorAll<HTMLElement>(".measurements-row")].map((row) => ({
      name: row.dataset.measurement ?? "",
      result: row.querySelector(".measurements-row__result")?.textContent ?? "",
    }));
    if (opened) {
      document
        .querySelector<HTMLButtonElement>('button[aria-label="Close simulation editor"]')
        ?.click();
    }
    return rows;
  },

  /** What the editor said about it, which is how a refusal reaches the user. */
  toasts: () => useToastStore.getState().toasts.map((toast) => toast.message),

  /** Drive `openBlockSource` for a block already on the sheet. */
  openBlockSource: async (args) => {
    const id = String(args.blockId ?? "");
    const block = useGraphStore.getState().document.model.blocks.find((b) => b.id === id);
    if (!block) throw new Error(`no block ${id}`);
    useToastStore.setState({ toasts: [] });
    await openBlockSource(block as never);
    return { toasts: useToastStore.getState().toasts.map((toast) => toast.message) };
  },

  /**
   * Ask the host to open an arbitrary path, so its confinement can be tested
   * without a block that could never legitimately carry one.
   */
  requestOpenSource: async (args) => {
    const candidates = Array.isArray(args.candidates) ? (args.candidates as string[]) : [];
    const result = await requestOpenBlockSource({
      blockId: String(args.blockId ?? "probe"),
      candidates,
      create: String(args.create ?? candidates[0] ?? ""),
      stub: String(args.stub ?? "/* probe */\n"),
    });
    return result;
  },

  /**
   * Click a real MainToolbar button by its accessible name, so the whole
   * production path runs: React onClick -> App.handleAction ->
   * handleHostFileAction -> postToHost. Used to prove the in-app Save button
   * really funnels into VS Code's own save rather than the storage adapter.
   */
  clickToolbarButton: (args) => {
    const label = String(args.label ?? "");
    const button = [...document.querySelectorAll<HTMLButtonElement>(".main-toolbar button")].find(
      (candidate) => candidate.getAttribute("aria-label") === label,
    );
    if (!button) {
      throw new Error(`no .main-toolbar button labelled "${label}"`);
    }
    button.click();
    return { clicked: label };
  },

  blockCount: () => useGraphStore.getState().document.model.blocks.length,

  documentName: () => useGraphStore.getState().document.model.name,

  documentText: () => serialize(useGraphStore.getState().document),

  /** Mutate the graph so the custom editor's dirty-state wiring is exercised. */
  renameModel: (args) => {
    const graph = useGraphStore.getState();
    const current = graph.document;
    graph.loadDocument({
      ...current,
      model: { ...current.model, name: String(args.name ?? "renamed") },
    });
    return graph.document.model.name;
  },
};

export function installTestHooks(): void {
  if (!getWebviewInit()?.testMode) {
    return;
  }
  globalThis.addEventListener("message", (event: MessageEvent) => {
    const data = event.data as
      | { type?: string; requestId?: string; op?: string; args?: Record<string, unknown> }
      | undefined;
    if (!data || data.type !== "gsim/test/exec" || typeof data.requestId !== "string") {
      return;
    }
    const requestId = data.requestId;
    try {
      const probe = PROBES[String(data.op)];
      if (!probe) {
        throw new Error(`unknown probe: ${String(data.op)}`);
      }
      // Awaited, because a probe may be async — asking the extension host
      // for a file is. Posting the Promise itself fails at the boundary
      // with "[object Promise] could not be cloned", which reads as a
      // broken probe rather than a missing `await`.
      void Promise.resolve(probe(data.args ?? {}))
        .then((result) => {
          postToHost({ type: "gsim/test/report", requestId, ok: true, result });
        })
        .catch((error: unknown) => {
          postToHost({
            type: "gsim/test/report",
            requestId,
            ok: false,
            result: String(error instanceof Error ? error.message : error),
          });
        });
    } catch (error) {
      postToHost({
        type: "gsim/test/report",
        requestId,
        ok: false,
        result: String(error),
      });
    }
  });
}
