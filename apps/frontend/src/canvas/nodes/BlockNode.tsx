import { memo } from "react";
import { Handle, type NodeProps, Position } from "reactflow";

import { unknownTypeHint } from "../../engine/unknown-type-hint";
import { useParamEngine } from "../../params/readout";
import { showProblems } from "../../shell/show-problems";
import { useGraphStore, useUiStore } from "../../store";
import { faultsAtLevel, useFaultStore } from "../../store/faults";
import type { FlowBlockData } from "../derive-flow-state";
import { isSubcktInstance } from "../subckt-metadata";
import { BlockSymbol } from "./BlockSymbol";
import { SYMBOL_SCALE, getMetadataPortCenters } from "./port-hit-test";
import { resolveBlockBbox } from "./resolve-ports";

/**
 * A block whose type the library does not have (#126).
 *
 * It stays unsupported: no alias carries an old spelling forward (owner's
 * decision). The placeholder says what the engine suggests instead, which is
 * the engine's own `unknown-type` hint, not a table kept here.
 */
function UnknownBlock({
  type,
  blockId,
  selected,
}: {
  type: string;
  blockId: string;
  selected: boolean;
}) {
  // Re-render once the engine lands, so the hint appears without a reload.
  useParamEngine();
  const hint = unknownTypeHint(type);
  const message = `unknown block "${type}"`;
  return (
    <div
      className={
        selected ? "canvas-node canvas-node--broken is-selected" : "canvas-node canvas-node--broken"
      }
      data-block-type={type}
      data-block-id={blockId}
      title={hint ? `${message}. ${hint}` : message}
    >
      <span>{message}</span>
      {hint ? <span className="canvas-node__hint">{hint}</span> : null}
    </div>
  );
}

function BlockNodeImpl({ data, selected }: NodeProps<FlowBlockData>) {
  const metadata = data.metadata;
  // What the last run found fault with (#256), on the level the user has open (#401): the block
  // here that holds a fault, or is one. Each selector returns a primitive or a value that
  // changes only with a run or a navigation, so a run that marks one block of forty still
  // re-renders one node, and an edit re-renders none.
  const faultEntries = useFaultStore((state) => state.entries);
  const levelPath = useUiStore((state) => state.hierarchyPath);
  const fault = useGraphStore((state) =>
    faultEntries.length === 0
      ? undefined
      : faultsAtLevel(faultEntries, state.document.model, levelPath)[data.block.id],
  );
  if (data.block.type === "routing.junction") {
    return (
      <div className="canvas-node canvas-node--junction" data-block-id={data.block.id}>
        {/* Both handles sit on the junction point itself, and both are pinned to
            1x1 including `min*`.

            Without the `min*` pins ReactFlow's own `.react-flow__handle` CSS
            forces a 5px floor — the same floor the ported blocks below already
            compensate for — and on a node that is itself 1px the handle box
            overflows it by a couple of px in each direction. ReactFlow then
            reports a connection point that misses the junction on *both* axes,
            `isOrthogonalPolyline` fails its 6px tolerance, and `WireEdge` falls
            through to its auto-route (`wireRenderPoints`): an L invented from two drifted
            endpoints. That is the little staple standing above a node, and the
            step beside a pin — a detour around nothing, drawn because the two
            ends of a straight wire did not agree where they were.

            Left and Right rather than one handle because ReactFlow wants a
            distinct source and target; placing both at 50%/50% makes the side
            immaterial, which is right for a point that has no sides. */}
        {(
          [
            ["source", Position.Right],
            ["target", Position.Left],
          ] as const
        ).map(([type, position]) => (
          <Handle
            key={type}
            id="node"
            type={type}
            position={position}
            isConnectable={false}
            style={{
              left: "50%",
              top: "50%",
              width: 1,
              height: 1,
              minWidth: 1,
              minHeight: 1,
              border: 0,
              opacity: 0,
              pointerEvents: "none",
            }}
          />
        ))}
      </div>
    );
  }
  if (!metadata) {
    // Nothing renderable: an unknown catalog type, or a spice-subckt instance
    // with no `subckt_ref` at all. (A `subckt_ref` that names no def still
    // resolves — to a plain "subcircuit" box captioned with the raw ref.)
    // Explicit broken state rather than a silent bare box.
    if (!isSubcktInstance(data.block)) {
      return <UnknownBlock type={data.block.type} blockId={data.block.id} selected={selected} />;
    }
    const message = "subcircuit: missing subckt_ref";
    return (
      <div
        className={
          selected
            ? "canvas-node canvas-node--broken is-selected"
            : "canvas-node canvas-node--broken"
        }
        data-block-type={data.block.type}
        data-block-id={data.block.id}
        title={message}
      >
        {message}
      </div>
    );
  }

  const [symbolWidth, symbolHeight] = resolveBlockBbox(metadata, data.block.params);
  // Display width (after SYMBOL_SCALE); swaps for 90/270 rotation.
  const width =
    (data.block.rotation === 90 || data.block.rotation === 270 ? symbolHeight : symbolWidth) *
    SYMBOL_SCALE;

  // Port center is in model/flow coordinates. We use it directly as the CSS
  // offset from the node div origin (no padding bias).  The SVG inside BlockSymbol
  // now has padding=0 so the SVG origin == the block's model position, and the
  // handle's flow position equals the model port centre exactly.  This keeps
  // wire start/end aligned with routing waypoints (same coordinate system).
  const handles = getMetadataPortCenters(data.block, metadata).map((port) => {
    const relX = port.stubTip.x - data.block.position[0];
    const relY = port.stubTip.y - data.block.position[1];
    const side =
      Math.abs(relX) <= 1
        ? Position.Left
        : Math.abs(relX - width) <= 1
          ? Position.Right
          : Math.abs(relY) <= 1
            ? Position.Top
            : Position.Bottom;
    return {
      id: port.id,
      left: relX,
      top: relY,
      position: side,
    };
  });

  const classes = ["canvas-node"];
  if (selected) {
    classes.push("is-selected");
  }
  if (fault !== undefined) {
    classes.push(fault === "warning" ? "canvas-node--warned" : "canvas-node--faulted");
  }

  return (
    <div
      className={classes.join(" ")}
      data-block-type={data.block.type}
      data-block-id={data.block.id}
      data-fault={fault}
    >
      {fault !== undefined && (
        // Which block, and nothing more: the message itself stays in the Problems panel, which
        // this reveals. A panel of messages inside the canvas is what Invariant 0 prevents, and
        // two places to read the same error is how they come to disagree.
        <button
          type="button"
          className="canvas-node__fault"
          title={
            fault === "warning"
              ? "This block produced a warning in the last run — click to show Problems"
              : "This block failed in the last run — click to show Problems"
          }
          aria-label={`Show problems for ${data.block.id}`}
          onClick={(event) => {
            event.stopPropagation();
            showProblems();
          }}
        >
          {fault === "warning" ? "!" : "\u00d7"}
        </button>
      )}
      <BlockSymbol
        metadata={metadata}
        rotation={data.block.rotation}
        mirror={data.block.mirror}
        params={data.block.params}
        blockPosition={data.block.position}
        label={data.displayLabel ?? data.block.label}
      />
      {handles.flatMap((handle) =>
        (["source", "target"] as const).map((type) => (
          <Handle
            key={`${handle.id}-${type}`}
            id={handle.id}
            type={type}
            position={handle.position}
            isConnectable={false}
            style={{
              left: handle.left,
              top: handle.top,
              width: 1,
              height: 1,
              // ReactFlow's own .react-flow__handle CSS sets min-width/min-height: 5px,
              // which silently overrides the 1x1 size above (min-* always wins over a
              // smaller explicit width/height). For a Position.Top/Bottom handle, the
              // matching .react-flow__handle-top/-bottom class only compensates
              // horizontally (transform: translate(-50%, 0)) — nothing shifts the box
              // back up after its height balloons to the forced 5px — so ReactFlow's
              // own connection point (the rendered box's centre) ended up ~2.5px below
              // `top`, not on it: wires visibly missed the port on the Y axis. Pinning
              // min-width/min-height to match width/height here removes that floor.
              minWidth: 1,
              minHeight: 1,
              border: 0,
              opacity: 0,
              pointerEvents: "none",
            }}
          />
        )),
      )}
    </div>
  );
}

export const BlockNode = memo(BlockNodeImpl, (prev, next) => {
  if (prev.selected !== next.selected) return false;
  if (prev.data.block === next.data.block && prev.data.metadata === next.data.metadata) return true;
  const a = prev.data.block;
  const b = next.data.block;
  return (
    a.id === b.id &&
    a.type === b.type &&
    a.rotation === b.rotation &&
    a.mirror === b.mirror &&
    a.position[0] === b.position[0] &&
    a.position[1] === b.position[1] &&
    a.params === b.params &&
    prev.data.metadata === next.data.metadata
  );
});

export default BlockNode;
