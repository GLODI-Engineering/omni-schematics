import { useMemo } from "react";
import { resolveBlockMetadata } from "../canvas/subckt-metadata";
import { blockDomainOf } from "../library/block-domain";
import { supportsBlock } from "../library/simulator-compat";
import type { Block, BlockMetadata, ParamValue } from "../model/types";
import { useResolvedParams } from "../params/readout";
import { useGraphStore, useLibraryStore, useUiStore } from "../store";
import { BusInspector, isBusBlockType } from "./BusInspector";
import { RatingsSection } from "./RatingsSection";
import { commitParam as commitParams, renderParamEditor } from "./param-editors";
import { visibleParams } from "./param-visibility";
import { ratingsSpecFor } from "./ratings";
import { idForVariant, renameBlockId } from "./variant-id";

interface Props {
  blockId: string;
  onClose: () => void;
}

type FamilyKey = "resistor" | "capacitor" | "inductor" | "voltage-source" | "current-source";

function familyKey(type: string): FamilyKey | null {
  if (
    type.startsWith("source.voltage.") ||
    type.startsWith("physical_electrical.source.voltage_")
  ) {
    return "voltage-source";
  }
  if (
    type.startsWith("source.current.") ||
    type.startsWith("physical_electrical.source.current_")
  ) {
    return "current-source";
  }
  if (type.startsWith("passive.resistor.") || type === "physical_electrical.passive.resistor") {
    return "resistor";
  }
  if (type.startsWith("passive.capacitor.") || type === "physical_electrical.passive.capacitor") {
    return "capacitor";
  }
  if (type.startsWith("passive.inductor.") || type === "physical_electrical.passive.inductor") {
    return "inductor";
  }
  return null;
}

function inferParadigm(type: string): Block["paradigm"] {
  if (type.startsWith("signal-flow.")) return "signal-flow";
  if (type.startsWith("physical-")) return "physical-network";
  if (type.startsWith("converter.")) return "converter";
  if (type.startsWith("hierarchy.")) return "hierarchy";
  if (type.startsWith("routing.")) return "routing";
  if (type.startsWith("annotation.")) return "annotation";
  return "signal-flow";
}

function defaultParams(metadata: BlockMetadata): Record<string, ParamValue> {
  return Object.fromEntries(
    metadata.params.map((param) => [
      param.name,
      structuredClone((param.default ?? "") as ParamValue),
    ]),
  );
}

export function ComponentParamsPanel({ blockId, onClose }: Props) {
  const hierarchyPath = useUiStore((state) => state.hierarchyPath);
  const document = useGraphStore((state) => state.document);
  const activeModel = useMemo(() => {
    let model = document.model;
    for (const step of hierarchyPath) {
      const block = model.blocks.find((candidate) => candidate.id === step);
      if (!block?.subsystem) {
        break;
      }
      model = block.subsystem;
    }
    return model;
  }, [document.model, hierarchyPath]);
  const block = activeModel.blocks.find((b) => b.id === blockId);
  const catalog = useLibraryStore((state) => state.catalog);
  const metadata = block
    ? (resolveBlockMetadata(block, catalog, activeModel.subckt_defs) ?? undefined)
    : undefined;

  const activeSimulator = useLibraryStore((state) => state.activeSimulator);
  const modelParams = useGraphStore((state) => state.document.model.params);
  const resolvedParams = useResolvedParams(modelParams);

  const unsupported = block ? !supportsBlock(activeSimulator, block.type) : false;

  const variantFamily = block ? familyKey(block.type) : null;
  const variants = useMemo(() => {
    if (!variantFamily) {
      return [] as BlockMetadata[];
    }
    const byName = new Map<string, BlockMetadata>();
    for (const entry of Object.values(catalog)) {
      if (familyKey(entry.name) === variantFamily && !byName.has(entry.name)) {
        byName.set(entry.name, entry);
      }
    }
    return [...byName.values()].sort((a, b) => a.label.localeCompare(b.label));
  }, [catalog, variantFamily]);

  if (!block || !metadata) {
    return null;
  }

  const commitParam = (name: string, value: ParamValue) => commitParams([blockId], name, value);

  const commitVariant = (nextType: string) => {
    if (nextType === block.type) {
      return;
    }
    const nextMeta = catalog[nextType];
    if (!nextMeta) {
      return;
    }
    const graph = useGraphStore.getState();
    // #487: named after its new type, with the sheet's wires and probes following the rename.
    const nextId = idForVariant(
      blockId,
      block.type,
      nextMeta.name,
      new Set(activeModel.blocks.map((candidate) => candidate.id)),
    );
    graph.transact("set variant", () => {
      graph.mutateModelAtPath(hierarchyPath, (model) => {
        model.blocks = model.blocks.map((candidate) => {
          if (candidate.id !== blockId) {
            return candidate;
          }
          const defaults = defaultParams(nextMeta);
          const mergedParams: Record<string, ParamValue> = { ...defaults };
          for (const key of Object.keys(defaults)) {
            if (key in candidate.params) {
              mergedParams[key] = candidate.params[key] as ParamValue;
            }
          }
          return {
            ...candidate,
            type: nextMeta.name,
            paradigm: inferParadigm(nextMeta.name),
            domain: blockDomainOf(nextMeta),
            params: mergedParams,
          };
        });
        renameBlockId(model, blockId, nextId);
      });
    });
    if (nextId !== blockId) {
      const ui = useUiStore.getState();
      ui.setSelection([...ui.selection].map((id) => (id === blockId ? nextId : id)));
      ui.openParamPanel(nextId);
    }
  };

  const ratingsSpec = ratingsSpecFor(block.type);

  return (
    <div className="params-modal-backdrop" onMouseDown={onClose} aria-label="Component parameters">
      <div
        className="params-modal"
        onMouseDown={(event) => event.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={`Component parameters: ${metadata.label}`}
        data-testid="component-params-modal"
      >
        <header className="params-modal__header">
          <div>
            <strong>{metadata.label}</strong>
            <span className="params-modal__id">{block.id}</span>
          </div>
          <button
            type="button"
            className="params-modal__close"
            onClick={onClose}
            aria-label="Close component parameters"
          >
            ✕
          </button>
        </header>

        <div className="params-modal__body">
          {/* Variant selector for collapsed families (R/L/C and sources) */}
          {variants.length > 1 ? (
            <section className="params-modal__section">
              <label className="params-modal__row params-modal__row--level">
                <span className="params-modal__row-label">Variant</span>
                <select
                  className="params-modal__input"
                  value={block.type}
                  onChange={(event) => commitVariant(event.currentTarget.value)}
                >
                  {variants.map((variant) => (
                    <option key={variant.name} value={variant.name}>
                      {variant.label} ({variant.name})
                    </option>
                  ))}
                </select>
              </label>
            </section>
          ) : null}

          {/* What this simulator will and will not honour. Said plainly,
              because the alternative is a panel that quietly offers less
              than it did yesterday with no reason given. */}
          {unsupported ? (
            <p className="params-modal__contract params-modal__contract--error" role="alert">
              This component is not supported by the active simulator. It can be placed and saved,
              but a run will not compile it.
            </p>
          ) : null}

          {/* A bus block's parameters name a bus type declared once per document and its
              members, so they are picked from `model.bus_types`, not typed (#367). */}
          {isBusBlockType(block.type) ? (
            <section className="params-modal__section">
              <h3 className="params-modal__group-label">Bus</h3>
              <BusInspector
                block={block}
                busTypes={document.model.bus_types ?? []}
                onChange={commitParam}
              />
            </section>
          ) : metadata.params.length > 0 ? (
            /* The same editor per parameter type as the Property Inspector (#486): a list
               edits as a list, a choice as a dropdown limited to its `choices`, a number
               through the engine's number grammar. Hidden parameters stay hidden here too. */
            <section className="params-modal__section">
              <h3 className="params-modal__group-label">Instance parameters</h3>
              <div className="params-modal__grid">
                {visibleParams(metadata, block.params).map((param) => (
                  <div
                    key={param.name}
                    className="params-modal__row params-modal__row--editor"
                    title={param.description ?? undefined}
                  >
                    {renderParamEditor(
                      [blockId],
                      metadata,
                      param.name,
                      block.params[param.name],
                      resolvedParams,
                    )}
                    {param.description ? (
                      <span className="params-modal__row-desc">{param.description}</span>
                    ) : null}
                  </div>
                ))}
              </div>
            </section>
          ) : null}

          {/* Datasheet limits (#93), offered only when the engine's manifest says this type
              takes ratings. Written to the block's `ratings`, never to its parameters. */}
          {ratingsSpec ? (
            <section className="params-modal__section">
              <h3 className="params-modal__group-label">Ratings</h3>
              <RatingsSection
                blockId={blockId}
                ratings={block.ratings}
                spec={ratingsSpec}
                showLabel={false}
              />
            </section>
          ) : null}
        </div>

        <footer className="params-modal__footer">
          <button type="button" className="params-modal__done" onClick={onClose}>
            Done
          </button>
        </footer>
      </div>
    </div>
  );
}

export default ComponentParamsPanel;
