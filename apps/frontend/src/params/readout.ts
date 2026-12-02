/**
 * The resolved-value readout, served from the engine.
 *
 * This module replaced `param_expression.ts`, 295 lines of §5.2 — a lexer, a recursive-descent
 * parser and an evaluator — which was the only implementation of that grammar reachable from the
 * UI. Two implementations of one grammar is what #143 and #153 each cost a release to undo, and
 * the inspector showing a confident `14` beside a field that could not compile (#199) is what it
 * cost a user.
 *
 * ## Why it could not be deleted before gsim-core 0.13.0
 *
 * The engine has resolved §5.2 since 0.12.0 and reported the result in `blockParams`. That was
 * not enough, and `gsim-core#106` is the record of why: `blockParams` is a product of a
 * successful **whole-document** compile, while this readout answers while the user is typing on
 * a sheet that is usually half-drawn. One undrawn wire anywhere, or one bad parameter on an
 * unrelated block, and the compile throws and every readout on the panel blanks.
 *
 * 0.13.0 added `resolveParams`: a parameter table and some written values, resolved against each
 * other, with no document, no circuit, no ports and no analyses — nothing that can be
 * incomplete. That is the question this panel has, so this module is now a hundred lines of
 * plumbing rather than a grammar.
 *
 * ## Why it is a hook rather than a plain function
 *
 * `initEngine` is **lazy** on purpose: opening a sheet does not fetch a 1.9 MB WebAssembly
 * module the user may never invoke. React renders synchronously, so a component cannot await it
 * mid-render. The shape that fits is an external store — ask for the engine, render without a
 * readout if it is not there yet, and re-render once it is. In practice that is one frame on the
 * first inspector open and nothing afterwards, because the module is a process-wide singleton.
 *
 * A sheet whose instantiation *fails* therefore shows no resolved values. That is a real
 * regression against the hand-written evaluator, and it is survivable for one reason: a webview
 * that cannot instantiate the engine cannot compile or Run either, so the readout is not the
 * thing the user will notice first.
 *
 * ## The CSP has not changed
 *
 * `param_expression.ts` lexed and walked by hand because the webview's `script-src` has no
 * `'unsafe-eval'` and must not gain one (`apps/vscode-extension/src/webview-html.ts` explains at
 * length). The engine needs `'wasm-unsafe-eval'`, which permits WebAssembly compilation and
 * nothing else — no `new Function`, no `eval` — and it has been in the CSP since the engine
 * arrived. Deleting the hand-written parser removes a consumer of that rule, it does not relax
 * it.
 */

import { useSyncExternalStore } from "react";

import type { Engine } from "@gensim/gsim-wasm/compile";
import { resolveParams, resolvedNumbers } from "@gensim/gsim-wasm/compile";
import { engineIfLoaded, initEngine } from "../engine/engine";
import type { ParamEntry } from "../model/types";

const listeners = new Set<() => void>();
let starting = false;

/** Start the one instantiation, and tell every mounted reader when it lands. */
function start(): void {
  if (starting || engineIfLoaded() !== null) return;
  starting = true;
  try {
    kick();
  } catch {
    // `initEngine` throwing synchronously (rather than rejecting) is not a state this panel can
    // do anything about, and letting it escape `subscribe` would take the whole inspector down
    // with it. No readout is the honest consequence.
    starting = false;
  }
}

function kick(): void {
  initEngine().then(
    () => {
      for (const notify of listeners) notify();
    },
    () => {
      // A failed instantiation is not retried on a timer -- it fails for a reason that a
      // re-fetch will not change (a blocked asset, a webview without WebAssembly). The next
      // component to mount tries again, which is the only moment anything could have changed.
      starting = false;
    },
  );
}

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  start();
  return () => {
    listeners.delete(onChange);
  };
}

/**
 * The engine, once it is in the page; `null` until then. Starts it on first use.
 *
 * `engineIfLoaded` is the snapshot rather than a copy of it kept here, so that
 * `resetEngineForTests` cannot leave this module believing in an engine that is gone.
 */
export function useParamEngine(): Engine | null {
  return useSyncExternalStore(subscribe, engineIfLoaded, engineIfLoaded);
}

/** For tests: forget that the engine was ever started. Pairs with `resetEngineForTests`. */
export function resetReadoutForTests(): void {
  starting = false;
  listeners.clear();
}

/**
 * The sheet's parameter table, resolved: `name → number`.
 *
 * Only the entries that resolved to a real number are present. A declaration that is a matrix,
 * or one that does not resolve, is absent rather than null — every caller is showing numbers
 * beside fields, and `undefined` is what they already treat as "nothing to show".
 *
 * `{}` when the engine is not in the page yet.
 */
export function resolveSheetParams(
  engine: Engine | null,
  params: ParamEntry[],
): Record<string, number> {
  if (engine === null) return {};
  return resolvedNumbers(resolveParams(engine, params, {}).params);
}

/**
 * The declarations the engine refuses: `name → the engine's own sentence`.
 *
 * The sibling of `resolveSheetParams`, over the same single `resolveParams` call's worth of
 * work. That function keeps only the entries that became numbers and drops everything else, so
 * the refusal for a declaration that cannot resolve was computed on every render and thrown
 * away — which is why a sheet opened with a broken parameter showed an empty space where every
 * other row showed its value, and said nothing until Run refused the whole sheet (#338).
 *
 * Absent rather than null for a declaration that resolved, so a caller can ask
 * `refusals[name]` and get "nothing to say" without a second check.
 *
 * `{}` when the engine is not in the page yet, like its sibling. A refusal that cannot be
 * computed yet is not a refusal; the row simply has nothing to show until the module lands.
 */
export function sheetParamRefusals(
  engine: Engine | null,
  params: ParamEntry[],
): Record<string, string> {
  if (engine === null) return {};
  const out: Record<string, string> = {};
  for (const [name, entry] of Object.entries(resolveParams(engine, params, {}).params)) {
    if (entry.refused) out[name] = entry.refused;
  }
  return out;
}

/** `resolveSheetParams` for the three panels that show a resolved table beside their fields. */
export function useResolvedParams(params: ParamEntry[]): Record<string, number> {
  return resolveSheetParams(useParamEngine(), params);
}

/**
 * What one written value resolves to, or `null` when there is no number to show.
 *
 * `null` covers everything the readout greys out, and the cases are no longer this module's
 * opinion: the engine reports a half-typed `{3 +` as carried-through-as-written, `ts=variable`
 * the same way, and `{obj.attr}` as refused. All three are "nothing to show" here, and a caller
 * that needs to tell them apart should read `resolveParams` directly.
 *
 * `table` is a resolved table — the one `useResolvedParams` returns — passed back in as
 * declarations. A number declares itself, so the engine resolves them trivially and the only
 * work is the value under test.
 */
export function resolveWrittenValue(
  engine: Engine | null,
  written: string | number,
  table: Record<string, number>,
): number | null {
  if (engine === null) return null;
  const declarations = Object.entries(table).map(([name, value]) => ({ name, value }));
  const entry = resolveParams(engine, declarations, { value: written }).values.value;
  const resolved = entry?.resolved;
  return typeof resolved === "number" && Number.isFinite(resolved) ? resolved : null;
}
