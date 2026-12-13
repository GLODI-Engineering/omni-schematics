/**
 * A text note that looks like a node name, sitting on a wire (#532).
 *
 * The Text tool writes a note, which is never compiled. Typed beside a wire, `Vout` looks exactly
 * like a node's name, and a run then plots `V(n_cout_p)` as if the name had been ignored. That is
 * the one way the editor let a user believe a node was named when it was not, so the note is
 * flagged where the user will see it, with the gesture that does name the node.
 */
import type { Annotation, Wire } from "../model/types";
import { isNodeWire } from "./edges/net-name";

/** One word a netlist would keep as a name: what a person types to name a node. */
const LOOKS_LIKE_A_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,23}$/;

/** How close to a wire a note's anchor must be to read as its name, in sheet units. */
const NEAR = 30;

export interface TextOnWire {
  annotationId: string;
  text: string;
  wireId: string;
}

function distanceToSegment(p: [number, number], a: [number, number], b: [number, number]): number {
  const [px, py] = p;
  const [ax, ay] = a;
  const [bx, by] = b;
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSquared = dx * dx + dy * dy;
  const t =
    lengthSquared === 0
      ? 0
      : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lengthSquared));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** Every note that reads as a node's name and sits on a node's wire. */
export function textsOnWires(
  notes: readonly Annotation[],
  wires: readonly Wire[],
  endsOf: (wire: Wire) => [[number, number], [number, number]] | null,
): TextOnWire[] {
  const found: TextOnWire[] = [];
  for (const note of notes) {
    const text = note.kind === "text" ? note.text?.trim() : undefined;
    if (!text || !LOOKS_LIKE_A_NAME.test(text) || !note.position) continue;
    // The note's anchor and the middle of its first line, so a long name is found by either.
    const size = note.size ?? [0, 0];
    const anchors: Array<[number, number]> = [
      note.position,
      [note.position[0] + size[0] / 2, note.position[1] + size[1] / 2],
    ];
    for (const wire of wires) {
      if (!isNodeWire(wire)) continue;
      const ends = endsOf(wire);
      if (!ends) continue;
      const points = [ends[0], ...wire.waypoints, ends[1]];
      const near = points.some((point, index) => {
        const next = points[index + 1];
        return next !== undefined && anchors.some((p) => distanceToSegment(p, point, next) <= NEAR);
      });
      if (near) {
        found.push({ annotationId: note.id, text, wireId: wire.id });
        break;
      }
    }
  }
  return found;
}
