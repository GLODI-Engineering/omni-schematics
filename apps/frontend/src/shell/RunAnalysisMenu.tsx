/**
 * The arrow half of the split Run button (#393): the sheet's declared analyses, each one run
 * directly.
 *
 * Run's main face still runs the current analysis -- the sheet's `default_analysis`, or its
 * first. Before this, running any other meant opening the Simulation panel and changing the
 * default first, which edits the document to answer a question about one run. The arrow asks
 * nothing of the document: an entry calls `triggerRun(id)`, the same single request builder the
 * main face uses (#361), so an analysis chosen here is compiled, built and sent exactly as Run
 * would send it -- code blocks and their build plan included.
 *
 * The panel is a portal on `document.body` for the reason `ToolbarOverflow` gives: the toolbar
 * row is a scroll container and would clip it.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import type { Analysis } from "../model/types";
import { useGraphStore, useIpcStore } from "../store";
import { TOOLBAR_PIN_ATTR } from "./ToolbarOverflow";
import { triggerRun } from "./run";

/** Seconds, in the unit a person would write them. */
export function formatSimTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0s";
  if (seconds >= 1) return `${+seconds.toPrecision(3)}s`;
  if (seconds >= 1e-3) return `${+(seconds * 1e3).toPrecision(3)}ms`;
  if (seconds >= 1e-6) return `${+(seconds * 1e6).toPrecision(3)}µs`;
  return `${+(seconds * 1e9).toPrecision(3)}ns`;
}

/**
 * One analysis as the menu names it: its id, then what it is. A transient says its window,
 * because two transients differ by nothing else a person would recognise.
 */
export function describeAnalysis(analysis: Analysis): string {
  const finite = (value: unknown): value is number =>
    typeof value === "number" && Number.isFinite(value);
  switch (analysis.type) {
    case "OP":
      return `${analysis.id} — operating point`;
    case "TRAN":
      return finite(analysis.t_end)
        ? `${analysis.id} — transient, ${formatSimTime(analysis.t_end)}`
        : `${analysis.id} — transient`;
    case "AC":
      return `${analysis.id} — AC sweep`;
    case "DC":
      return `${analysis.id} — DC sweep`;
    default:
      return `${analysis.id} — ${String(analysis.type)}`;
  }
}

/**
 * Can this analysis be continued from a checkpoint?
 *
 * Only a transient that asked for checkpoints. The first half is the engine's rule -- it refuses
 * all three checkpoint flags under `--mode dc`, because a checkpoint is the state of a stepping
 * run -- and the second is this editor's: a run writes a checkpoint only when its analysis
 * declares `checkpoint_every`, so for any other analysis there has never been a file to continue
 * from and offering the entry would be offering a refusal (#498).
 */
function canResume(analysis: Analysis): boolean {
  return (
    analysis.type === "TRAN" &&
    typeof analysis.checkpoint_every === "number" &&
    Number.isFinite(analysis.checkpoint_every) &&
    analysis.checkpoint_every > 0
  );
}

const EMPTY: Analysis[] = [];

export function RunAnalysisMenu() {
  const analyses = useGraphStore((state) => state.document.model.simulation?.analyses ?? EMPTY);
  const current = useGraphStore(
    (state) =>
      state.document.model.simulation?.default_analysis ??
      state.document.model.simulation?.analyses?.[0]?.id ??
      null,
  );
  // An imported deck runs its own analysis card; the sheet's analyses do not apply to it.
  const importedNetlist = useIpcStore((state) => state.importedNetlist);

  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState<{ top: number; left: number } | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (panelRef.current?.contains(target) || buttonRef.current?.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  useLayoutEffect(() => {
    if (!open) return;
    panelRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
  }, [open]);

  if (importedNetlist) return null;

  function toggle() {
    // Under Run, left-aligned with it: the arrow is Run's other half, so the list hangs from
    // the pair rather than from the arrow alone.
    const pair = buttonRef.current?.previousElementSibling ?? buttonRef.current;
    const rect = pair?.getBoundingClientRect();
    if (rect) setAnchor({ top: rect.bottom + 2, left: rect.left });
    setOpen((value) => !value);
  }

  function moveFocus(event: React.KeyboardEvent<HTMLDivElement>, delta: number) {
    event.preventDefault();
    const items = [
      ...(panelRef.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []),
    ];
    if (items.length === 0) return;
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    items[(at + delta + items.length) % items.length]?.focus();
  }

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className="gs-toolbar__btn main-toolbar__run-menu"
        title="Run one of the sheet's analyses"
        aria-label="Choose an analysis to run"
        aria-haspopup="menu"
        aria-expanded={open}
        {...{ [TOOLBAR_PIN_ATTR]: "" }}
        onClick={toggle}
      >
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M2 3.5 L5 6.5 L8 3.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
        </svg>
      </button>
      {open
        ? createPortal(
            <div
              ref={panelRef}
              className="gs-toolbar__overflow-panel"
              role="menu"
              aria-label="Run an analysis"
              style={{ top: `${anchor?.top ?? 0}px`, left: `${anchor?.left ?? 0}px` }}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  setOpen(false);
                  buttonRef.current?.focus();
                } else if (event.key === "ArrowDown") {
                  moveFocus(event, 1);
                } else if (event.key === "ArrowUp") {
                  moveFocus(event, -1);
                }
              }}
            >
              {analyses.length === 0 ? (
                <button
                  type="button"
                  role="menuitem"
                  className="gs-toolbar__overflow-item"
                  disabled
                >
                  This sheet declares no analysis
                </button>
              ) : (
                analyses.flatMap((analysis) => [
                  <button
                    key={analysis.id}
                    type="button"
                    role="menuitem"
                    className="gs-toolbar__overflow-item"
                    // The one Run's main face runs, marked the way the overflow menu marks a
                    // pressed control.
                    aria-pressed={analysis.id === current || undefined}
                    title={analysis.id === current ? "What Run runs" : undefined}
                    onClick={() => {
                      setOpen(false);
                      void triggerRun(analysis.id);
                    }}
                  >
                    {describeAnalysis(analysis)}
                  </button>,
                  // Resuming is an entry of this menu rather than a control of its own (#498).
                  // It belongs to one analysis -- the checkpoint is that run's state -- and only
                  // to one that asked to be resumable, so a sheet that declares no
                  // `checkpoint_every` sees nothing new. The host finds the checkpoint and
                  // refuses with a sentence when there is none, which is why this offers the
                  // continuation without checking for a file the webview cannot see.
                  ...(canResume(analysis)
                    ? [
                        <button
                          key={`${analysis.id}:resume`}
                          type="button"
                          role="menuitem"
                          className="gs-toolbar__overflow-item"
                          // The title is what a screen reader announces -- it replaces the text
                          // as the accessible name -- so it names the analysis. Read in the
                          // accessibility tree of a real browser, where the first draft
                          // announced a sentence with no id in it.
                          title={`Continue ${analysis.id} from the checkpoint its last run left, up to its current end time`}
                          onClick={() => {
                            setOpen(false);
                            void triggerRun(analysis.id, { resume: true });
                          }}
                        >
                          {`${analysis.id} — resume from checkpoint`}
                        </button>,
                      ]
                    : []),
                ])
              )}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

export default RunAnalysisMenu;
