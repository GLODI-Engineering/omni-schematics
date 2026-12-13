/**
 * What a probe click means in the run's own words (#502).
 *
 * The probe tools hand a wire or a part; the viewer needs a signal of the run, by the name the
 * run's signal list spells it. The compile's map (provenance) is the bridge: its `nets` say which
 * drawn pins each netlist node joins, its `elements` which card each drawn part became.
 *
 * Pure, and against one run: the map and signal list come from the same run, so a name found here
 * is a name that run has. Anything it cannot plot comes back as a sentence for the user, never as
 * a silent nothing.
 */
import type { RunProvenance } from "@gensim/webview-protocol";

import type { Model } from "../model/types";
import { deriveDisplayLabels } from "./derive-flow-state";
import { nodeDisplayName } from "./edges/net-display";
import { isNodeWire, wiresOfNode } from "./edges/net-name";

/** The run a probe resolves against: its id, its signal list and the map of its compile. */
export interface ProbeRun {
  simId: string;
  signals: readonly string[];
  provenance: RunProvenance | null;
}

/**
 * A signal to plot, or why not. A refusal still carries the display label when the click named
 * something drawn, so a probe placed before any run is captioned as it will be plotted.
 */
export type Resolved = { name: string; label: string } | { refusal: string; label?: string };

const GROUND_TYPES = new Set(["routing.ground"]);

/** The run's own spelling of `name`, matched without case as the netlist does, or null. */
function inRun(run: ProbeRun, name: string): string | null {
  const lower = name.toLowerCase();
  return run.signals.find((signal) => signal.toLowerCase() === lower) ?? null;
}

/** The voltage of the node `wireId` is on. */
export function voltageOf(model: Model, wireId: string, run: ProbeRun): Resolved {
  const wire = model.wires.find((candidate) => candidate.id === wireId);
  if (!wire) return { refusal: "That wire is no longer on the sheet." };
  if (!isNodeWire(wire)) {
    return {
      refusal:
        "That is a signal wire: it carries a value, not a node voltage. Plot the block's output from the Waveforms list.",
    };
  }
  const ids = new Set(wiresOfNode(model.wires, wireId));
  const node = model.wires.filter((candidate) => ids.has(candidate.id));
  const pins = node.flatMap((candidate) => [candidate.from, candidate.to]);
  const typeOf = new Map(model.blocks.map((block) => [block.id, block.type]));
  if (pins.some((pin) => GROUND_TYPES.has(typeOf.get(pin.block) ?? ""))) {
    return { refusal: "That is the ground node: its voltage is 0 V by definition." };
  }

  const named = node.find((candidate) => candidate.net)?.net ?? null;
  const designators = deriveDisplayLabels(model.blocks);
  const display = named ?? nodeDisplayName(pins, model.blocks, designators) ?? "this node";

  let net = named;
  if (net === null) {
    const onNode = new Set(pins.map((pin) => `${pin.block}\u0000${pin.port}`));
    const entry = (run.provenance?.nets ?? []).find((candidate) =>
      candidate.ports.some(
        (port) => port.blocks.length === 1 && onNode.has(`${port.blocks[0]}\u0000${port.port}`),
      ),
    );
    net = entry?.net ?? null;
  }
  const label = `V(${display})`;
  if (net === null) {
    return {
      refusal: `The last run did not have the node ${label}: the sheet has changed since. Run again, and the probe plots it.`,
      label,
    };
  }
  const name = inRun(run, `V(${net})`);
  if (!name) {
    return { refusal: `The last run did not record ${label}.`, label };
  }
  return { name, label };
}

/** The current through part `blockId`. */
export function currentOf(model: Model, blockId: string, run: ProbeRun): Resolved {
  const block = model.blocks.find((candidate) => candidate.id === blockId);
  if (!block) return { refusal: "That part is no longer on the sheet." };
  const designator = deriveDisplayLabels(model.blocks).get(blockId) ?? blockId;
  const elements = (run.provenance?.elements ?? []).filter(
    (entry) => entry.blocks.length === 1 && entry.blocks[0] === blockId,
  );
  const label = `I(${designator})`;
  if (elements.length === 0) {
    return {
      refusal: run.provenance
        ? `${designator} is not a circuit element in the last run, so it has no current to plot.`
        : `There is no run yet to take ${label} from.`,
      label,
    };
  }
  for (const entry of elements) {
    const name = inRun(run, `I(${entry.element})`);
    if (name) return { name, label };
  }
  return {
    refusal: `The last run did not record a current through ${designator}: the solver reports none for this kind of part.`,
    label,
  };
}
