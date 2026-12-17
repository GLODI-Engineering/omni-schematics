/**
 * #595: the cards a drawn part compiles to besides its output — a voltage sensor's two node reads
 * (`vm_p`, `vm_n`), a signal-controlled source's converter (`vs_u`, `is_u`) — are not on the
 * drawing, so the signal list hides them, a run does not plot them, and the Measurements picker
 * does not offer them. The compile marks them `role: "part"`.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { compileSchematic, initEngine, resetEngineForTests } from "../engine/engine";
import type { ModelDocument } from "../model/types";
import { resetReadoutForTests } from "../params/readout";
import { internalSignalsOf } from "../results/signal-labels";
import type { RunProvenance } from "../shell/run-host";
import { SimulationEditor } from "../simulation/SimulationEditor";
import { useGraphStore, useIpcStore } from "../store";
import { useWaveformStore } from "../store/waveform";
import { SignalBrowser } from "./SignalBrowser";
import { populateWaveformViewer } from "./populate";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const WASM = join(REPO_ROOT, "packages", "gsim-wasm", "pkg", "gsim_wasm_bg.wasm");
const EXAMPLE = join(REPO_ROOT, "examples", "sensed_series_rl.gsim_sch");
/** What a run of the example holds, as the container names it. */
const RUN = [
  "V(in)",
  "V(mirror)",
  "I(Vam)",
  "I(l1)",
  "am_i",
  "is_u",
  "k",
  "sine",
  "vm_n",
  "vm_p",
  "vm_v",
  "vs_u",
];

let internal: Set<string>;

beforeAll(async () => {
  resetEngineForTests();
  resetReadoutForTests();
  const engine = await initEngine(new Uint8Array(readFileSync(WASM)));
  const doc: ModelDocument = JSON.parse(readFileSync(EXAMPLE, "utf8"));
  internal = internalSignalsOf(compileSchematic(engine, doc.model).provenance as RunProvenance);
}, 30_000);

afterEach(cleanup);

describe("a part's internal signals (#595)", () => {
  it("are the cards the compile marks as a part's, and not its output", () => {
    expect([...internal].sort()).toEqual(["is_u", "vm_n", "vm_p", "vs_u"]);
  });

  describe("in the waveform viewer", () => {
    beforeEach(() => {
      useWaveformStore.setState({
        figures: new Map(),
        axes: new Map(),
        couplingGroups: new Map(),
        signalCache: new Map(),
        activeAxesId: null,
        internalSignals: new Map(),
      });
      useIpcStore.setState({
        lastManifest: { sim_id: "run-1", signals: RUN, t_start: 0, t_end: 1 },
      });
      useWaveformStore.getState().setInternalSignals("run-1", internal);
    });

    it("are left out of the list, which says how many it hides", () => {
      render(<SignalBrowser />);
      for (const name of ["vm_p", "vm_n", "vs_u", "is_u"])
        expect(screen.queryByText(name)).toBeNull();
      for (const name of ["vm_v", "am_i", "k"]) expect(screen.getByText(name)).toBeTruthy();
      expect(screen.getByRole("note").textContent).toMatch(
        /^4 internal signals of drawn parts hidden/,
      );
    });

    it("are found by a search that names one", () => {
      render(<SignalBrowser />);
      fireEvent.change(screen.getByLabelText("Search signals"), { target: { value: "vm_" } });
      for (const name of ["vm_p", "vm_n", "vm_v"]) expect(screen.getByText(name)).toBeTruthy();
      expect(screen.queryByRole("note")).toBeNull();
    });

    it("are not plotted when a run is laid out", () => {
      populateWaveformViewer({
        sim_id: "run-1",
        signals: RUN.filter((name) => !internal.has(name.toLowerCase())),
      });
      const plotted = [...useWaveformStore.getState().axes.values()].flatMap((axes) =>
        axes.signals.map((ref) => ref.signalName),
      );
      expect(plotted).toContain("vm_v");
      expect(plotted.some((name) => internal.has(name))).toBe(false);
    });
  });

  describe("in the Measurements picker", () => {
    beforeEach(() => {
      useGraphStore.setState(useGraphStore.getInitialState());
      useGraphStore.getState().loadDocument(JSON.parse(readFileSync(EXAMPLE, "utf8")));
      useIpcStore.getState().setRunMeasurements(null);
      render(<SimulationEditor />);
      fireEvent.click(screen.getByRole("tab", { name: "Measurements" }));
    });

    it("are not offered, and one typed by hand is still taken as a signal of the sheet", () => {
      const field = screen.getByLabelText<HTMLInputElement>("v_mirror_rms out");
      fireEvent.focus(field);
      const list = screen.getByLabelText("v_mirror_rms out signals");
      const offered = within(list)
        .getAllByRole("button")
        .map((option) => option.textContent ?? "");
      expect(offered.some((option) => option.startsWith("Vm1.v"))).toBe(true);
      for (const name of internal)
        expect(offered.some((option) => option.includes(name))).toBe(false);
      fireEvent.change(field, { target: { value: "vm_p" } });
      expect(useGraphStore.getState().document.model.simulation.measurements?.[3]?.out).toBe(
        "vm_p",
      );
      expect(screen.queryByText("not a signal this sheet produces")).toBeNull();
    });
  });
});
