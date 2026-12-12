/**
 * The exact answer for a stale measured signal, put first in the record (#539).
 *
 * The engine's `closest` for `unknown-measured-signal` is by spelling, so for a node renamed from
 * its generated name it may rank another node first: `V(n_cout_p)` is nearer to `V(n_dfw_k)`
 * than to `V(vout)`. A generated name says which pin it came from, and the compile's net map
 * says what that pin's node is called now (`staleReferenceFix`, #538), so that answer leads the
 * list everything renders from: the toast, the Problems entry, the notification and its button.
 */
import type { Diagnostic } from "@gensim/webview-protocol";
import { type NetOfPorts, staleReferenceFix } from "../canvas/edges/rename-references";
import { compileSchematic, type initEngine } from "../engine/engine";
import type { Model } from "../model/types";
import { producedSignalsOf } from "../simulation/measurements-text";

type Engine = Awaited<ReturnType<typeof initEngine>>;

export function preferExactFix(
  diagnostic: Diagnostic | null,
  engine: Engine,
  model: Model,
): Diagnostic | null {
  if (diagnostic?.code !== "unknown-measured-signal") return diagnostic;
  const signal = diagnostic.fields?.signal;
  if (typeof signal !== "string") return diagnostic;
  const bare = { ...model, simulation: { ...model.simulation, measurements: [], rules: [] } };
  let nets: NetOfPorts[] | undefined;
  try {
    nets = (compileSchematic(engine, bare).provenance as { nets?: NetOfPorts[] } | null)?.nets;
  } catch {
    return diagnostic;
  }
  const produced = producedSignalsOf(engine, bare) ?? [];
  const exact = staleReferenceFix(signal, produced, nets);
  if (!exact || !/^V\(n_.+_[^_]+\)$/i.test(signal)) return diagnostic;
  const closest = Array.isArray(diagnostic.fields?.closest) ? diagnostic.fields.closest : [];
  return {
    ...diagnostic,
    fields: {
      ...diagnostic.fields,
      closest: [exact, ...closest.filter((name) => name !== exact)],
    },
  };
}
