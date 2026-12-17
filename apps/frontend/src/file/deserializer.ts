import { migrateLabelsToNets } from "../canvas/edges/net-name";
import type { Model, ModelDocument } from "../model/types";
import { canonicalizeBlockTypes } from "./canonical-types";
import { repairParadigms } from "./catalogue-paradigm";
import { validateModelDocument } from "./schema";

function decodeBytes(input: string | Uint8Array): string {
  return typeof input === "string" ? input : new TextDecoder().decode(input);
}

export function deserialize(input: string | Uint8Array): ModelDocument {
  let parsed: unknown;
  try {
    parsed = JSON.parse(decodeBytes(input));
  } catch (error) {
    const message = error instanceof Error ? error.message : "Invalid JSON";
    throw new Error(`/: ${message}`);
  }

  // Aliases resolve to canonical names here, once, at the only door every
  // document comes through. See `canonical-types.ts`. A stored paradigm the
  // catalogue disagrees with is repaired at the same door (#586).
  const document = repairParadigms(canonicalizeBlockTypes(validateModelDocument(parsed)));
  // #501: before the Label tool named the node, a wire's name lived only in `label`, which the
  // compiler never reads. Carried into `net` here, at the same single door.
  carryLabelsIntoNets(document.model);
  return document;
}

function carryLabelsIntoNets(model: Model): void {
  migrateLabelsToNets(model.wires);
  for (const block of model.blocks) {
    if (block.subsystem) carryLabelsIntoNets(block.subsystem);
  }
}

export const deserializeModel = deserialize;

export default deserialize;
