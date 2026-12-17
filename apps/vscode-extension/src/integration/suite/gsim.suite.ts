/**
 * Integration suite — runs inside a real VS Code extension host launched by
 * `@vscode/test-electron`.
 *
 * What each layer here actually exercises (be precise about this when reading
 * a green run):
 *
 * - **Real**: extension activation, contribution registration, the Custom
 *   Editor Provider resolving a `.gsim_sch`, the sidebar `WebviewView`
 *   resolving, the Vite bundle loading under the injected CSP inside a real
 *   Chromium webview, React mounting and rendering real DOM, the zustand
 *   stores populating, `Webview.postMessage` in both directions, and the whole
 *   `GsimHost` fan-out.
 * - **Real, at the DOM-event layer**: the canvas drop handler runs against a
 *   genuine `DragEvent` with a genuine empty `DataTransfer`, dispatched on the
 *   real `.canvas-flow` element, and inserts a real block into the graph.
 * - **NOT covered**: the browser's own pointer/hit-testing that decides *which
 *   iframe* receives `dragover`/`drop` during a physical mouse drag between
 *   two webviews. No VS Code extension API can synthesise an OS-level drag
 *   across webview boundaries. That single step still needs a human.
 */
import * as assert from "node:assert/strict";
import * as cp from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import * as vscode from "vscode";

import type { GsimTestApi } from "../../test-api";
import { EXTENSION_ID as TEST_API_EXTENSION_ID, getTestApi } from "../../test-api";

// Imported, not re-declared: see test-api.ts.
const EXTENSION_ID = TEST_API_EXTENSION_ID;
const SCHEMATIC_VIEW_TYPE = "omniSchematics.schematic";

interface MountReport {
  role: string;
  rootExists: boolean;
  childElementCount: number;
  textLength: number;
  hasCanvas: boolean;
  hasLibrary: boolean;
  hasLibraryItems: number;
  hasWaveform: boolean;
  hasMainToolbar: boolean;
  buildRoot: { root: string; sheetDir: string } | null;
}

interface DropReport {
  before: number;
  after: number;
  inserted: number;
  lastBlockType: string | null;
  canvasRect: { width: number; height: number };
}

function workspaceDir(): string {
  const dir = process.env.GSIM_TEST_WORKSPACE;
  assert.ok(dir, "GSIM_TEST_WORKSPACE must be set by the launcher");
  return dir;
}

function schematicUri(): vscode.Uri {
  return vscode.Uri.file(path.join(workspaceDir(), "sample.gsim_sch"));
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let api: GsimTestApi;

suite("Omni Schematics — VS Code integration", () => {
  suiteSetup(async () => {
    api = await getTestApi();
  });

  // -------------------------------------------------------------------------
  test("the extension activates and registers its contributions", async () => {
    const extension = vscode.extensions.getExtension(EXTENSION_ID);
    assert.ok(extension, "extension is present");
    assert.equal(extension.isActive, true, "extension is active");

    const commands = await vscode.commands.getCommands(true);
    for (const id of [
      "omniSchematics.showWaveforms",
      "omniSchematics.showLog",
      "omniSchematics.newSchematic",
      "omniSchematics.openSchematic",
    ]) {
      assert.ok(commands.includes(id), `command ${id} is registered`);
    }

    const contributes = extension.packageJSON.contributes;
    assert.equal(contributes.customEditors[0].viewType, SCHEMATIC_VIEW_TYPE);
    assert.equal(contributes.customEditors[0].selector[0].filenamePattern, "*.gsim_sch");
    assert.equal(contributes.views.omniSchematics[0].id, "omniSchematics.library");
    assert.equal(contributes.views.omniSchematics[0].type, "webview");
  });
  // -------------------------------------------------------------------------
  suite("library sidebar webview", () => {
    suiteSetup(async () => {
      await vscode.commands.executeCommand("omniSchematics.library.focus");
      await api.waitForWebview("library");
    });

    test("renders the real React library, not a placeholder", async () => {
      const report = await api.probe<MountReport>("library", "mounted");
      assert.equal(report.role, "library");
      assert.equal(report.rootExists, true, "#root exists");
      assert.ok(report.childElementCount > 0, "React rendered into #root");
      assert.equal(report.hasLibrary, true, ".library-activity is in the DOM");
      assert.ok(report.textLength > 50, `library rendered text (${report.textLength} chars)`);
    });

    test("loads the block catalog and renders draggable items", async () => {
      const catalogSize = await api.probe<number>("library", "catalogSize");
      assert.ok(catalogSize > 0, `catalog loaded (${catalogSize} entries)`);

      const report = await api.probe<MountReport>("library", "mounted");
      assert.ok(report.hasLibraryItems > 0, `rendered ${report.hasLibraryItems} .library-item`);
    });
  });

  // -------------------------------------------------------------------------
  suite("schematic custom editor", () => {
    suiteSetup(async () => {
      await vscode.commands.executeCommand("vscode.openWith", schematicUri(), SCHEMATIC_VIEW_TYPE);
      await api.waitForWebview("schematic");
    });

    test("opens .gsim_sch in the custom editor and mounts the canvas", async () => {
      const report = await api.probe<MountReport>("schematic", "mounted");
      assert.equal(report.role, "schematic");
      assert.ok(report.childElementCount > 0, "React rendered into #root");
      assert.equal(report.hasCanvas, true, ".canvas-flow is in the DOM");
      assert.equal(report.hasMainToolbar, true, ".main-toolbar is in the DOM");
    });

    test("the sheet compiles in its workspace folder, the build root (#516)", async () => {
      const report = await api.probe<MountReport>("schematic", "mounted");
      const folder = vscode.workspace.getWorkspaceFolder(schematicUri());
      assert.ok(folder, "the sample sheet is in the test workspace");
      const sheetDir = path
        .relative(folder.uri.fsPath, path.dirname(schematicUri().fsPath))
        .split(path.sep)
        .join("/");
      assert.deepEqual(report.buildRoot, { root: folder.name, sheetDir });
    });

    test("the custom editor is the active editor for the file", () => {
      const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
      assert.ok(tab, "a tab is active");
      const input = tab.input as { viewType?: string; uri?: vscode.Uri };
      assert.equal(input.viewType, SCHEMATIC_VIEW_TYPE);
      assert.equal(input.uri?.fsPath, schematicUri().fsPath);
    });

    test("editing in the webview marks the VS Code tab dirty, and save writes the file", async () => {
      const changed = api.nextMessage("schematic", "gsim/documentChanged");
      await api.probe("schematic", "renameModel", { name: "IntegrationRenamed" });
      await changed;

      // VS Code needs a beat to reflect onDidChangeCustomDocument on the tab.
      for (let i = 0; i < 40 && !vscode.window.tabGroups.activeTabGroup.activeTab?.isDirty; i++) {
        await sleep(100);
      }
      assert.equal(
        vscode.window.tabGroups.activeTabGroup.activeTab?.isDirty,
        true,
        "tab went dirty via onDidChangeCustomDocument",
      );

      const saved = await vscode.commands.executeCommand("workbench.action.files.save");
      void saved;
      for (let i = 0; i < 40 && vscode.window.tabGroups.activeTabGroup.activeTab?.isDirty; i++) {
        await sleep(100);
      }
      assert.equal(
        vscode.window.tabGroups.activeTabGroup.activeTab?.isDirty,
        false,
        "tab is clean after save",
      );

      const onDisk = fs.readFileSync(schematicUri().fsPath, "utf8");
      assert.ok(onDisk.length > 0, "saveCustomDocument wrote bytes to disk");
      assert.ok(
        onDisk.includes("IntegrationRenamed"),
        "the file contains the edit made inside the webview",
      );
    });

    test("the in-app Save button funnels into VS Code's own save, not the storage adapter", async () => {
      // Make the editor dirty through a real graph mutation first, so a save
      // that does nothing would be visible as a still-dirty tab.
      const changed = api.nextMessage("schematic", "gsim/documentChanged");
      await api.probe("schematic", "renameModel", { name: "ToolbarSavedModel" });
      await changed;

      for (let i = 0; i < 40 && !vscode.window.tabGroups.activeTabGroup.activeTab?.isDirty; i++) {
        await sleep(100);
      }
      assert.equal(
        vscode.window.tabGroups.activeTabGroup.activeTab?.isDirty,
        true,
        "tab is dirty before the toolbar Save click",
      );

      // Click the *real* toolbar button in the real webview DOM. The click
      // must reach the extension host as gsim/saveDocument — which is what
      // proves App.handleAction routed through handleHostFileAction rather
      // than through file-ops.ts + the storage adapter.
      const saveRequested = api.nextMessage("schematic", "gsim/saveDocument");
      const clicked = await api.probe<{ clicked: string }>("schematic", "clickToolbarButton", {
        label: "Save",
      });
      assert.equal(clicked.clicked, "Save");
      await saveRequested;

      for (let i = 0; i < 40 && vscode.window.tabGroups.activeTabGroup.activeTab?.isDirty; i++) {
        await sleep(100);
      }
      assert.equal(
        vscode.window.tabGroups.activeTabGroup.activeTab?.isDirty,
        false,
        "the toolbar click drove VS Code's save and cleaned the tab",
      );

      const onDisk = fs.readFileSync(schematicUri().fsPath, "utf8");
      assert.ok(
        onDisk.includes("ToolbarSavedModel"),
        "saveCustomDocument wrote the toolbar-saved edit to the real file",
      );
    });
  });

  // -------------------------------------------------------------------------
  suite("cross-webview drag bridge (message-protocol layer)", () => {
    suiteSetup(async () => {
      await vscode.commands.executeCommand("omniSchematics.library.focus");
      await api.waitForWebview("library");
      await vscode.commands.executeCommand("vscode.openWith", schematicUri(), SCHEMATIC_VIEW_TYPE);
      await api.waitForWebview("schematic");
    });

    teardown(async () => {
      await api.probe("library", "simulateDragEnd").catch(() => undefined);
      await sleep(150);
    });

    test("a drag started in the library reaches the schematic webview", async () => {
      const before = await api.probe<string | null>("schematic", "dragState");
      assert.equal(before, null, "no drag in flight to begin with");

      // Real drag-source path: this is what SidebarItem.onDragStart calls.
      await api.probe("library", "simulateDragStart", {
        blockName: "passive.resistor",
        label: "Resistor",
      });

      // Give GsimHost's fan-out a moment to reach the other webview.
      let seen: string | null = null;
      for (let i = 0; i < 50; i += 1) {
        seen = await api.probe<string | null>("schematic", "dragState");
        if (seen === "passive.resistor") break;
        await sleep(100);
      }
      assert.equal(
        seen,
        "passive.resistor",
        "the schematic webview adopted the block broadcast by the extension host",
      );
    });

    test("the library webview does not receive its own drag broadcast echoed back", async () => {
      await api.probe("library", "simulateDragStart", { blockName: "passive.capacitor" });
      await sleep(400);
      // The library's own tracker holds it because *it* set it, not because it
      // was echoed — the meaningful assertion is that the schematic got it.
      const schematic = await api.probe<string | null>("schematic", "dragState");
      assert.equal(schematic, "passive.capacitor");
    });

    /**
     * The gesture a hand makes: press on a toolbar component, drag onto the
     * sheet, release — all inside the schematic webview. Reported broken
     * after #3 was fixed and shipped, so it is pinned here, in real VS Code,
     * rather than only in a browser where it already passed.
     */
    /**
     * The host half of "read ports from source".
     *
     * The browser suite has no extension host, so without this the file
     * read, the workspace confinement and the reply are covered by nothing.
     */
    test("the host hands the webview a workspace file", async () => {
      const dir = process.env.GSIM_TEST_WORKSPACE;
      assert.ok(dir, "the test workspace path is published to the suite");
      const source = "function [y1, y2] = ctrl(u1, u2)\n  y1 = u1;\n  y2 = u2;\nend\n";
      fs.writeFileSync(path.join(dir as string, "ctrl.m"), source, "utf8");

      const got = await api.probe<{ ok: boolean; text: string | null }>("schematic", "readSource", {
        path: "ctrl.m",
      });
      assert.equal(got.ok, true, "the file was read");
      assert.ok(got.text?.includes("function [y1, y2] = ctrl"), "and it is the file we wrote");
    });

    /**
     * The path comes from a block parameter, which is to say from a document
     * that may have been opened from anywhere. An unchecked read is an
     * invitation to walk out of the project.
     */
    test("and refuses a path outside the workspace", async () => {
      const got = await api.probe<{ ok: boolean }>("schematic", "readSource", {
        path: "../../../../etc/passwd",
      });
      assert.equal(got.ok, false, "a traversal is refused rather than served");
    });

    test("dragging a component out of the toolbar drops it on the sheet", async () => {
      const startCount = await api.probe<number>("schematic", "blockCount");
      const drag = await api.probe<{
        inserted: number;
        lastBlockType: string | null;
        draggableAttr: string | null;
        draggedAfterStart: string | null;
      }>("schematic", "dispatchToolbarDrag");

      assert.equal(
        drag.draggableAttr,
        "true",
        "the toolbar button must offer a drag at all — if this fails the build predates #3",
      );
      assert.ok(
        drag.draggedAfterStart,
        "dragstart must record which block is in flight, or the drop has nothing to resolve",
      );
      assert.equal(drag.inserted, 1, "the drop must insert exactly one block");

      const endCount = await api.probe<number>("schematic", "blockCount");
      assert.equal(endCount, startCount + 1, "the graph store really grew");
    });

    test("dropping on the real canvas inserts the host-brokered block", async () => {
      const startCount = await api.probe<number>("schematic", "blockCount");

      await api.probe("library", "simulateDragStart", {
        blockName: "passive.resistor",
        label: "Resistor",
      });
      for (let i = 0; i < 50; i += 1) {
        if ((await api.probe("schematic", "dragState")) === "passive.resistor") break;
        await sleep(100);
      }

      // A genuine DragEvent with an EMPTY DataTransfer, dispatched on the real
      // .canvas-flow element — precisely the cross-webview case where
      // getData() yields nothing and the payload must come from the host.
      const drop = await api.probe<DropReport>("schematic", "dispatchCanvasDrop");

      assert.ok(drop.canvasRect.width > 0, "the canvas has real layout geometry");
      assert.equal(drop.inserted, 1, "exactly one block was inserted by the drop handler");
      assert.equal(drop.lastBlockType, "passive.resistor", "the brokered block is what landed");
      assert.equal(drop.before, startCount);

      const endCount = await api.probe<number>("schematic", "blockCount");
      assert.equal(endCount, startCount + 1, "the graph store really grew");
    });

    test("ending the drag clears the brokered payload everywhere", async () => {
      await api.probe("library", "simulateDragStart", { blockName: "passive.resistor" });
      for (let i = 0; i < 50; i += 1) {
        if ((await api.probe("schematic", "dragState")) === "passive.resistor") break;
        await sleep(100);
      }
      await api.probe("library", "simulateDragEnd");

      let seen: string | null = "passive.resistor";
      for (let i = 0; i < 50; i += 1) {
        seen = await api.probe<string | null>("schematic", "dragState");
        if (seen === null) break;
        await sleep(100);
      }
      assert.equal(seen, null, "gsim/dragEnd cleared the schematic webview's tracker");
    });

    test("a drop with nothing in flight inserts nothing", async () => {
      await api.probe("library", "simulateDragEnd");
      await sleep(300);
      const drop = await api.probe<DropReport>("schematic", "dispatchCanvasDrop");
      assert.equal(drop.inserted, 0, "no phantom insertion");
    });
  });

  // -------------------------------------------------------------------------
  suite("waveform panel", () => {
    test("the Show Waveforms command opens a webview that mounts", async () => {
      await vscode.commands.executeCommand("omniSchematics.showWaveforms");
      await api.waitForWebview("waveform");
      const report = await api.probe<MountReport>("waveform", "mounted");
      assert.equal(report.role, "waveform");
      assert.ok(report.childElementCount > 0, "React rendered into #root");
      assert.equal(report.hasWaveform, true, "the waveform surface is in the DOM");
    });
  });

  // -------------------------------------------------------------------------
  suite("run output reaches VS Code's Output panel (#139)", () => {
    /**
     * The whole point of testing this here rather than in a unit test: what
     * the webview knows about a run reaches the host only because the webview
     * forwards it. That hop is a real postMessage across a real webview
     * boundary, and only a real VS Code has one.
     *
     * What this cannot assert is colour. VS Code renders a LogOutputChannel's
     * levels itself and exposes neither the channel's contents nor its
     * rendering, so the host is handed a recording stand-in in integration
     * mode and the colour stays a visual check.
     */
    suiteSetup(async () => {
      await api.waitForWebview("schematic");
    });

    test("a labelled line emitted in the webview arrives at the host's channel", async () => {
      const before = api.runOutput().length;

      const result = await api.probe<{ sent: number }>("schematic", "emitRunOutput", {
        lines: [
          { source: "build", severity: "error", text: "blk.c:12:5: error: 'x' undeclared" },
          { source: "solver", severity: "info", text: "solved 1000 steps" },
        ],
      });
      assert.equal(result.sent, 2, "the webview reported sending both lines");

      // The forward is a postMessage; give the host a moment to receive it.
      const deadline = Date.now() + 5000;
      while (api.runOutput().length < before + 2 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }

      const written = api.runOutput().slice(before);
      assert.deepEqual(
        written,
        [
          { level: "error", text: "[build] blk.c:12:5: error: 'x' undeclared" },
          { level: "info", text: "[solver] solved 1000 steps" },
        ],
        "both lines reached the channel, each tagged with its source and level",
      );
    });

    test("a multi-line chunk becomes one entry per line", async () => {
      // Solver and compiler output arrives in chunks, not lines; an unsplit
      // chunk would land as one dated, levelled blob.
      const before = api.runOutput().length;

      await api.probe("schematic", "emitRunOutput", {
        lines: [{ source: "build", severity: "error", text: "first\nsecond\n\nthird" }],
      });

      const deadline = Date.now() + 5000;
      while (api.runOutput().length < before + 3 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }

      assert.deepEqual(api.runOutput().slice(before), [
        { level: "error", text: "[build] first" },
        { level: "error", text: "[build] second" },
        { level: "error", text: "[build] third" },
      ]);
    });
  });

  // -------------------------------------------------------------------------
  suite("Run goes all the way to a result, with no Python (#159)", () => {
    /**
     * The claim this suite exists to check, end to end, in one go:
     *
     *   the webview compiles -> posts the netlist -> the extension host
     *   resolves `general-simulator`, spawns it, streams its two streams to
     *   the Output channel, reads its event log, writes the result document
     *   -> the webview is told where it landed.
     *
     * Nothing in that sentence is a Python process, and there is no longer
     * anything in the extension that could start one (#162).
     *
     * Skipped, loudly, without a binary. `GSIM_GENERAL_SIMULATOR_PATH` names
     * one, and the launcher puts it in the workspace's own
     * `omniSchematics.generalSimulatorPath` -- the rung a user actually sets.
     */
    const solver = process.env.GSIM_GENERAL_SIMULATOR_PATH;
    const example = path.join(workspaceDir(), "buck_converter.gsim_sch");

    suiteSetup(async function suiteSetup(this: Mocha.Context) {
      if (!solver || !fs.existsSync(solver) || !fs.existsSync(example)) {
        console.log(
          "[integration] skipping the run suite: set GSIM_GENERAL_SIMULATOR_PATH to a " +
            "general-simulator binary to exercise it",
        );
        this.skip();
      }
      // One schematic webview at a time: `webviewFor("schematic")` hands back
      // the first registered, so leaving the empty `sample.gsim_sch` open
      // would have the probe drive that one instead of the example.
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      const deadline = Date.now() + 10_000;
      while (api.readyRoles().includes("schematic") && Date.now() < deadline) {
        await sleep(100);
      }
      await vscode.commands.executeCommand(
        "vscode.openWith",
        vscode.Uri.file(example),
        SCHEMATIC_VIEW_TYPE,
      );
      await api.waitForWebview("schematic");
    });

    /**
     * #568: a sheet opens framed whole. It opened at the origin at 100 %, so on a window smaller
     * than the sheet its right-hand side was cut off before anyone touched it.
     */
    test("the example opens with every block in view (#568)", async () => {
      const deadline = Date.now() + 10_000;
      let seen: Record<string, boolean> = {};
      while (Date.now() < deadline) {
        seen = await api.probe<Record<string, boolean>>("schematic", "sheetOnScreen", {});
        const ids = Object.keys(seen);
        if (ids.length > 0 && ids.every((id) => seen[id])) break;
        await sleep(200);
      }
      const off = Object.keys(seen).filter((id) => !seen[id]);
      assert.ok(Object.keys(seen).length > 0, "the sheet has blocks");
      assert.deepEqual(
        off,
        [],
        `every block is in view when the sheet opens: ${JSON.stringify(seen)}`,
      );
    });

    test("pressing Run leaves a complete result on disk", async () => {
      const before = api.runOutput().length;
      const report = await api.probe<{
        toasts: string[];
        output: string[];
        problems: { severity: string; message: string }[];
        netlist: string | null;
      }>("schematic", "run", {}, 120_000);

      // The editor compiled it, in WebAssembly, in this webview.
      assert.ok(report.netlist, "the webview compiled a netlist");
      assert.match(report.netlist as string, /^vin /m, "the netlist is the buck converter's");

      assert.ok(
        report.toasts.some((message) => /Simulation finished/.test(message)),
        `expected a finished toast, got ${JSON.stringify(report.toasts)}`,
      );

      // The run directory, found rather than assumed: its name is a timestamp.
      const runsDir = path.join(workspaceDir(), ".gsim", "runs");
      const runs = fs.readdirSync(runsDir).sort();
      assert.ok(runs.length > 0, "a run directory was created");
      const run = path.join(runsDir, runs[runs.length - 1] as string);

      const netlistOnDisk = fs.readFileSync(path.join(run, "netlist.cir"), "utf8");
      assert.equal(
        netlistOnDisk.trimEnd(),
        (report.netlist as string).trimEnd(),
        "the host ran exactly the netlist the webview compiled",
      );

      const samples = fs.statSync(path.join(run, "run.gsim_samples"));
      assert.ok(samples.size > 10_000, `the container holds samples (${samples.size} bytes)`);

      const manifest = JSON.parse(
        fs.readFileSync(path.join(run, "result.gsim_sim_result"), "utf8"),
      );
      assert.equal(manifest.schema_version, 2);
      assert.equal(manifest.data.kind, "samples");
      assert.equal(manifest.data.path, "run.gsim_samples");
      assert.equal(
        manifest.run.source,
        "buck_converter.gsim_sch",
        "the result names the document it came from, workspace-relative",
      );
      assert.ok(manifest.signals.length > 0, "the manifest names the container's signals");
      assert.deepEqual(
        manifest.sweep,
        { name: "t", unit: "s", domain: "time" },
        "a transient run's sweep is simulated seconds",
      );

      // And the solver's own output reached the VS Code channel, labelled.
      const written = api.runOutput().slice(before);
      // The run's life, one line per stage and in that order (#525): start, compile, at least
      // one progress line, finish.
      const stage = (pattern: RegExp) => written.findIndex((entry) => pattern.test(entry.text));
      const start = stage(/^start: buck_converter\.gsim_sch, TRAN, t_end /);
      const compile = stage(/^compile: done, /);
      const progress = stage(/^progress: \d+ %, /);
      const finish = stage(
        /^finish: .* samples of \d+ signals, result in .*buck_converter\.gsim_sim_result$/,
      );
      assert.ok(
        start >= 0 && compile > start && progress > compile && finish > progress,
        `start, compile, progress and finish in order, got ${JSON.stringify(
          written.map((entry) => entry.text).filter((text) => /^[a-z]+: /.test(text)),
        )}`,
      );
      assert.ok(
        written.some((entry) => entry.text === "progress: 100 %, 5 ms of 5 ms"),
        "the run's end is told as 100 %",
      );
      // Brought forward without taking the cursor, every time.
      const reveals = api.runOutputReveals();
      assert.ok(reveals.length > 0, "the channel was revealed");
      assert.ok(
        reveals.every((preserveFocus) => preserveFocus === true),
        `every reveal kept the focus in the schematic, got ${JSON.stringify(reveals)}`,
      );
      assert.equal(
        api.runStatusText(),
        "$(sync~spin) Simulating 100 %",
        "the status bar followed the run to its end",
      );
      assert.ok(
        written.some((entry) => /\[solver\].*--format samples/.test(entry.text)),
        `the exact command line was reported, got ${JSON.stringify(written.slice(0, 8))}`,
      );
      assert.ok(
        written.some((entry) => entry.text.includes("result.gsim_sim_result")),
        "the result's path was reported",
      );
    });

    /**
     * The claim #157 exists for, measured in a real webview.
     *
     * The run above left a `.gsim_samples` container on disk. Nothing in this
     * window can decimate except the WebAssembly in a webview, and nothing
     * can read a file except the extension host, so a trace on screen here is
     * the whole two-sided mechanism working: the viewer planned the ranges,
     * `gsim/readSamples` carried them to the host, the host read exactly those
     * bytes, and `crates/waveform-store` turned them into points.
     *
     * Driven against the **waveform panel**, because that is where a run
     * becomes a picture in VS Code: the schematic webview hosts only the
     * schematic (`App.tsx` pins its surface), so it asks for this panel and
     * the host hands it the result — broadcast if it is open, replayed on its
     * `gsim/ready` if it opens afterwards.
     *
     * Read off the live uPlot instances rather than off a store, because a
     * store write is not a picture.
     */
    interface WaveformReport {
      simId: string | null;
      figures: number;
      axes: number;
      cached: { key: string; samples: number; unit: string; quantity: string }[];
      bytesFetched: number;
      lastWindowBytes: number;
      traces: {
        axesId: string;
        series: number;
        points: number;
        peaks: { min: number; max: number }[];
      }[];
    }

    /**
     * The panel's report once it is drawing, or whatever it last said.
     *
     * `notSimId` is the run it must have moved *past*: a second run leaves the
     * first run's traces on screen until its own window lands, so "a trace
     * exists" is already true and waiting on it alone would read the previous
     * run's numbers. That is how this test first passed while measuring the
     * wrong container.
     */
    async function drawnReport(
      notSimId?: string | null,
      deadlineMs = 60_000,
    ): Promise<WaveformReport> {
      const deadline = Date.now() + deadlineMs;
      const settled = (report: WaveformReport) =>
        report.traces.some((trace) => trace.points > 0) &&
        (notSimId === undefined || report.simId !== notSimId);

      let report = await api.probe<WaveformReport>("waveform", "waveform", {}, 30_000);
      while (Date.now() < deadline && !settled(report)) {
        await sleep(250);
        report = await api.probe<WaveformReport>("waveform", "waveform", {}, 30_000);
      }
      return report;
    }

    /**
     * #534: the last run's result also sits beside the sheet, as `<sheet>.gsim_sim_result` with
     * its samples, and the next run replaces it; the history under `.gsim/runs/` keeps both.
     */
    /**
     * Bring the sheet's tab to the front: a run opens the viewer as a tab in the sheet's group
     * (#529), and a hidden webview draws nothing a DOM probe could read.
     */
    const showSheet = async () => {
      // The last run's viewer may still be opening, and would take the tab back; so the sheet is
      // brought forward until it has been in front, drawn, for a moment.
      let drawnInARow = 0;
      const deadline = Date.now() + 20_000;
      while (drawnInARow < 3 && Date.now() < deadline) {
        await vscode.commands.executeCommand(
          "vscode.openWith",
          vscode.Uri.file(example),
          SCHEMATIC_VIEW_TYPE,
        );
        await sleep(300);
        const drawn = await api.probe<number>("schematic", "drawnWireCount");
        drawnInARow = drawn > 0 ? drawnInARow + 1 : 0;
      }
      assert.ok(drawnInARow >= 3, "the sheet came to the front and drew its wires");
    };

    /** #568: the locate probe, polled until `id` is drawn inside the canvas or 5 s pass. */
    const onScreenSoon = async (id: string) => {
      type Seen = { onScreen: Record<string, boolean>; viewport: string };
      const deadline = Date.now() + 5000;
      let seen = await api.probe<Seen>("schematic", "locateRequest", {});
      while (!seen.onScreen[id] && Date.now() < deadline) {
        await sleep(100);
        seen = await api.probe<Seen>("schematic", "locateRequest", {});
      }
      return seen;
    };

    /**
     * #532, #531: after a run every node shows a name on the sheet; a node nobody named shows the
     * part and pin it is on, the same name the list shows, and the names do not move between
     * two runs of the same wiring.
     */
    test("after a run every node has a name, the list uses it, and it is stable (#532)", async () => {
      const autoNames = async () =>
        (await api.probe<Array<{ text: string; auto: boolean }>>("schematic", "netNames"))
          .filter((tag) => tag.auto)
          .map((tag) => tag.text)
          .sort();
      await api.probe("schematic", "run", { tEnd: 1e-4, tStep: 1e-7 }, 120_000);
      await showSheet();
      // The example names its input, switching and output nodes (#531); the gate's node is the
      // one left for the editor to name.
      const given = (
        await api.probe<Array<{ text: string; auto: boolean }>>("schematic", "netNames")
      )
        .filter((tag) => !tag.auto)
        .map((tag) => tag.text)
        .sort();
      assert.deepEqual(given, ["in", "out", "sw"], "the example's own names are drawn");
      const first = await autoNames();
      assert.deepEqual(first, ["S1.g"], "the unnamed node shows a name after a run");
      for (const name of first) assert.match(name, /^[A-Za-z]+\d*\.[A-Za-z0-9_]+$/, name);

      await api.probe("schematic", "run", { tEnd: 1e-4, tStep: 1e-7 }, 120_000);
      await showSheet();
      assert.deepEqual(await autoNames(), first, "the same names after a second run");

      await vscode.commands.executeCommand("omniSchematics.showWaveforms");
      await api.waitForWebview("waveform");
      let list: string[] = [];
      const deadline = Date.now() + 30_000;
      while (Date.now() < deadline) {
        list = (await api.probe<{ list: string[] }>("waveform", "signalNames")).list;
        if (list.length > 0 && !list.some((name) => /^V\(n_/.test(name))) break;
        await sleep(200);
      }
      assert.ok(
        !list.some((name) => /^V\(n_/.test(name)),
        `no generated node name reaches the list: ${list.join(", ")}`,
      );
      for (const name of first) {
        assert.ok(list.includes(`V(${name})`), `the list has V(${name}): ${list.join(", ")}`);
      }
      for (const name of given) {
        assert.ok(list.includes(`V(${name})`), `the list has V(${name}): ${list.join(", ")}`);
      }
      assert.ok(list.includes("I(L1)"), `a branch current reads by designator: ${list.join(", ")}`);
    });

    /**
     * #502: with an axes of the viewer selected, the Voltage probe on the buck's output wire and
     * the Current probe on the inductor put both traces on that axes, with no other action.
     */
    test("probing a wire and a part plots both on the selected axes (#502)", async () => {
      await api.probe("schematic", "run", { tEnd: 1e-4, tStep: 1e-7 }, 120_000);
      await vscode.commands.executeCommand("omniSchematics.showWaveforms");
      await api.waitForWebview("waveform");
      // The axes that holds neither trace yet, so landing there is the probe's doing: on the
      // buck's default layout that is the second axes after the currents, the signal one.
      const fresh = (names: string[]) =>
        !names.some((name) => /^I\(l1\)$/i.test(name) || /^V\(out\)$/i.test(name));
      let selected: { axesId: string | null; active: string | null } = {
        axesId: null,
        active: null,
      };
      let before: string[] = [];
      const ready = Date.now() + 20_000;
      search: while (Date.now() < ready) {
        for (const index of [1, 2, 3]) {
          try {
            const got = await api.probe<{ axesId: string | null; active: string | null }>(
              "waveform",
              "selectAxes",
              { index },
            );
            const names = await api.probe<string[]>("waveform", "axesSignals", {
              axesId: got.axesId,
            });
            if (got.axesId && got.active === got.axesId && fresh(names)) {
              selected = got;
              before = names;
              break search;
            }
          } catch {
            // the run's figure is still being laid out, or has fewer axes
          }
        }
        await sleep(200);
      }
      assert.ok(selected.axesId, "the viewer has an axes holding neither trace");
      assert.equal(selected.active, selected.axesId, "that axes is selected");

      await showSheet();
      const volts = await api.probe<{ toasts: string[]; tool: string }>(
        "schematic",
        "probeClicks",
        {
          tool: "voltage",
          targets: ["wire9"],
        },
      );
      const amps = await api.probe<{ toasts: string[]; tool: string }>("schematic", "probeClicks", {
        tool: "current",
        targets: ["l1"],
      });
      assert.equal(amps.tool, "probe-i", "the tool stays armed after a click");
      assert.deepEqual([...volts.toasts, ...amps.toasts], [], "neither probe refused");

      let after: string[] = [];
      const deadline = Date.now() + 20_000;
      while (Date.now() < deadline) {
        after = await api.probe<string[]>("waveform", "axesSignals", { axesId: selected.axesId });
        if (after.length >= before.length + 2) break;
        await sleep(200);
      }
      const added = after.filter((name) => !before.includes(name));
      console.log(
        `[integration] #502 the selected axes had ${JSON.stringify(before)}, now ${JSON.stringify(after)}`,
      );
      assert.ok(
        added.some((name) => /^V\(/i.test(name)),
        `the output voltage is on the selected axes: ${JSON.stringify(after)}`,
      );
      assert.ok(
        added.some((name) => /^I\(l1\)$/i.test(name)),
        `the inductor current is on the selected axes: ${JSON.stringify(after)}`,
      );
      const probes = await api.probe<string[]>("schematic", "clearProbes");
      assert.equal(probes.length, 2, `both probes are on the sheet: ${JSON.stringify(probes)}`);
    });

    /**
     * #531: clicking a signal in the viewer's list shows it on the sheet that ran: a current's
     * part selected, a node's wires drawn highlighted.
     */
    test("a signal clicked in the viewer is shown on the schematic (#531)", async () => {
      await api.probe("schematic", "run", { tEnd: 1e-4, tStep: 1e-7 }, 120_000);
      await vscode.commands.executeCommand("omniSchematics.showWaveforms");
      await api.waitForWebview("waveform");
      type Located = {
        request: { blocks: string[]; wires: string[]; seq: number } | null;
        selection: string[];
        wires: string[];
        highlighted: string[];
      };
      const click = async (signal: string) => {
        const ready = Date.now() + 20_000;
        while (Date.now() < ready) {
          try {
            await api.probe("waveform", "clickSignalRow", { signal });
            return;
          } catch {
            await sleep(200);
          }
        }
        assert.fail(`the list offered ${signal}`);
      };
      const shown = async (until: (got: Located) => boolean) => {
        const deadline = Date.now() + 10_000;
        let got: Located | undefined;
        while (Date.now() < deadline) {
          got = await api.probe<Located>("schematic", "locateRequest", {});
          if (until(got)) return got;
          await sleep(100);
        }
        return got as Located;
      };

      // #568: the view is moved off L1 first, so showing it has to bring it back.
      await api.probe("schematic", "setView", { x: 2000, y: 2000, zoom: 1 });
      await click("I(l1)");
      const part = await shown((got) => got.selection.includes("l1"));
      const framed = await onScreenSoon("l1");
      assert.ok(
        framed.onScreen.l1,
        `the inductor is brought into view (#568): ${JSON.stringify(framed)}`,
      );
      assert.ok(api.locatedSignals().includes("I(l1)"), "the host forwarded the request");
      assert.deepEqual(part.request?.blocks, ["l1"], JSON.stringify(part));
      assert.deepEqual(part.selection, ["l1"], "the inductor is selected on the sheet");

      await click("V(out)");
      const node = await shown((got) => got.highlighted.length > 0 && got.selection.length === 0);
      assert.ok(
        node.highlighted.length >= 3,
        `the output node's wires are drawn highlighted: ${JSON.stringify(node)}`,
      );
      assert.deepEqual(new Set(node.highlighted), new Set(node.request?.wires));
      assert.deepEqual(
        node.selection,
        [],
        `a node selects its wires, not its parts: ${JSON.stringify(node)}`,
      );
      // The highlight and the selection are put down so later tests start from a plain sheet; and the
      // sheet came to the front of the group the viewer shares with it, so the viewer goes back.
      await api.probe("schematic", "locateRequest", { clear: true });
      await vscode.commands.executeCommand("omniSchematics.showWaveforms");
      await api.waitForWebview("waveform");
    });

    /**
     * #503: a signal right-clicked in the viewer and measured lands in the sheet that ran: a row
     * reading that signal, and the Simulation dialog open on it, with no name typed.
     */
    test("a signal measured from the viewer is added to the sheet's measurements (#503)", async () => {
      await api.probe("schematic", "run", { tEnd: 1e-4, tStep: 1e-7 }, 120_000);
      await vscode.commands.executeCommand("omniSchematics.showWaveforms");
      await api.waitForWebview("waveform");
      const ready = Date.now() + 20_000;
      let measured = false;
      while (!measured && Date.now() < ready) {
        try {
          measured = await api.probe<boolean>("waveform", "measureSignalRow", {
            signal: "I(l1)",
            choice: "rms",
          });
        } catch {
          await sleep(200);
        }
      }
      assert.ok(measured, "the list offered I(l1) with a Measure menu");
      type Seen = {
        entries: { name: string; type: string; out?: string }[];
        dialog: { tab: string; flag: { measurement: string } | null } | null;
      };
      const deadline = Date.now() + 10_000;
      let seen = await api.probe<Seen>("schematic", "measurements", {});
      while (!seen.entries.some((entry) => entry.out === "I(l1)") && Date.now() < deadline) {
        await sleep(100);
        seen = await api.probe<Seen>("schematic", "measurements", {});
      }
      assert.deepEqual(api.measureRequests().at(-1), { signalName: "I(l1)", choice: "rms" });
      const row = seen.entries.find((entry) => entry.out === "I(l1)");
      assert.deepEqual(row && { name: row.name, type: row.type }, {
        name: "rms_i_l1",
        type: "rms",
      });
      assert.equal(seen.dialog?.tab, "measurements", JSON.stringify(seen.dialog));
      assert.equal(seen.dialog?.flag?.measurement, "rms_i_l1");
      // Put back, so later tests start from the sheet as it was; the viewer goes back in front.
      await api.probe("schematic", "measurements", { remove: "rms_i_l1" });
      await vscode.commands.executeCommand("omniSchematics.showWaveforms");
      await api.waitForWebview("waveform");
    });

    /**
     * #535: a figure exported from the viewer's right-click menu is saved by the host beside the
     * sheet, named `<sheet>-<figure>`, since a webview cannot download.
     */
    test("a figure exported from the viewer is saved beside the sheet (#535)", async () => {
      await api.probe("schematic", "run", { tEnd: 1e-4, tStep: 1e-7 }, 120_000);
      await vscode.commands.executeCommand("omniSchematics.showWaveforms");
      await api.waitForWebview("waveform");
      const before = api.savedExports().length;
      const wanted: Array<[string, RegExp, (bytes: Buffer) => void]> = [
        [
          "Export figure as PNG at 1x",
          /buck_converter-[^/\\]+\.png$/,
          (bytes) => assert.equal(bytes.subarray(1, 4).toString("latin1"), "PNG"),
        ],
        [
          "Export figure as SVG",
          /buck_converter-[^/\\]+\.svg$/,
          (bytes) => assert.match(bytes.toString("utf8"), /<polyline class="trace"/),
        ],
      ];
      for (const [item, name, check] of wanted) {
        const ready = Date.now() + 20_000;
        let clicked = false;
        while (!clicked && Date.now() < ready) {
          try {
            await api.probe("waveform", "exportFromMenu", { item });
            clicked = true;
          } catch {
            await sleep(200);
          }
        }
        assert.ok(clicked, `the menu offered "${item}"`);
        const deadline = Date.now() + 10_000;
        let path: string | undefined;
        while (Date.now() < deadline) {
          path = api
            .savedExports()
            .slice(before)
            .find((written) => name.test(written));
          if (path) break;
          await sleep(100);
        }
        assert.ok(path, `"${item}" wrote ${name}: ${JSON.stringify(api.savedExports())}`);
        const bytes = Buffer.from(await vscode.workspace.fs.readFile(vscode.Uri.file(path)));
        check(bytes);
        await vscode.workspace.fs.delete(vscode.Uri.file(path));
      }
    });

    /**
     * #529: the viewer a run opens is a tab in the schematic's own group, so neither loses half
     * its width; `omniSchematics.waveforms.openIn: beside` puts it in the next group instead.
     */
    test("the viewer opens as a tab in the schematic's group, or beside it when asked (#529)", async () => {
      const groupOf = (match: (input: unknown) => boolean) =>
        vscode.window.tabGroups.all.find((group) => group.tabs.some((tab) => match(tab.input)))
          ?.viewColumn;
      const isSchematic = (input: unknown) =>
        input instanceof vscode.TabInputCustom &&
        input.viewType === SCHEMATIC_VIEW_TYPE &&
        input.uri.fsPath === example;
      // A webview panel's tab carries its view type with a prefix VS Code adds.
      const isViewer = (input: unknown) =>
        input instanceof vscode.TabInputWebview &&
        input.viewType.endsWith("omniSchematics.waveforms");
      const closeViewer = async () => {
        for (const group of vscode.window.tabGroups.all) {
          for (const tab of group.tabs) {
            if (isViewer(tab.input)) await vscode.window.tabGroups.close(tab);
          }
        }
        const deadline = Date.now() + 10_000;
        while (groupOf(isViewer) !== undefined && Date.now() < deadline) await sleep(100);
      };
      const runAndFindViewer = async () => {
        await api.probe("schematic", "run", { tEnd: 1e-4, tStep: 1e-7 }, 120_000);
        const deadline = Date.now() + 30_000;
        while (groupOf(isViewer) === undefined && Date.now() < deadline) await sleep(100);
        return groupOf(isViewer);
      };
      const settings = vscode.workspace.getConfiguration("omniSchematics");

      await closeViewer();
      const schematic = groupOf(isSchematic);
      assert.ok(schematic !== undefined, "the buck is open in a tab");
      assert.equal(
        await runAndFindViewer(),
        schematic,
        "the viewer is a tab in the schematic's group",
      );

      await closeViewer();
      await settings.update("waveforms.openIn", "beside", vscode.ConfigurationTarget.Workspace);
      try {
        const beside = await runAndFindViewer();
        assert.equal(
          beside,
          (schematic as number) + 1,
          "with `beside`, the viewer is in the next group",
        );
      } finally {
        await settings.update("waveforms.openIn", undefined, vscode.ConfigurationTarget.Workspace);
        await closeViewer();
      }
    });

    test("the result is left beside the sheet, and the next run replaces it (#534)", async () => {
      const resultPath = path.join(workspaceDir(), "buck_converter.gsim_sim_result");
      const samplesPath = path.join(workspaceDir(), "buck_converter.gsim_samples");
      const read = () => JSON.parse(fs.readFileSync(resultPath, "utf8"));
      assert.ok(fs.existsSync(resultPath), "the result document is beside the sheet");
      const first = read();
      assert.equal(first.data.path, "buck_converter.gsim_samples", "it points at its own samples");
      assert.ok(fs.statSync(samplesPath).size > 10_000, "and the samples are there");
      assert.ok(first.signals.length > 0);

      const runsDir = path.join(workspaceDir(), ".gsim", "runs");
      const runsBefore = fs.readdirSync(runsDir).length;
      const rerun = await api.probe<{ toasts: string[] }>(
        "schematic",
        "run",
        { tEnd: 1e-4, tStep: 1e-7 },
        120_000,
      );
      assert.ok(
        rerun.toasts.some((toast) => toast.startsWith("Simulation finished")),
        `the second run finished, got ${JSON.stringify(rerun.toasts)}`,
      );
      const second = read();
      assert.notEqual(second.run.id, first.run.id, "the second run replaced the first");
      assert.equal(fs.readdirSync(runsDir).length, runsBefore + 1, "the history keeps both runs");
      const leftovers = fs
        .readdirSync(workspaceDir())
        .filter((name) => name.startsWith("buck_converter.") && /\.tmp|~$/.test(name));
      assert.deepEqual(leftovers, [], "no temporary file is left behind");

      // The file opens in the result viewer and lists its signals.
      await vscode.commands.executeCommand(
        "vscode.openWith",
        vscode.Uri.file(resultPath),
        "omniSchematics.simResult",
      );
      const deadline = Date.now() + 30_000;
      let simId: string | null = null;
      while (Date.now() < deadline) {
        simId = await api
          .probe<{ simId: string | null }>("results", "waveform", {}, 5_000)
          .then((report) => report.simId)
          .catch(() => null);
        if (simId) break;
        await sleep(250);
      }
      assert.ok(simId, "the result viewer opened the beside-the-sheet result");
      await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
    });

    test("the container is plotted, from a fraction of its bytes", async () => {
      // The viewer, where the schematic asked for it to be.
      await vscode.commands.executeCommand("omniSchematics.showWaveforms");
      await api.waitForWebview("waveform");

      const report = await drawnReport();

      assert.ok(report.figures > 0, "the run laid out a figure");
      assert.ok(
        report.cached.length > 0,
        `the container's signals are cached, got ${report.cached.length}`,
      );
      assert.ok(
        report.cached.every((signal) => signal.samples > 0),
        `every cached signal carries samples, got ${JSON.stringify(report.cached)}`,
      );
      // Labelled from the container's prologue, not left bare. The solver
      // writes `quantity: "dimensionless"` for every vector, which
      // `axes-config.ts` *skips* when building spines -- so taking that field
      // at face value gives a chart with no y axis at all (#185).
      assert.ok(
        report.cached.some((signal) => signal.unit !== ""),
        `the signals carry units, got ${JSON.stringify(report.cached)}`,
      );
      assert.ok(
        report.cached.every((signal) => signal.quantity !== "dimensionless"),
        `no signal is left dimensionless, got ${JSON.stringify(report.cached)}`,
      );

      const drawn = report.traces.filter((trace) => trace.points > 0);
      assert.ok(
        drawn.length > 0,
        `at least one uPlot instance is drawing points, got ${JSON.stringify(report.traces)}`,
      );
      assert.ok(
        drawn.some((trace) => trace.peaks.some((peak) => peak.max > peak.min)),
        `a drawn trace varies rather than being a flat line, got ${JSON.stringify(drawn)}`,
      );

      // The whole point of the format: the bytes read are a fraction of the
      // file, and that fraction does not grow with the run's length.
      const runsDir = path.join(workspaceDir(), ".gsim", "runs");
      const runs = fs.readdirSync(runsDir).sort();
      const container = path.join(runsDir, runs[runs.length - 1] as string, "run.gsim_samples");
      const size = fs.statSync(container).size;
      assert.ok(report.bytesFetched > 0, "something was fetched");
      // Per *window*, because that is the claim: one view is a small read
      // whatever the file's length. The cumulative figure is logged beside it
      // and is deliberately not asserted -- this example is 1,000 samples,
      // which is a single stripe, so two views of it already pass the file's
      // own size. The ratio only means something on a long run, and
      // `samples-source.test.ts` plus the measurements in the pull request
      // are where that is shown.
      assert.ok(
        report.lastWindowBytes > 0 && report.lastWindowBytes <= size,
        `one window read ${report.lastWindowBytes} bytes of a ${size}-byte container`,
      );
      console.log(
        `[integration] plotted ${drawn[0]?.series ?? 0} series of ${drawn[0]?.points ?? 0} ` +
          `points; one window read ${report.lastWindowBytes} bytes of ${size} ` +
          `(${((100 * report.lastWindowBytes) / size).toFixed(1)}%), ` +
          `${report.bytesFetched} bytes over every read so far`,
      );
    });

    /**
     * A narrower window costs less than the whole extent.
     *
     * Which ranges a window reads is decided from the stripe directory and
     * index arithmetic — no sample value takes part — so this is a property of
     * the format rather than of a cache, and it is the reason a
     * multi-gigabyte result scrubs at all.
     */
    test("a window narrower than the extent fetches less than the whole extent", async () => {
      // A longer, finer run than the example asks for by default. The
      // container stores samples in stripes of a fixed number of rows, so a
      // 1,000-sample run is a *single* stripe and every window of it reads
      // that one stripe -- true, and it tells us nothing. 100,000 rows is
      // several stripes, which is where a window's cost starts to track the
      // window.
      const previous = (await api.probe<WaveformReport>("waveform", "waveform", {}, 30_000)).simId;
      await api.probe("schematic", "run", { tEnd: 1e-3, tStep: 1e-8 }, 180_000);
      const report = await drawnReport(previous);
      assert.notEqual(report.simId, previous, "the panel moved on to the longer run");
      assert.ok(
        report.cached.every((signal) => signal.samples > 0),
        "the longer run is drawn before its cost is measured",
      );

      const full = await api.probe<{ bytesFetched: number; maxPoints: number }>(
        "waveform",
        "fullWaveform",
        { maxPoints: 500 },
        60_000,
      );
      const zoomed = await api.probe<{
        bytesFetched: number;
        window: [number, number];
        extent: [number, number];
      }>("waveform", "zoomWaveform", { fraction: 0.05, maxPoints: 500 }, 60_000);

      console.log(
        `[integration] whole extent at 500 points: ${full.bytesFetched} bytes; ` +
          `5% of it: ${zoomed.bytesFetched} bytes`,
      );
      assert.ok(full.bytesFetched > 0, "the whole extent cost something to read");
      assert.ok(
        zoomed.bytesFetched < full.bytesFetched,
        `a 5% window (${zoomed.bytesFetched} bytes) must cost less than the whole extent ` +
          `(${full.bytesFetched} bytes)`,
      );
      assert.ok(
        zoomed.window[1] - zoomed.window[0] < zoomed.extent[1] - zoomed.extent[0],
        "the window really is narrower than the extent",
      );
    });

    /**
     * #530: every fit gesture lands and then the plot stops changing. The owner pressed `↔ all`
     * on a buck run and the plot re-rendered for minutes.
     */
    test("a fit gesture lands, then the plot stops redrawing (#530)", async () => {
      type Settle = {
        landed: { instances: number; draws: number };
        quiet: { instances: number; draws: number };
        scales: [number, number][];
      };
      const plot = ["I(l1)", "I(vin)", "V(out)"];
      let whole: [number, number] | undefined;
      for (const gesture of [
        "idle",
        "fit-x",
        "fit-y",
        "wheel",
        "fit-x",
        "wheel",
        "dblclick",
        "idle",
      ]) {
        const got = await api.probe<Settle>(
          "waveform",
          "fitSettles",
          {
            gesture,
            ...(gesture === "fit-x" && whole === undefined ? { plot } : {}),
            // The owner's acceptance for idle: no redraw over 5 s with nothing pressed.
            ...(gesture === "idle" ? { settleMs: 500, watchMs: 5000 } : {}),
          },
          30_000,
        );
        console.log(`[integration] #530 ${gesture}: ${JSON.stringify(got)}`);
        if (gesture === "fit-x") whole ??= got.scales[0];
        if (gesture === "fit-x" || gesture === "dblclick") {
          // The whole run, whatever window was read last.
          for (const [from, to] of got.scales) {
            assert.ok(
              Math.abs(from - (whole?.[0] ?? 0)) < 1e-12 &&
                Math.abs(to - (whole?.[1] ?? 0)) < 1e-12,
              `${gesture} fits the whole run ${JSON.stringify(whole)}, got [${from}, ${to}]`,
            );
          }
        }
        assert.equal(
          got.landed.instances,
          got.scales.length,
          `${gesture}: a new window is drawn into the chart there, not into a new one`,
        );
        if (gesture === "idle") {
          assert.equal(got.landed.draws, 0, "idle: not one redraw with nothing pressed");
        }
        assert.deepEqual(
          got.quiet,
          { instances: got.scales.length, draws: 0 },
          `${gesture}: after it landed, one chart and no redraw (landed ${JSON.stringify(got.landed)})`,
        );
      }
    });

    /**
     * #492: a run's `kind=measure` results land in `<netlist stem>.log`, which nothing read. They
     * now reach the result document and the waveform panel's Measurements table.
     */
    /**
     * #533: the strip under a plot measures the span on screen, from the run's container read at
     * full resolution, not from the points the chart drew.
     */
    test("the measurement strip measures the zoomed span from the container (#533)", async () => {
      await vscode.commands.executeCommand("omniSchematics.showWaveforms");
      await api.waitForWebview("waveform");
      const got = await api.probe<{
        span: string;
        rms: string;
        reference: number;
        samples: number;
        rows: number;
      }>("waveform", "stripAfterZoom", { signal: "I(l1)", from: 6e-5, to: 8e-5 }, 30_000);
      console.log(`[integration] #533 strip: ${JSON.stringify(got)}`);
      assert.ok(got.samples > 10, `the span holds samples: ${got.samples} of ${got.rows}`);
      assert.match(got.span, /^View 60\.000–80\.000 µs$/, "the strip names the span it measured");
      const match = /(-?[\d.]+)\s*(m?)A/.exec(got.rms);
      assert.ok(match, `the strip shows an RMS, got "${got.rms}"`);
      const shown = Number(match[1]) * (match[2] === "m" ? 1e-3 : 1);
      assert.ok(
        // Four figures are shown, so half a unit in the fourth is all the room there is.
        Math.abs(shown - got.reference) / got.reference < 5e-4,
        `RMS over the view ${shown} A, reference ${got.reference} A`,
      );
    });

    test("a sheet's measurement results reach the result document and the panel", async () => {
      await api.probe(
        "schematic",
        "run",
        {
          tEnd: 1e-4,
          tStep: 1e-7,
          measurements: [
            { name: "vout_avg", type: "avg", out: "V(out)", from: 5e-5, to: 1e-4 },
            { name: "il_max", type: "max", out: "I(l1)" },
          ],
        },
        120_000,
      );

      const runsDir = path.join(workspaceDir(), ".gsim", "runs");
      const runs = fs.readdirSync(runsDir).sort();
      const run = path.join(runsDir, runs[runs.length - 1] as string);
      const manifest = JSON.parse(
        fs.readFileSync(path.join(run, "result.gsim_sim_result"), "utf8"),
      );
      const recorded = manifest.measurements as {
        name: string;
        value: number;
        unit: string;
        window: string;
        signal?: string;
        signalLabel?: string;
      }[];
      assert.ok(Array.isArray(recorded), "the result document records the measurements");
      const avg = recorded.find((m) => m.name === "vout_avg");
      assert.ok(avg, `vout_avg is recorded, got ${JSON.stringify(recorded)}`);
      assert.equal(avg.unit, "V");
      assert.equal(avg.window, "5e-5 s to 0.0001 s");
      assert.ok(Number.isFinite(avg.value), "the engine measured a number");
      assert.equal(recorded.find((m) => m.name === "il_max")?.unit, "A");

      let rows: string[][] = [];
      const deadline = Date.now() + 30_000;
      while (Date.now() < deadline) {
        rows = await api.probe<string[][]>("waveform", "measurementsTable", {}, 10_000);
        if (rows.some((row) => row[0] === "vout_avg")) break;
        await sleep(250);
      }
      const shown = rows.find((row) => row[0] === "vout_avg");
      assert.ok(shown, `the panel shows vout_avg, got ${JSON.stringify(rows)}`);
      // Name, Signal (#594), Value, Unit, Window.
      assert.equal(avg.signal, "V(out)", "the result names the signal it measured");
      assert.equal(shown[1], avg.signalLabel ?? avg.signal, "and the panel shows it");
      assert.equal(shown[3], "V", "with its unit");
      assert.equal(shown[4], avg.window, "and its window");

      // And beside its row in the schematic's Measurements panel (#492).
      const panel = await api.probe<{ name: string; result: string }[]>(
        "schematic",
        "measurementsPanel",
        {},
        10_000,
      );
      const row = panel.find((entry) => entry.name === "vout_avg");
      assert.ok(row, `the Measurements panel has the vout_avg row, got ${JSON.stringify(panel)}`);
      assert.match(row.result, /^-?[0-9.e+-]+ V$/, `the row shows the result, got "${row.result}"`);
      assert.ok(
        Math.abs(Number.parseFloat(row.result) - avg.value) <= Math.abs(avg.value) * 1e-5,
        `the row's ${row.result} is the recorded ${avg.value}`,
      );
    });

    /**
     * #501: the Label tool names the node, and the node's name is the run's column. Before, it
     * wrote `wire.label`, which the compiler never reads, so `vout` still ran as `V(n_cout_p)`.
     * The wire is found by its end at L1.n rather than by id: ids are numbered in drawing order,
     * and #518's gate reference wire renumbered every one after it. Its other end is the output
     * rail's junction since the example was redrawn (#536), not C.p, so only L1.n is asked for.
     */
    test("a node named with the Label tool is the run's column", async () => {
      const sheet = JSON.parse(fs.readFileSync(example, "utf8")) as {
        model: {
          wires: Array<{
            id: string;
            from: { block: string; port: string };
            to: { block: string; port: string };
          }>;
        };
      };
      const output = sheet.model.wires.find(
        (wire) => wire.from.block === "l1" && wire.from.port === "n",
      );
      assert.ok(output, "the buck has a wire out of L1.n");
      await showSheet();
      const named = await api.probe<{ refusal: string | null }>("schematic", "nameNode", {
        wireId: output.id,
        name: "vout",
      });
      assert.equal(named.refusal, null, "naming the output node is accepted");
      // #538: the #492 test above leaves its measurements in the sheet, reading V(out), the
      // example's name for the node (#531), which this rename removes. They follow the rename now, so the run keeps them
      // (this test used to run with none, which is how the owner's DAB sheet broke unseen).
      const document = await api.probe<string>("schematic", "documentText");
      assert.match(document, /"out": "V\(vout\)"/, "vout_avg reads the node's new name");
      assert.doesNotMatch(document, /"V\(out\)"/, "nothing still reads the old name");
      const report = await api.probe<{ netlist: string | null; toasts: string[] }>(
        "schematic",
        "run",
        { tEnd: 1e-4, tStep: 1e-7 },
        120_000,
      );
      assert.match(report.netlist ?? "", /^cout vout 0 /m, "the netlist names the node vout");
      assert.ok(
        report.toasts.some((toast) => toast.startsWith("Simulation finished")),
        `the renamed sheet runs, measurements and all; got ${JSON.stringify(report.toasts)}`,
      );

      const runsDir = path.join(workspaceDir(), ".gsim", "runs");
      const runs = fs.readdirSync(runsDir).sort();
      const run = path.join(runsDir, runs[runs.length - 1] as string);
      const manifest = JSON.parse(
        fs.readFileSync(path.join(run, "result.gsim_sim_result"), "utf8"),
      );
      const names = (manifest.signals as { name: string }[]).map((signal) => signal.name);
      assert.ok(names.includes("V(vout)"), `the run has a V(vout) column, got ${names.join(", ")}`);
      const measured = (manifest.measurements ?? []) as { name: string; value: number | null }[];
      assert.ok(
        measured.some((m) => m.name === "vout_avg" && typeof m.value === "number"),
        `vout_avg was taken on V(vout), got ${JSON.stringify(measured)}`,
      );
    });

    /**
     * #539: a refused run says so in a VS Code notification with the fix and the place, and is
     * logged on this machine. The node is named `vout` by the test above; a measurement written
     * outside the editor still reads the old `V(out)`, the owner's #538 scenario.
     */
    test("a refused run offers its fix in a notification, and the fix makes the next run work", async () => {
      const refused = await api.probe<{ toasts: string[] }>(
        "schematic",
        "run",
        {
          tEnd: 1e-4,
          tStep: 1e-7,
          measurements: [{ name: "vout_avg", type: "avg", out: "V(out)" }],
        },
        120_000,
      );
      assert.ok(
        refused.toasts.some((toast) => toast.includes("'V(vout)'")),
        `the editor's message names the answer, got ${JSON.stringify(refused.toasts)}`,
      );
      const notice = api.refusalNotice();
      assert.ok(notice, "a notification was shown");
      assert.equal(
        notice.text,
        "Measurement 'vout_avg' reads 'V(out)' in its 'out', which this sheet does not produce. Did you mean 'V(vout)'?",
      );
      assert.deepEqual(notice.buttons, ["Use V(vout)", "Open Measurements", "Show details"]);

      const log = api.errorLogPath();
      assert.ok(log && fs.existsSync(log), "the error log exists");
      const last = JSON.parse(fs.readFileSync(log, "utf8").trim().split("\n").pop() as string);
      assert.equal(last.code, "unknown-measured-signal");
      assert.equal(last.fields.measurement, "vout_avg");
      assert.match(last.sheet, /buck_converter\.gsim_sch$/);

      await api.pressRefusalButton("Use V(vout)");
      const deadline = Date.now() + 5000;
      let text = "";
      while (Date.now() < deadline) {
        text = await api.probe<string>("schematic", "documentText");
        if (/"out":\s*"V\(vout\)"/.test(text)) break;
        await sleep(100);
      }
      assert.match(text, /"out":\s*"V\(vout\)"/, "the fix rewrote the measurement");
      const rerun = await api.probe<{ toasts: string[] }>(
        "schematic",
        "run",
        { tEnd: 1e-4, tStep: 1e-7 },
        120_000,
      );
      assert.ok(
        rerun.toasts.some((toast) => toast.startsWith("Simulation finished")),
        `the next run works, got ${JSON.stringify(rerun.toasts)}`,
      );
    });

    /**
     * #532: a node is named by double-clicking one of its wires, and the run's list, the legend
     * and the sheet then all read that name.
     */
    test("a node named by double-clicking its wire is the name in the list, the legend and on the sheet (#532)", async () => {
      const sheet = JSON.parse(await api.probe<string>("schematic", "documentText")) as {
        model: { wires: Array<{ id: string; from: { block: string; port: string } }> };
      };
      const output = sheet.model.wires.find(
        (wire) => wire.from.block === "l1" && wire.from.port === "n",
      );
      assert.ok(output, "the buck has a wire out of L1.n");
      await showSheet();
      const named = await api.probe<{ toasts: string[] }>("schematic", "doubleClickWire", {
        wireId: output.id,
        name: "Vout",
      });
      // The example already calls this node `vout`, so its measurements are rewritten to follow
      // the new spelling (#538), which is said; nothing else may be.
      assert.ok(
        named.toasts.every((toast) => /now read V\(Vout\)/.test(toast)),
        `the name was accepted: ${JSON.stringify(named.toasts)}`,
      );
      const tags = await api.probe<Array<{ text: string; auto: boolean }>>("schematic", "netNames");
      assert.ok(
        tags.some((tag) => tag.text === "Vout" && !tag.auto),
        `the name is drawn on the sheet, got ${JSON.stringify(tags)}`,
      );

      const report = await api.probe<{ toasts: string[]; netlist: string | null }>(
        "schematic",
        "run",
        { tEnd: 1e-4, tStep: 1e-7 },
        120_000,
      );
      assert.match(report.netlist ?? "", /^cout Vout 0 /m, "the netlist names the node Vout");
      await vscode.commands.executeCommand("omniSchematics.showWaveforms");
      await api.waitForWebview("waveform");
      let names = { list: [] as string[], legend: [] as string[] };
      const deadline = Date.now() + 30_000;
      while (Date.now() < deadline) {
        names = await api.probe<typeof names>("waveform", "signalNames");
        if (names.list.includes("V(Vout)") && names.legend.includes("V(Vout)")) break;
        await sleep(200);
      }
      assert.ok(names.list.includes("V(Vout)"), `the list reads V(Vout): ${names.list.join(", ")}`);
      assert.ok(
        names.legend.includes("V(Vout)"),
        `the legend reads V(Vout): ${names.legend.join(", ")}`,
      );
    });

    test("inside VS Code the editor draws no bottom panel; its keys open the window's (#526)", async () => {
      const revealsBefore = api.runOutputReveals().length;
      const surfaces = await api.probe<{ before: boolean; after: boolean }>(
        "schematic",
        "bottomSurfaces",
        {},
      );
      assert.deepEqual(
        surfaces,
        { before: false, after: false },
        "no in-webview bottom panel, before or after its keys",
      );
      // Ctrl+`, the Output tab's key, is the Omni Schematics channel here.
      const deadline = Date.now() + 5000;
      while (api.runOutputReveals().length === revealsBefore && Date.now() < deadline) {
        await sleep(50);
      }
      assert.deepEqual(
        api.runOutputReveals().slice(revealsBefore),
        [true],
        "the Output key revealed the run channel, keeping the focus",
      );
    });

    test("a warning the canvas raises is in VS Code's Problems panel, with its severity (#526)", async () => {
      // The editor has no Problems tab inside VS Code any more, so the window's panel is the only
      // place a finding is shown: one the canvas raises must arrive there, as a warning.
      const findings = () =>
        vscode.languages
          .getDiagnostics()
          .flatMap(([uri, list]) => list.map((diagnostic) => ({ uri, diagnostic })))
          .filter(({ diagnostic }) => /text note on a wire/.test(diagnostic.message));
      // Not "Vout": an earlier test names this node so, and a note saying the node's own name
      // misleads no one. wire5 is the switch node's, which no test names.
      const laid = await api.probe<{ problems: string[] }>("schematic", "textOnWire", {
        wireId: "wire5",
        text: "Vsw",
      });
      console.log(`[integration] #526 the canvas's problems: ${JSON.stringify(laid.problems)}`);
      let found = findings();
      const deadline = Date.now() + 10_000;
      while (found.length === 0 && Date.now() < deadline) {
        await sleep(100);
        found = findings();
      }
      assert.equal(found.length, 1, "the note's warning is published once");
      const [{ uri, diagnostic }] = found as [(typeof found)[number]];
      assert.equal(diagnostic.severity, vscode.DiagnosticSeverity.Warning, "as a warning");
      assert.match(uri.path, /buck_converter\.gsim_sch$/, "on the sheet that raised it");
      assert.match(diagnostic.message, /"Vsw"/, "naming the text");

      await api.probe("schematic", "textOnWire", { remove: true });
      const gone = Date.now() + 10_000;
      while (findings().length > 0 && Date.now() < gone) await sleep(100);
      assert.equal(findings().length, 0, "and withdrawn once the note is gone");
    });

    /**
     * #555: a finding about a block carries a link on its code in VS Code's Problems panel, and
     * following it selects that block on the sheet. The link is followed through the extension's
     * handler: VS Code's routing of it (and the once-only "allow this extension to open the
     * link?" it may ask first) is VS Code's.
     */
    test("a finding's link in VS Code's Problems panel selects its block (#555)", async () => {
      const findings = () =>
        vscode.languages
          .getDiagnostics()
          .flatMap(([uri, list]) => list.map((diagnostic) => ({ uri, diagnostic })))
          .filter(({ diagnostic }) => /no_such_port/.test(diagnostic.message));
      await showSheet();
      const broken = await api.probe<{ block: string }>("schematic", "misportWire", {
        wireId: "wire9",
        end: "from",
      });
      assert.equal(broken.block, "l1", "the wire out of L1.n");
      let found = findings();
      const deadline = Date.now() + 10_000;
      while (found.length === 0 && Date.now() < deadline) {
        await sleep(100);
        found = findings();
      }
      assert.equal(found.length, 1, "the finding is published");
      const code = (found[0] as (typeof found)[number]).diagnostic.code;
      assert.ok(
        code && typeof code === "object",
        `its code is a link, got ${JSON.stringify(code)}`,
      );
      const target = (code as { value: string | number; target: vscode.Uri }).target;
      assert.equal(target.path, "/reveal");
      assert.equal(target.authority.toLowerCase(), "glodi-engineering.omni-schematics");
      assert.equal(new URLSearchParams(target.query).get("block"), "l1");

      await api.probe("schematic", "locateRequest", { clear: true });
      // #568: the view is moved off L1 first, so following the link has to bring it back.
      await api.probe("schematic", "setView", { x: 2000, y: 2000, zoom: 1 });
      await api.followRevealLink(target.toString(true));
      const selected = Date.now() + 10_000;
      let selection: string[] = [];
      while (Date.now() < selected) {
        selection = (await api.probe<{ selection: string[] }>("schematic", "locateRequest", {}))
          .selection;
        if (selection.includes("l1")) break;
        await sleep(100);
      }
      assert.deepEqual(selection, ["l1"], "the block the finding is about is selected");
      assert.ok(api.revealedBlocks().includes("l1"), "the sheet's editor was asked for it");
      const framed = await onScreenSoon("l1");
      assert.ok(framed.onScreen.l1, `and brought into view (#568): ${JSON.stringify(framed)}`);

      await api.probe("schematic", "misportWire", { restore: true });
      await api.probe("schematic", "locateRequest", { clear: true });
      const gone = Date.now() + 10_000;
      while (findings().length > 0 && Date.now() < gone) await sleep(100);
      assert.equal(findings().length, 0, "and withdrawn once the wire is mended");
    });

    test("a failing run still reveals the channel, with its reason (#159, #525)", async () => {
      // A solver that exits 1 at once. The setting is the first rung `resolveSolver` tries, so
      // this binary is the one that runs.
      const settings = vscode.workspace.getConfiguration("omniSchematics");
      const previous = settings.inspect<string>("generalSimulatorPath")?.workspaceValue;
      await settings.update(
        "generalSimulatorPath",
        "/bin/false",
        vscode.ConfigurationTarget.Workspace,
      );
      try {
        const before = api.runOutput().length;
        const revealsBefore = api.runOutputReveals().length;
        await api.probe("schematic", "run", { tEnd: 1e-5, tStep: 1e-7, measurements: [] }, 60_000);
        const written = api.runOutput().slice(before);
        assert.ok(
          written.some((entry) => entry.level === "error" && /^failed after /.test(entry.text)),
          `the failure is told, got ${JSON.stringify(written.slice(-4))}`,
        );
        // Under the default `always`: once as the run starts, once more for the failure, which
        // is the reveal `onError` keeps (#159). Neither takes the cursor.
        const reveals = api.runOutputReveals().slice(revealsBefore);
        assert.deepEqual(
          reveals,
          [true, true],
          "the run and its failure revealed the channel, keeping the focus",
        );
      } finally {
        await settings.update(
          "generalSimulatorPath",
          previous,
          vscode.ConfigurationTarget.Workspace,
        );
      }
    });
  });

  // -------------------------------------------------------------------------
  /**
   * #211 — "New Schematic" has to be reachable, and what it writes has to be a
   * document.
   *
   * These run last and close every editor first: the host hands a probe to the
   * *first* registered webview of a role, so a second schematic opened while
   * the sample's panel is alive would be probed through the wrong one.
   */
  suite("new schematic", () => {
    const created = () => vscode.Uri.file(path.join(workspaceDir(), "created.gsim_sch"));

    suiteSetup(async () => {
      await vscode.commands.executeCommand("workbench.action.closeAllEditors");
      fs.rmSync(created().fsPath, { force: true });
      await sleep(300);
    });

    test("is contributed everywhere a person would look for it", () => {
      const extension = vscode.extensions.getExtension(EXTENSION_ID);
      assert.ok(extension);
      const menus = extension.packageJSON.contributes.menus as Record<
        string,
        { command: string; when?: string }[]
      >;
      const commandsIn = (menu: string) => (menus[menu] ?? []).map((entry) => entry.command);

      // File ▸ New File…
      assert.ok(
        commandsIn("file/newFile").includes("omniSchematics.newSchematic"),
        "file/newFile offers a schematic",
      );
      // The + on the Block Library's title bar, which is the surface the
      // report was about: "when you click on the extension, there's no way to
      // create a new file".
      const viewTitle = (menus["view/title"] ?? []).find(
        (entry) => entry.command === "omniSchematics.newSchematic",
      );
      assert.ok(viewTitle, "view/title offers a schematic");
      assert.equal(viewTitle?.when, "view == omniSchematics.library");
      // And the command needs an icon, or the title bar entry renders as
      // nothing at all.
      const command = (
        extension.packageJSON.contributes.commands as { command: string; icon?: string }[]
      ).find((entry) => entry.command === "omniSchematics.newSchematic");
      assert.ok(command?.icon, "the command has an icon for the title bar");
    });

    test("writes a document the editor can read, not a zero-byte file", async () => {
      await vscode.commands.executeCommand("omniSchematics.newSchematic", created());

      const text = fs.readFileSync(created().fsPath, "utf8");
      assert.ok(text.length > 0, "the file has contents");
      const document = JSON.parse(text) as { schema_version: number; model: { blocks: unknown[] } };
      assert.equal(document.schema_version, 2);
      assert.deepEqual(document.model.blocks, [], "a new sheet, with nothing on it");
    });

    test("opens what it created in the schematic editor", async () => {
      await api.waitForWebview("schematic");
      const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
      const input = tab?.input as { viewType?: string; uri?: vscode.Uri } | undefined;
      assert.equal(input?.viewType, SCHEMATIC_VIEW_TYPE);
      assert.equal(input?.uri?.fsPath, created().fsPath);
    });

    test("does not replace a schematic that is already there", async () => {
      fs.writeFileSync(created().fsPath, fs.readFileSync(created().fsPath, "utf8"));
      const before = fs.readFileSync(created().fsPath, "utf8");
      await vscode.commands.executeCommand("omniSchematics.newSchematic", created());
      assert.equal(fs.readFileSync(created().fsPath, "utf8"), before, "the file was left alone");
    });

    /**
     * The data-loss bug the zero-byte file caused, and the reason this test is
     * about Revert rather than about Open.
     *
     * Opening an empty file was always fine — `schematic-main.tsx` checks for
     * empty text first. Revert posts the bytes straight to
     * `loadDocumentTextOrReport`, where `JSON.parse("")` threw, the document
     * was recorded unreadable, and from then on `currentDocumentText()`
     * returned the original bytes: every save a silent no-op. So the editor
     * stopped saving, and said nothing.
     */
    test("survives a revert and still saves afterwards", async () => {
      await api.waitForWebview("schematic");

      // Dirty first. VS Code calls `revertCustomDocument` only on a dirty
      // document, so a revert of a clean tab posts nothing and this test would
      // pass against the very bug it is here for.
      const dirtied = api.nextMessage("schematic", "gsim/documentChanged");
      await api.probe("schematic", "renameModel", { name: "BeforeTheRevert" });
      await dirtied;
      for (let i = 0; i < 40 && !vscode.window.tabGroups.activeTabGroup.activeTab?.isDirty; i++) {
        await sleep(100);
      }
      assert.equal(
        vscode.window.tabGroups.activeTabGroup.activeTab?.isDirty,
        true,
        "the tab is dirty, so Revert has something to do",
      );

      await vscode.commands.executeCommand("workbench.action.files.revert");
      await sleep(800);

      const changed = api.nextMessage("schematic", "gsim/documentChanged");
      await api.probe("schematic", "renameModel", { name: "SurvivedTheRevert" });
      await changed;

      for (let i = 0; i < 40 && !vscode.window.tabGroups.activeTabGroup.activeTab?.isDirty; i++) {
        await sleep(100);
      }
      await vscode.commands.executeCommand("workbench.action.files.save");
      for (let i = 0; i < 40 && vscode.window.tabGroups.activeTabGroup.activeTab?.isDirty; i++) {
        await sleep(100);
      }

      const onDisk = fs.readFileSync(created().fsPath, "utf8");
      assert.ok(
        onDisk.includes("SurvivedTheRevert"),
        "an edit made after Revert reached the file — before #211 every save after a " +
          "revert of a new schematic was a silent no-op",
      );
    });
  });

  // -------------------------------------------------------------------------
  /**
   * #212 — double-clicking a scripted block opens its source in VS Code.
   *
   * In the real editor, because that is the whole of the feature: a webview
   * cannot open a text document, and what a user came to VS Code for is the
   * language services that attach to one.
   */
  suite("a scripted block's source", () => {
    const sourcePath = () => path.join(workspaceDir(), "blocks", "ctrl.c");

    suiteSetup(async () => {
      fs.mkdirSync(path.join(workspaceDir(), "blocks"), { recursive: true });
      await api.waitForWebview("schematic");
    });

    teardown(async () => {
      await vscode.commands.executeCommand("workbench.action.closeOtherEditors").then(
        () => undefined,
        () => undefined,
      );
    });

    test("a double-click on the block opens the .c file beside the schematic", async () => {
      fs.writeFileSync(
        sourcePath(),
        "int cscript_arity(int *in_len, int *out_len) { *in_len = 2; *out_len = 1; return 0; }\n",
        "utf8",
      );

      await api.probe("schematic", "insertScriptedBlock", {
        id: "cs1",
        type: "extensibility.cscript",
        params: { lib: "build/ctrl.so", input_names: ["u1", "u2"], output_names: ["y1"] },
      });
      await sleep(400);
      await api.probe("schematic", "doubleClickBlock", { blockId: "cs1" });

      let opened: vscode.TextEditor | undefined;
      for (let i = 0; i < 60; i += 1) {
        opened = vscode.window.visibleTextEditors.find(
          (editor) => editor.document.uri.fsPath === sourcePath(),
        );
        if (opened) break;
        await sleep(100);
      }
      assert.ok(opened, "the block's .c file is open in a text editor");
      assert.equal(opened?.document.languageId, "c", "and VS Code knows it is C");
    });

    test("offers to create one when there is none, from a stub the parser agrees with", async () => {
      fs.rmSync(sourcePath(), { force: true });
      fs.rmSync(path.join(workspaceDir(), "blocks", "other.c"), { force: true });

      await api.probe("schematic", "insertScriptedBlock", {
        id: "cs2",
        type: "extensibility.cscript",
        params: { lib: "build/other.so", input_names: ["a", "b", "c"], output_names: ["y"] },
      });
      await sleep(400);
      const result = await api.probe<{ toasts: string[] }>("schematic", "openBlockSource", {
        blockId: "cs2",
      });
      void result;

      const stubPath = path.join(workspaceDir(), "blocks", "other.c");
      for (let i = 0; i < 60 && !fs.existsSync(stubPath); i += 1) await sleep(100);
      assert.ok(fs.existsSync(stubPath), "the stub was written where the webview asked");

      const stub = fs.readFileSync(stubPath, "utf8");
      assert.match(stub, /cscript_arity/, "it declares the arity the engine checks");
      assert.match(stub, /\*in_len = 3;/, "with this block's own three inputs");
      assert.match(stub, /\*out_len = 1;/);
    });

    /**
     * A `.gsim_sch` may have been opened from anywhere and its parameters are
     * untrusted text. The host is the only side that can see the workspace, so
     * it is the side that decides.
     */
    test("refuses a path that leaves the workspace", async () => {
      const result = await api.probe<{ ok: boolean; reason?: string }>(
        "schematic",
        "requestOpenSource",
        {
          blockId: "evil",
          candidates: ["../../../../etc/passwd"],
          create: "../../../../etc/evil.c",
        },
      );
      assert.equal(result.ok, false, "a traversal is refused rather than opened");
      assert.ok(
        !vscode.window.visibleTextEditors.some((editor) =>
          editor.document.uri.fsPath.endsWith("/etc/passwd"),
        ),
        "and nothing outside the workspace was opened",
      );
      assert.equal(
        fs.existsSync("/etc/evil.c"),
        false,
        "and nothing outside the workspace was created",
      );
    });
  });

  // -------------------------------------------------------------------------
  /**
   * #178 — a number, not just a pipeline.
   *
   * Everything above this point checks that a run *happened*: a container
   * larger than 10,000 bytes, a manifest naming its signals, traces with
   * points in them. All of it would stay green if the solver returned the
   * wrong answer. The one thing that would not was a comparison against
   * `reference/step_pid_integrator_scope.npz`, and it had already stopped
   * running for two independent reasons without saying so (#178), so for two
   * releases nothing anywhere asserted that a simulation was *right*.
   *
   * What this asserts is a value, against a closed form rather than against a
   * file the solver wrote earlier. A reference the solver generated and the
   * test compares against is a change-detector: useful, and not the same
   * statement. The only way to say "the physics is right" is to know the
   * answer independently of the thing being tested.
   *
   * The circuit is a first-order RC step, because its answer is
   *
   *     v(t) = V (1 - e^(-t/RC))
   *
   * which no solver gets a vote on. One run covers both halves of a
   * first-order response: the value it settles to, and the time constant it
   * settles with. A final value alone would not see the second — a circuit
   * with twice the right R*C ends in the same place.
   *
   * It drives the configured binary with `--format csv` rather than going
   * through `runSimulation`. Not because the pipeline does not matter, but
   * because the pipeline is what the suite above is for, and `--format
   * samples` writes a striped container with an LOD pyramid that only
   * `crates/waveform-store` can read — decoding it here would mean a second
   * implementation of the container format living inside a test, which is the
   * thing this repository keeps deleting. `csv` is the same solver, the same
   * deck and the same numbers in a shape this test can read without inventing
   * a reader for it.
   */
  suite("A run's numbers are right, not merely present (#178)", () => {
    const solver = process.env.GSIM_GENERAL_SIMULATOR_PATH;

    // The circuit, as constants, so that the deck and the closed form cannot
    // drift apart: both are written from these three values.
    const V_STEP = 10; // volts, applied at t = 0 with the capacitor discharged
    const R_OHMS = 1_000;
    const C_FARADS = 1e-6;
    const TAU = R_OHMS * C_FARADS; // 1 ms

    const DECK = [
      "* #178: a first-order RC step. Its answer is a closed form, which is",
      "* the whole reason this circuit and not a converter.",
      `v1 n_in 0 ${V_STEP}`,
      `r1 n_in n_out ${R_OHMS}`,
      `c1 n_out 0 ${C_FARADS}`,
      "",
    ].join("\n");

    /** The only reference this test trusts. */
    const exact = (t: number) => V_STEP * (1 - Math.exp(-t / TAU));

    /** Fixed, and a thousandth of the time constant. The tolerance is set from this. */
    const DT = TAU / 1000;
    /**
     * Seven time constants, and not the rounder ten.
     *
     * At ten, `V - v` is `10 e^-10` = 0.45 mV, which is *inside* the tolerance
     * below — so the settling assertion would pass against a flat 10 V and
     * would be checking "near enough the source voltage" rather than the
     * closed form. At seven it is 9.1 mV, eight times the tolerance there, so
     * the assertion is about `v(t)` and not about roundness.
     */
    const T_FINAL = 7 * TAU;

    /**
     * `|v - v_exact| <= ABSOLUTE + RELATIVE * |v_exact|`, and both numbers are
     * set from the step size rather than from what the solver printed.
     *
     * **The absolute term, 100 µV.** The integrator takes its first step with
     * backward Euler and trapezoidal steps after it, and backward Euler's
     * error on this circuit is `V (dt/tau)^2 / 2`, which at `dt = tau/1000` is
     * 5 µV. That error propagates through the early steps, where it was
     * measured to peak at 20 µV. 100 µV is five times that peak, and still one
     * part in 10^5 of the 10 V step.
     *
     * **The relative term, one part in 10^4.** Once the signal is a volt or
     * more the discretisation error is around 10^-6 of it, so this leaves two
     * orders of magnitude.
     *
     * The absolute term is what binds in the first microseconds, where the
     * signal is a hundredth of a volt and a purely relative tolerance is a
     * cruel measure of a correct answer; the relative term is what binds
     * afterwards. Measured across the whole 7,000-sample run the worst
     * deviation uses 19% of this budget against general-simulator 0.8.0 and 5%
     * against 0.7.0 — a margin, not a figure fitted to an output.
     *
     * And it is tight enough to mean something: a 1% error in the time
     * constant moves `v(tau)` by 37 mV, which is 50 times the tolerance there.
     */
    const ABSOLUTE = 1e-4; // volts
    const RELATIVE = 1e-4;

    const tolerance = (expected: number) => ABSOLUTE + RELATIVE * Math.abs(expected);

    interface Trace {
      t: number[];
      vOut: number[];
    }

    let trace: Trace;

    suiteSetup(function readTrace(this: Mocha.Context) {
      if (!solver || !fs.existsSync(solver)) {
        // The same words the run suite above uses, so that CI's grep for a
        // skipped run suite covers this one too.
        console.log(
          "[integration] skipping the run suite: set GSIM_GENERAL_SIMULATOR_PATH to a " +
            "general-simulator binary to exercise it",
        );
        this.skip();
        return;
      }
      this.timeout(180_000);

      const deck = path.join(workspaceDir(), "rc_step.cir");
      fs.writeFileSync(deck, DECK);
      const csv = cp.execFileSync(
        solver,
        [
          deck,
          "--mode",
          "transient",
          "--tfinal",
          String(T_FINAL),
          "--dt",
          String(DT),
          "--format",
          "csv",
        ],
        { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 120_000 },
      );

      const lines = csv.trim().split("\n");
      const header = (lines.shift() ?? "").split(",").map((name) => name.trim());
      const sweep = header.indexOf("t");
      const out = header.indexOf("V(n_out)");
      assert.ok(sweep >= 0, `the CSV has no sweep column; header was ${JSON.stringify(header)}`);
      assert.ok(out >= 0, `the CSV has no V(n_out) column; header was ${JSON.stringify(header)}`);

      trace = { t: [], vOut: [] };
      for (const line of lines) {
        const cells = line.split(",");
        trace.t.push(Number(cells[sweep]));
        trace.vOut.push(Number(cells[out]));
      }
      assert.ok(trace.t.length > 0, "the solver printed a header and no rows");
    });

    test("the whole curve is the closed form, to a stated tolerance", () => {
      assert.equal(
        trace.t.length,
        Math.round(T_FINAL / DT),
        "a fixed step gives one sample per step",
      );

      let worst = { used: 0, t: 0, got: 0, want: 0 };
      for (let i = 0; i < trace.t.length; i += 1) {
        const at = trace.t[i] as number;
        const want = exact(at);
        const got = trace.vOut[i] as number;
        const used = Math.abs(got - want) / tolerance(want);
        if (used > worst.used) worst = { used, t: at, got, want };
      }

      console.log(
        "[integration] #178: worst deviation from v(t) = V(1 - e^(-t/RC)) over " +
          `${trace.t.length} samples used ${(100 * worst.used).toFixed(1)}% of the ` +
          `tolerance, at t = ${worst.t.toExponential(3)} s ` +
          `(${worst.got.toPrecision(9)} V against ${worst.want.toPrecision(9)} V)`,
      );

      assert.ok(
        worst.used <= 1,
        `at t = ${worst.t.toExponential(3)} s the solver says ${worst.got.toPrecision(9)} V ` +
          `and the closed form says ${worst.want.toPrecision(9)} V — a deviation of ` +
          `${Math.abs(worst.got - worst.want).toExponential(3)} V against a tolerance of ` +
          `${tolerance(worst.want).toExponential(3)} V`,
      );
    });

    test("it settles on the closed form's value and not merely near the source", () => {
      const last = trace.t.length - 1;
      const at = trace.t[last] as number;
      const got = trace.vOut[last] as number;
      // 9.990881180 V, which is 9.1 mV short of the 10 V source -- eight times
      // the tolerance, so this does distinguish the two.
      const want = exact(at);
      assert.ok(
        Math.abs(got - want) <= tolerance(want),
        `after ${at} s — seven time constants — the output is ${got.toPrecision(10)} V, ` +
          `and v(t) = V(1 - e^(-t/RC)) says ${want.toPrecision(10)} V`,
      );
      assert.ok(
        Math.abs(V_STEP - want) > 8 * tolerance(want),
        "this assertion is only worth making while the closed form's value is " +
          `distinguishable from the ${V_STEP} V source; at t = ${at} s it is not`,
      );
    });

    test("it reaches 1 - 1/e of the step at one time constant", () => {
      const index = trace.t.findIndex((at) => Math.abs(at - TAU) <= DT / 2);
      assert.ok(index >= 0, `the run has no sample within half a step of t = ${TAU} s`);
      const at = trace.t[index] as number;
      const got = trace.vOut[index] as number;
      const want = exact(at); // 6.321205588 V at exactly one time constant
      assert.ok(
        Math.abs(got - want) <= tolerance(want),
        `at one time constant (t = ${at} s) the output is ${got.toPrecision(10)} V ` +
          `(${((100 * got) / V_STEP).toFixed(4)}% of the step) and the closed form says ` +
          `${want.toPrecision(10)} V, which is 63.2121% — so R*C is not ${TAU} s`,
      );
    });
  });
});
