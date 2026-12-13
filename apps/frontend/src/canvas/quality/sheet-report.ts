/**
 * The metrics of a `.gsim_sch` document as the editor draws it (#536).
 *
 * The document is opened the way the editor opens it -- `loadDocument`, which re-routes every
 * wire that is not pinned -- so the numbers are about the drawing a person sees, not about
 * the waypoints written in the file. Blocks are resolved against the committed engine
 * catalogue, as the editor does before the engine has answered.
 */
import { deserialize } from "../../file/deserializer";
import engineCatalog from "../../library/engine-catalog.json";
import type { BlockMetadata } from "../../model/types";
import { useGraphStore, useLibraryStore } from "../../store";
import { deriveDisplayLabels } from "../derive-flow-state";
import { type LabelCrossing, labelCrossings } from "../label-placement";
import { type MetadataFor, type SheetMetrics, sheetMetrics } from "./sheet-metrics";

/** #151: the labels a wire or symbol covers, with the names the canvas shows. */
export function labelCrossingsOf(
  model: Parameters<typeof labelCrossings>[0],
  metadataFor: MetadataFor,
): LabelCrossing[] {
  return labelCrossings(model, metadataFor, deriveDisplayLabels(model.blocks));
}

const catalog: Record<string, BlockMetadata> = Object.fromEntries(
  (engineCatalog as unknown as { metadata: BlockMetadata }[]).map((entry) => [
    entry.metadata.name,
    entry.metadata,
  ]),
);

/** Open the document text as the editor does and measure what it draws. */
export function measureSheetText(text: string): SheetMetrics {
  useLibraryStore.setState({ catalog } as never);
  useGraphStore.getState().loadDocument(deserialize(text));
  const model = useGraphStore.getState().document.model;
  return sheetMetrics(model, (block) => catalog[block.type] ?? null, { labels: labelCrossingsOf });
}
