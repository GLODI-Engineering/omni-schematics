import { deriveDisplayLabels } from "../canvas/derive-flow-state";
/**
 * What each signal of a run is shown as (#531, #532).
 *
 * The engine names a signal after the netlist: `V(n_cout_p)` for a node nobody named, `I(l1)`
 * for a branch current, after the block's id. Neither is on the drawing. The list, the legend
 * and the result document show instead the drawing's own words, the same ones the sheet's net
 * names use (`canvas/edges/net-display.ts`):
 *
 * - a node the user named is its name, which is already the engine's: `V(Vout)`;
 * - a node nobody named is the part and pin it is on: `V(C1.p)`;
 * - a branch current or power is the part's designator: `I(L1)`, `P(R1)`;
 * - anything else (a signal block's output, a measurement) keeps the engine's name.
 *
 * Keyed by the engine name in lower case, as the netlist compares names. Only top-level parts:
 * a node inside a subsystem reaches the netlist under a prefixed name, and its part is not on
 * the sheet the user is looking at.
 */
import { nodeDisplayName } from "../canvas/edges/net-display";
import type { Model } from "../model/types";
import type { RunProvenance } from "../shell/run-host";

export function signalLabelsFor(
  model: Pick<Model, "blocks" | "wires">,
  provenance: RunProvenance | null | undefined,
): Record<string, string> {
  const labels: Record<string, string> = {};
  if (!provenance) return labels;
  const designators = deriveDisplayLabels(model.blocks);
  const named = new Set(
    model.wires.map((wire) => wire.net?.toLowerCase()).filter((net): net is string => !!net),
  );

  for (const entry of provenance.nets ?? []) {
    if (!entry || typeof entry.net !== "string" || entry.net === "0") continue;
    if (named.has(entry.net.toLowerCase())) continue;
    const pins = (entry.ports ?? [])
      .filter((port) => port?.blocks?.length === 1 && typeof port.port === "string")
      .map((port) => ({ block: port.blocks[0] as string, port: port.port as string }));
    const name = nodeDisplayName(pins, model.blocks, designators);
    if (name) labels[`v(${entry.net.toLowerCase()})`] = `V(${name})`;
  }

  // A block that compiles to several elements (a gate drive's source and its sense) would give
  // them one label, so its elements keep the engine's names, which at least tell them apart.
  // A signal output is not counted: it is labelled by its pin below, so a current sensor's 0 V
  // source is still its only element and its current is `I(Am1)`.
  const elementsOf = new Map<string, number>();
  for (const entry of provenance.elements ?? []) {
    if (entry?.blocks?.length === 1 && entry.role !== "output") {
      const block = entry.blocks[0] as string;
      elementsOf.set(block, (elementsOf.get(block) ?? 0) + 1);
    }
  }
  for (const entry of provenance.elements ?? []) {
    if (!entry || typeof entry.element !== "string" || entry.blocks?.length !== 1) continue;
    // A designated part's signal output (a sensor's `i` or `v`) is the part and pin, as a node is:
    // `Am1.i`. The engine names it after the block's id, which for a placed part is a UUID (#593).
    if (entry.role === "output" && typeof entry.port === "string") {
      const designator = designators.get(entry.blocks[0] as string);
      if (designator) labels[entry.element.toLowerCase()] = `${designator}.${entry.port}`;
      continue;
    }
    if ((elementsOf.get(entry.blocks[0] as string) ?? 0) > 1) continue;
    const designator = designators.get(entry.blocks[0] as string);
    if (!designator) continue;
    const element = entry.element.toLowerCase();
    labels[`i(${element})`] = `I(${designator})`;
    labels[`p(${element})`] = `P(${designator})`;
  }
  return labels;
}

/**
 * The signals a run holds only because a drawn part compiles to several cards (#595): a voltage
 * sensor's two node reads (`vm_p`, `vm_n`), a signal-controlled source's converter (`vs_u`). The
 * compile marks each such card `role: "part"`; its column has the card's own name. The part's
 * meaningful output (`Vm1.v`) is a separate `output` card and stays listed. Keyed in lower case.
 */
export function internalSignalsOf(provenance: RunProvenance | null | undefined): Set<string> {
  const internal = new Set<string>();
  for (const entry of provenance?.elements ?? []) {
    if (entry?.role === "part" && typeof entry.element === "string") {
      internal.add(entry.element.toLowerCase());
    }
  }
  return internal;
}

/** The label for one engine name, or the name itself. */
export function labelOf(
  labels: Readonly<Record<string, string>> | undefined,
  name: string,
): string {
  return labels?.[name.toLowerCase()] ?? name;
}
