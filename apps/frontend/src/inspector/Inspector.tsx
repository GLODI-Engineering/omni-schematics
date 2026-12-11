import { resolveBlockMetadata } from "../canvas/subckt-metadata";
import { listTiers } from "../library/catalog-core";
import { canSwap } from "../library/fidelity-swap";
import type { BlockMetadata, ParamValue } from "../model/types";
import { scriptedSourceFor } from "../netlist/code-source";
import { useResolvedParams } from "../params/readout";
import { useGraphStore, useLibraryStore, useToastStore, useUiStore } from "../store";
import { resolveModelAtPath } from "../store/model";
import { BusInspector, isBusBlockType } from "./BusInspector";
import { CodeBlockSource } from "./CodeBlockSource";
import { FidelitySwap } from "./FidelitySwap";
import { ParamExpressionInput } from "./ParamExpressionInput";
import { SourcePorts } from "./SourcePorts";
import { Dropdown } from "./editors/Dropdown";
import { ListInput } from "./editors/ListInput";
import { MatrixInput } from "./editors/MatrixInput";
import { StringInput } from "./editors/StringInput";
import { VectorInput } from "./editors/VectorInput";
import { isParamVisible, visibleParams } from "./param-visibility";

function commitParam(blockIds: string[], key: string, value: ParamValue) {
  const graph = useGraphStore.getState();
  graph.transact(`set ${key}`, () => {
    for (const blockId of blockIds) {
      graph.setParam(blockId, key, value);
    }
  });
}

function renderEditor(
  blockIds: string[],
  metadata: BlockMetadata,
  name: string,
  value: ParamValue | undefined,
  resolvedParams: Record<string, number>,
) {
  const param = metadata.params.find((entry) => entry.name === name);
  if (!param) {
    return null;
  }

  /**
   * Keyed by the selected block, not only by the parameter name.
   *
   * Without the block in the key, React reuses one editor instance as the
   * selection moves from block to block — same component type, same position
   * in the tree — so its draft state straddles two different blocks. Select
   * A, edit, select B, and B's field opens holding A's text; whatever is
   * committed next writes that text to B.
   *
   * This is not hypothetical. Four identical `den = 1, 0` writes across four
   * transfer functions left one of them at the default `1/(s+1)`, which is a
   * low-pass rather than an integrator — the loop silently stops being the
   * system that was drawn. Remounting per block gives each one a draft that
   * starts from its own value.
   */
  const key = `${blockIds.join(",")}:${param.name}`;

  switch (param.type) {
    case "number":
    case "integer": {
      const exprValue =
        typeof value === "number" || typeof value === "string"
          ? (value as string | number)
          : undefined;
      return (
        <div key={key} className="inspector-field" data-param-name={param.name}>
          <span>{param.label}</span>
          <ParamExpressionInput
            value={exprValue}
            params={resolvedParams}
            // What the block gets when it sets nothing (#291). For a composite's promoted
            // parameter this is the inner device's own value, which `promotedParams` already
            // put in `default` — and which was invisible until now, so a user had to open the
            // composite to read it.
            {...(exprValue === undefined &&
            (typeof param.default === "number" || typeof param.default === "string")
              ? { inherited: param.default }
              : {})}
            onChange={(next) => {
              const committed: ParamValue =
                typeof next === "number" && param.type === "integer" ? Math.round(next) : next;
              commitParam(blockIds, param.name, committed);
            }}
          />
        </div>
      );
    }
    case "list":
      return (
        <div key={key} data-param-name={param.name}>
          <ListInput
            label={param.label}
            value={
              Array.isArray(value)
                ? (value as string[])
                : typeof value === "string"
                  ? value
                      .split(",")
                      .map((part) => part.trim())
                      .filter(Boolean)
                  : undefined
            }
            onCommit={(next) => commitParam(blockIds, param.name, next)}
          />
        </div>
      );
    case "matrix":
      return (
        <div key={key} data-param-name={param.name}>
          <MatrixInput
            label={param.label}
            value={Array.isArray(value) ? (value as number[][]) : undefined}
            onCommit={(next) => commitParam(blockIds, param.name, next)}
          />
        </div>
      );
    case "vector":
      return (
        <div key={key} data-param-name={param.name}>
          <VectorInput
            label={param.label}
            value={Array.isArray(value) ? (value as number[]) : undefined}
            onCommit={(next) => commitParam(blockIds, param.name, next)}
          />
        </div>
      );
    case "enum":
      return (
        <div key={key} data-param-name={param.name}>
          <Dropdown
            label={param.label}
            value={typeof value === "string" ? value : undefined}
            choices={param.choices ?? []}
            onCommit={(next) => commitParam(blockIds, param.name, next)}
          />
        </div>
      );
    case "bool":
      return (
        <div key={key} data-param-name={param.name}>
          <Dropdown
            label={param.label}
            value={typeof value === "boolean" ? String(value) : undefined}
            choices={["true", "false"]}
            onCommit={(next) => commitParam(blockIds, param.name, next === "true")}
          />
        </div>
      );
    default:
      return (
        <div key={key} data-param-name={param.name}>
          <StringInput
            label={param.label}
            value={typeof value === "string" ? value : undefined}
            onCommit={(next) => commitParam(blockIds, param.name, next)}
          />
        </div>
      );
  }
}

export function Inspector() {
  const selection = useUiStore((state) => [...state.selection]);
  // The blocks the user is **looking at**, not the root sheet's.
  //
  // This read the root sheet's blocks, so selecting anything inside a subsystem body or a
  // composite showed "No block selected" -- the panel was empty for every block in every
  // hierarchy, including the devices inside the composite this editor now opens (#275).
  // `setParam` already wrote to the active model; only the read was addressing the wrong one.
  const hierarchyPath = useUiStore((state) => state.hierarchyPath);
  const rootModel = useGraphStore((state) => state.document.model);
  const blocks = resolveModelAtPath(rootModel, hierarchyPath)?.blocks ?? rootModel.blocks;
  const grid = useGraphStore((state) => state.document.model.grid);
  const modelParams = useGraphStore((state) => state.document.model.params);
  const catalog = useLibraryStore((state) => state.catalog);
  const subcktDefs = useGraphStore((state) => state.document.model.subckt_defs);
  const busTypes = useGraphStore((state) => state.document.model.bus_types);

  const resolvedParams = useResolvedParams(modelParams);
  const selectedBlocks = blocks.filter((block) => selection.includes(block.id));

  if (selectedBlocks.length === 0) {
    return (
      <section className="inspector-panel">
        <header className="inspector-panel__header">Property Inspector</header>
        <div className="inspector-panel__empty">
          <p>No block selected.</p>
          <p>Grid spacing: {grid}</p>
        </div>
      </section>
    );
  }

  if (selectedBlocks.length > 1) {
    const [firstBlock] = selectedBlocks;
    if (!firstBlock) {
      return null;
    }

    const sharedNames = selectedBlocks
      .map((block) => new Set(Object.keys(block.params)))
      .reduce<string[]>((shared, current, index) => {
        const keys = [...current];
        if (index === 0) {
          return keys;
        }
        return shared.filter((key) => current.has(key));
      }, []);

    const firstMetadata = resolveBlockMetadata(firstBlock, catalog, subcktDefs);
    const blockIds = selectedBlocks.map((candidate) => candidate.id);

    return (
      <section className="inspector-panel">
        <header className="inspector-panel__header">{selectedBlocks.length} blocks selected</header>
        <div className="inspector-panel__body">
          {sharedNames.length === 0 || !firstMetadata ? <p>No shared editable params.</p> : null}
          {firstMetadata
            ? sharedNames
                // Shown only when it is shown for every selected block: an edit applied to all of
                // them must not write a field one of them does not offer.
                .filter((name) => {
                  const param = firstMetadata.params.find((entry) => entry.name === name);
                  return (
                    !param ||
                    selectedBlocks.every((selected) =>
                      isParamVisible(param, firstMetadata.params, selected.params),
                    )
                  );
                })
                .map((name) =>
                  renderEditor(
                    blockIds,
                    firstMetadata,
                    name,
                    firstBlock.params[name],
                    resolvedParams,
                  ),
                )
            : null}
        </div>
      </section>
    );
  }

  const block = selectedBlocks[0];
  if (!block) {
    return null;
  }
  const metadata = resolveBlockMetadata(block, catalog, subcktDefs);
  const tiers = listTiers(block.type);
  const pushToast = useToastStore.getState().pushToast;

  return (
    <section className="inspector-panel">
      <header className="inspector-panel__header">
        <strong>{metadata?.label ?? block.type}</strong>
        <span>{block.id}</span>
      </header>
      <div className="inspector-panel__body">
        <FidelitySwap
          blockId={block.id}
          currentFidelity={block.fidelity}
          tiers={tiers}
          onSwap={(newFidelity) => {
            if (newFidelity === block.fidelity) {
              return;
            }
            const graph = useGraphStore.getState();
            const preflight = canSwap(block.id, newFidelity, graph.document.model);
            if (!preflight.ok) {
              if (preflight.reason === "port-shape-mismatch") {
                const port = preflight.port ?? "<unknown>";
                if (preflight.wasKind && preflight.wouldKind) {
                  pushToast(
                    `Cannot swap: port ${port} kind mismatch (was ${preflight.wasKind}, would be ${preflight.wouldKind})`,
                  );
                } else {
                  pushToast(`Cannot swap: port ${port} kind mismatch`);
                }
              }
              return;
            }

            graph.transact("swap fidelity", () => {
              const result = graph.swapFidelity(block.id, newFidelity);
              if (result.ok) {
                for (const wireId of result.removedWires) {
                  pushToast(`Removed wire ${wireId} (port no longer present)`);
                }
              }
            });
          }}
        />

        {/* A bus block's parameters name a declared bus type and its members, so they are
            picked from `model.bus_types` rather than typed (#367). */}
        {isBusBlockType(block.type) ? (
          <BusInspector
            block={block}
            busTypes={busTypes ?? []}
            onChange={(param, value) => commitParam([block.id], param, value)}
          />
        ) : metadata ? (
          visibleParams(metadata, block.params).map((param) =>
            renderEditor(
              [block.id],
              metadata,
              param.name,
              block.params[param.name],
              resolvedParams,
            ),
          )
        ) : (
          <p>Metadata unavailable for this block.</p>
        )}

        {/* For a scripted block, what its source looks like it expects.
            Its ports live here and are handed to the code, so the two can
            disagree with nothing noticing. */}
        {(() => {
          // `scriptedSourceFor` is the one place that knows a `cscript` block
          // names a compiled library rather than a source file — which is why
          // this section never appeared for one before #212: it required a
          // `path` parameter that type does not have.
          const source = scriptedSourceFor(block);
          if (!source) return null;
          const asList = (value: unknown): string[] =>
            Array.isArray(value)
              ? (value as string[])
              : typeof value === "string"
                ? value
                    .split(",")
                    .map((part) => part.trim())
                    .filter(Boolean)
                : [];
          const fn = block.params.function;
          const plan = useGraphStore.getState().document.model.code_build;
          const steps = (plan?.steps ?? []).map((step) => ({
            id: step.id,
            summary: (step.sources ?? []).join(", "),
          }));
          return (
            <>
              {/* Where the source is, and which step builds the library (#222). Above the port
                  reading, because the file is what that reading reads. */}
              <CodeBlockSource
                blockId={block.id}
                blockType={block.type}
                {...(typeof block.params.lib === "string" ? { lib: block.params.lib } : {})}
                source={block.source}
                build={block.build}
                conventionCandidates={source.candidates}
                inferred={source.inferred}
                steps={steps}
                onCommit={(field, value) => {
                  const graph = useGraphStore.getState();
                  graph.transact(`set ${field}`, () => {
                    graph.setBlockField(block.id, field, value);
                  });
                }}
              />
              <SourcePorts
                blockType={block.type}
                block={block}
                source={source}
                {...(typeof fn === "string" && fn !== "" ? { functionName: fn } : {})}
                currentInputs={asList(block.params.input_names)}
                currentOutputs={asList(block.params.output_names)}
                onAdopt={(ports) => {
                  if (ports.inputs) commitParam([block.id], "input_names", ports.inputs);
                  if (ports.outputs) commitParam([block.id], "output_names", ports.outputs);
                }}
              />
            </>
          );
        })()}
      </div>
    </section>
  );
}

export default Inspector;
