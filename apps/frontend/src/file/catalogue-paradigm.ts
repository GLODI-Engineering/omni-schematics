import { catalogParadigmOf } from "../library/engine-types";
import type { Block, Model, ModelDocument } from "../model/types";

/**
 * Give every block the paradigm its catalogue entry states (#586).
 *
 * Until #584, placement and the variant change guessed a block's paradigm from its type name,
 * and stored `signal-flow` on every resistor, inductor, source, switch and diode placed or
 * switched in the editor. Two readers trust the stored field: `deriveDisplayLabels`, which
 * designates only `physical-network` blocks, and dimension propagation, which treats anything
 * else as a signal block. A sheet saved in that window would keep the wrong value, and those
 * wrong answers, until each part was placed again.
 *
 * Repaired here, at `deserialize`, the door every document comes through, as `canonical-types`
 * repairs a type's spelling. The file is not touched: in VS Code the text the host sent stays
 * the last synced text, so the sheet is not marked modified until the user edits it, and that
 * edit's save writes the corrected value with it. A type the catalogue does not list, such as a
 * `.SUBCKT` instance, keeps what it has.
 */
function repairBlock(block: Block): Block {
  const paradigm = catalogParadigmOf(block.type) as Block["paradigm"] | undefined;
  const body = block.subsystem ? repairModel(block.subsystem) : undefined;
  const wrong = paradigm !== undefined && paradigm !== block.paradigm;
  if (!wrong && body === block.subsystem) return block;
  const next: Block = wrong ? { ...block, paradigm: paradigm as Block["paradigm"] } : { ...block };
  if (body) next.subsystem = body;
  return next;
}

function repairModel(model: Model): Model {
  let changed = false;
  const blocks = model.blocks.map((block) => {
    const next = repairBlock(block);
    if (next !== block) changed = true;
    return next;
  });
  return changed ? { ...model, blocks } : model;
}

/** The document with every block's paradigm as the catalogue states it, at every depth. */
export function repairParadigms(document: ModelDocument): ModelDocument {
  const model = repairModel(document.model);
  return model === document.model ? document : { ...document, model };
}
