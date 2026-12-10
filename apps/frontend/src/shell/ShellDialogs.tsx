import { useEffect, useState } from "react";

import { BuildPlanEditor } from "../inspector/BuildPlanEditor";
import { BusTypesEditor } from "../inspector/BusTypesEditor";
import { ParamTable } from "../inspector/ParamTable";
import { isVsCodeHost, requestSource } from "../ipc/vscode-host";
import type { Block } from "../model/types";
import { SimSettingsPanel } from "../simulation/SimSettingsPanel";
import { useGraphStore, useUiStore } from "../store";
import { KeyboardShortcutsDialog } from "./KeyboardShortcutsDialog";

/**
 * The dialogs and global keybindings that used to hang off `shell/TopBar`.
 *
 * TopBar itself was the application menu bar — File/Edit/Selection/View/Help
 * dropdowns whose items all dispatched into `App`'s `handleAction`. VS Code
 * supplies that menu bar (and a command palette) once the canvas is hosted in
 * a custom editor, so the menu is gone; but the four dialogs it owned and the
 * two global shortcuts it installed are real functionality, so they live on
 * here, mounted by `App` and driven by events rather than by menu clicks.
 *
 * Opened by — and every line here names the action that dispatches the event,
 * because #333 found three of these listening for an event nothing sent. The
 * old version of this list named the two wired ones by their action and the
 * three dead ones by themselves, which is exactly how it survived review.
 * `dialogs-are-reachable.test.ts` now checks the list rather than trusting it.
 *
 * - `gensim:open-sim-settings`  — `simulate.config`
 * - `gensim:open-model-params`  — `simulate.params`, the .PARAM table (#333)
 * - `gensim:open-build-plan`    — `simulate.build`, §20's build plan (#263)
 * - `gensim:open-bus-types`     — `simulate.bus-types`, and the bus inspector's own button (#367)
 * - `gensim:open-shortcuts`     — `shell.shortcuts`, every registered chord (#333)
 * - `Ctrl+Shift+R`              — simulation settings
 * - `Ctrl+Alt+D`                — toggle the signal-dimension overlay (FE-65)
 *
 * An About dialog was here too. It was unreachable for the same reason, it
 * announced the pre-#83 product name, and VS Code's Extensions view already
 * states the installed version, so #333 deleted it rather than giving it a door.
 *
 * Routing these through events rather than props keeps them reachable from the
 * in-app command palette *and* from VS Code commands contributed by the
 * extension, without either surface needing a React handle.
 */
/** How many bus blocks name each bus type, subsystem bodies included. */
function busTypeUsage(blocks: Block[]): Record<string, number> {
  const usage: Record<string, number> = {};
  const walk = (list: Block[]) => {
    for (const block of list) {
      const name = block.params.bus_type;
      if (block.type.startsWith("routing.bus_") && typeof name === "string" && name !== "") {
        usage[name] = (usage[name] ?? 0) + 1;
      }
      if (block.subsystem?.blocks) walk(block.subsystem.blocks);
    }
  };
  walk(blocks);
  return usage;
}

export function ShellDialogs() {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [paramsOpen, setParamsOpen] = useState(false);
  const [buildPlanOpen, setBuildPlanOpen] = useState(false);
  const [busTypesOpen, setBusTypesOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  const modelParams = useGraphStore((state) => state.document.model.params);
  // Subscribed, not read once: the editor writes through `setCodeBuild` and must then show
  // what the document holds, including the step it has just added.
  const codeBuild = useGraphStore((state) => state.document.model.code_build);
  const busTypes = useGraphStore((state) => state.document.model.bus_types);
  const rootBlocks = useGraphStore((state) => state.document.model.blocks);
  const toggleDimLabels = useUiStore((state) => state.toggleDimLabels);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey && event.shiftKey && event.key.toLowerCase() === "r") {
        event.preventDefault();
        setSettingsOpen(true);
      }
      // Ctrl+Alt+D — toggle Signal dimensions overlay (FE-65)
      if (event.ctrlKey && event.altKey && event.key.toLowerCase() === "d") {
        event.preventDefault();
        toggleDimLabels();
      }
    };
    const openSettings = () => setSettingsOpen(true);
    const openParams = () => setParamsOpen(true);
    const openBuildPlan = () => setBuildPlanOpen(true);
    const openBusTypes = () => setBusTypesOpen(true);
    const openShortcuts = () => setShortcutsOpen(true);

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("gensim:open-sim-settings", openSettings);
    window.addEventListener("gensim:open-model-params", openParams);
    window.addEventListener("gensim:open-build-plan", openBuildPlan);
    window.addEventListener("gensim:open-bus-types", openBusTypes);
    window.addEventListener("gensim:open-shortcuts", openShortcuts);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("gensim:open-sim-settings", openSettings);
      window.removeEventListener("gensim:open-model-params", openParams);
      window.removeEventListener("gensim:open-build-plan", openBuildPlan);
      window.removeEventListener("gensim:open-bus-types", openBusTypes);
      window.removeEventListener("gensim:open-shortcuts", openShortcuts);
    };
  }, [toggleDimLabels]);

  return (
    <>
      {/* Model parameters (.PARAM) side drawer */}
      {paramsOpen ? (
        <div className="params-drawer-backdrop" onMouseDown={() => setParamsOpen(false)}>
          <div className="params-drawer" onMouseDown={(event) => event.stopPropagation()}>
            <div className="params-drawer__header">
              <strong>Model Parameters (.PARAM)</strong>
              <button
                type="button"
                aria-label="Close params drawer"
                onClick={() => setParamsOpen(false)}
              >
                ✕
              </button>
            </div>
            <div className="params-drawer__body">
              <ParamTable
                params={modelParams.map((p) => ({
                  name: p.name,
                  value: (p.value as string | number) ?? 0,
                  unit: p.unit,
                  doc: p.doc,
                }))}
                onChange={(updated) => {
                  const graph = useGraphStore.getState();
                  graph.transact("update model params", () => {
                    graph.setModelParams(updated);
                  });
                }}
              />
            </div>
          </div>
        </div>
      ) : null}

      {/* The sheet's build plan (§20, #263). The same drawer idiom as .PARAM, because it is
          the same kind of thing: something the sheet declares once and every block uses. */}
      {buildPlanOpen ? (
        <div className="params-drawer-backdrop" onMouseDown={() => setBuildPlanOpen(false)}>
          <div className="params-drawer" onMouseDown={(event) => event.stopPropagation()}>
            <div className="params-drawer__header">
              <strong>Build Plan (code blocks)</strong>
              <button
                type="button"
                aria-label="Close build plan drawer"
                onClick={() => setBuildPlanOpen(false)}
              >
                ✕
              </button>
            </div>
            <div className="params-drawer__body">
              <BuildPlanEditor
                plan={codeBuild}
                params={modelParams.map((entry) => ({ name: entry.name }))}
                readSource={isVsCodeHost() ? (path) => requestSource(path) : null}
                onChange={(plan) => {
                  const graph = useGraphStore.getState();
                  graph.transact("edit build plan", () => {
                    graph.setCodeBuild(plan);
                  });
                }}
              />
            </div>
          </div>
        </div>
      ) : null}

      {/* The sheet's bus types (#367): declared once, named by every bus block. */}
      {busTypesOpen ? (
        // Above the parameter panel: the bus inspector opens this from inside that modal, and
        // closing it returns to the panel with the new types in its drop-down.
        <div
          className="params-drawer-backdrop params-drawer-backdrop--over-modal"
          onMouseDown={() => setBusTypesOpen(false)}
        >
          <div className="params-drawer" onMouseDown={(event) => event.stopPropagation()}>
            <div className="params-drawer__header">
              <strong>Bus Types</strong>
              <button
                type="button"
                aria-label="Close bus types drawer"
                onClick={() => setBusTypesOpen(false)}
              >
                ✕
              </button>
            </div>
            <div className="params-drawer__body">
              <BusTypesEditor
                types={busTypes ?? []}
                usage={busTypeUsage(rootBlocks)}
                onChange={(types, renamed) => {
                  const graph = useGraphStore.getState();
                  graph.transact("edit bus types", () => {
                    graph.setBusTypes(types, renamed);
                  });
                }}
              />
            </div>
          </div>
        </div>
      ) : null}

      {/* Simulation settings dialog */}
      {settingsOpen ? (
        <div className="sim-settings-backdrop" onMouseDown={() => setSettingsOpen(false)}>
          <div className="sim-settings-dialog" onMouseDown={(event) => event.stopPropagation()}>
            <SimSettingsPanel onClose={() => setSettingsOpen(false)} />
          </div>
        </div>
      ) : null}

      {shortcutsOpen ? <KeyboardShortcutsDialog onClose={() => setShortcutsOpen(false)} /> : null}
    </>
  );
}

export default ShellDialogs;
