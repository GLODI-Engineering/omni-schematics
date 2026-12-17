import { type PointerEvent as ReactPointerEvent, memo, useState } from "react";
import { Handle, type NodeProps, Position, useStore } from "reactflow";

import { unknownTypeHint } from "../../engine/unknown-type-hint";
import { useParamEngine } from "../../params/readout";
import { showProblems } from "../../shell/show-problems";
import { useGraphStore, useUiStore } from "../../store";
import { faultsAtLevel, useFaultStore } from "../../store/faults";
import type { FlowBlockData } from "../derive-flow-state";
import { pinFromDrag } from "../label-placement";
import { isSubcktInstance } from "../subckt-metadata";
import { BlockSymbol, blockLabelPlan } from "./BlockSymbol";
import { getMetadataPortCenters } from "./port-hit-test";

/** The ReactFlow side of a handle, from the side its lead leaves by. */
const HANDLE_POSITION = {
  left: Position.Left,
  right: Position.Right,
  top: Position.Top,
  bottom: Position.Bottom,
} as const;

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

/**
 * Dragging a block's name and value pins them (#573). The drag is drawn as an offset while the
 * pointer moves and written once, on release, as the face the text landed nearest and the offset
 * from that face's own place, so one drag is one undo step. A press that does not move writes
 * nothing. Only a selected block's label drags: on an unselected block a press on its name still
 * selects and moves the block, as it always did, so nobody pins a label by accident.
 */
function useLabelDrag(data: FlowBlockData) {
  const zoom = useStore((state) => state.transform[2]);
  const [dragDelta, setDragDelta] = useState<[number, number] | null>(null);
  const pinned = data.block.label_pin;
  const offset: readonly [number, number] = pinned?.offset ?? [0, 0];
  const onPointerDown = (event: ReactPointerEvent<SVGGElement>) => {
    const metadata = data.metadata;
    if (event.button !== 0 || !metadata) return;
    const label = data.displayLabel ?? data.block.label;
    // The face the text is on now: the placer's, or the block's own default when it kept that.
    const side =
      data.labelSide ??
      blockLabelPlan(
        metadata,
        data.block.rotation,
        data.block.mirror,
        data.block.params,
        data.block.position,
        label,
      ).labelSide;
    event.stopPropagation();
    const target = event.currentTarget;
    target.setPointerCapture?.(event.pointerId);
    const start: [number, number] = [event.clientX, event.clientY];
    const deltaOf = (e: PointerEvent): [number, number] => [
      Math.round((e.clientX - start[0]) / zoom),
      Math.round((e.clientY - start[1]) / zoom),
    ];
    const move = (e: PointerEvent) => setDragDelta(deltaOf(e));
    const up = (e: PointerEvent) => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
      target.removeEventListener("pointercancel", up);
      setDragDelta(null);
      const delta = deltaOf(e);
      if (e.type === "pointercancel" || (delta[0] === 0 && delta[1] === 0)) return;
      const pin = pinFromDrag(data.block, metadata, label, { side, offset }, delta);
      if (!pin) return;
      const graph = useGraphStore.getState();
      graph.transact("pin label", () => graph.setLabelPin(data.block.id, pin));
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
    target.addEventListener("pointercancel", up);
  };
  const shown: readonly [number, number] = dragDelta
    ? [offset[0] + dragDelta[0], offset[1] + dragDelta[1]]
    : offset;
  return { onPointerDown, offset: shown, pinned: pinned !== undefined };
}

function BlockNodeImpl({ data, selected }: NodeProps<FlowBlockData>) {
  const metadata = data.metadata;
  const labelDrag = useLabelDrag(data);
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

  // Port center is in model/flow coordinates. We use it directly as the CSS
  // offset from the node div origin (no padding bias).  The SVG inside BlockSymbol
  // now has padding=0 so the SVG origin == the block's model position, and the
  // handle's flow position equals the model port centre exactly.  This keeps
  // wire start/end aligned with routing waypoints (same coordinate system).
  const handles = getMetadataPortCenters(data.block, metadata).map((port) => {
    const relX = port.stubTip.x - data.block.position[0];
    const relY = port.stubTip.y - data.block.position[1];
    // The side the lead leaves by, after rotation and mirroring (#473). This used to be
    // guessed from where the tip sat against the body's edges, but a tip is a lead's length
    // outside the body, so every lead fell through to `Bottom`.
    const side = HANDLE_POSITION[port.rotatedSide];
    // ReactFlow reads a right handle's point off its box's right edge and a bottom one's off
    // its bottom edge, so a 1x1 box at the tip would report a point one unit past it. Those
    // two sides start one unit short. (A 0x0 box is not an answer: ReactFlow then has no
    // bounds for the handle and draws the wire from the node's centre.)
    return {
      id: port.id,
      left: port.rotatedSide === "right" ? relX - 1 : relX,
      top: port.rotatedSide === "bottom" ? relY - 1 : relY,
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
        labelSide={data.labelSide}
        labelOffset={labelDrag.offset}
        labelPinned={labelDrag.pinned}
        {...(selected ? { onLabelPointerDown: labelDrag.onPointerDown } : {})}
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
              // smaller explicit width/height), so its connection point drifted off
              // `left`/`top`. Pinning min-width/min-height to match removes that floor.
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
    a.label === b.label &&
    a.label_pin === b.label_pin &&
    prev.data.labelSide === next.data.labelSide &&
    prev.data.displayLabel === next.data.displayLabel &&
    prev.data.metadata === next.data.metadata
  );
});

export default BlockNode;
