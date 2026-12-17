/**
 * The Goto/From pairs a sheet resolves, and the ones an edit breaks (#381).
 *
 * gsim-core#191 resolves a tag across subsystems the way `goto-from-resolver.ts` does: a `local`
 * Goto (the default) is seen only in its own subsystem, a `scoped` one in its subsystem and below.
 * So grouping a From away from its local Goto, or a scoped Goto away from its From, leaves the
 * From unresolved, and the compile refuses the sheet with `unresolved-from-tag`. This compares the
 * pairs before and after such an edit, so the gesture can say what it broke at the time.
 */
import type { Block, Model } from "../model/types";
import {
  type GotoVisibility,
  type RoutingBlock,
  type RoutingModel,
  type RoutingWire,
  resolveFrom,
} from "./goto-from-resolver";

/** A From that resolved to a Goto before an edit and does not after it. */
export interface BrokenGotoFromPair {
  tag: string;
  from: string;
  goto: string;
  /** The Goto's visibility, which is what the user can widen. */
  visibility: GotoVisibility;
}

/** Every block of a model and its grouped subsystems, each with the subsystem it sits in. */
export function routingModelOf(model: Pick<Model, "blocks" | "wires">): RoutingModel {
  const blocks: RoutingBlock[] = [];
  const wires: RoutingWire[] = [];
  const walk = (level: Pick<Model, "blocks" | "wires">, parentId: string | undefined) => {
    wires.push(...(level.wires ?? []));
    for (const block of level.blocks ?? []) {
      blocks.push({
        id: block.id,
        type: block.type,
        params: block.params as RoutingBlock["params"],
        domain: block.domain,
        ...(parentId === undefined ? {} : { parentId }),
      });
      const inner = (block as Block & { subsystem?: Model | null }).subsystem;
      if (inner) walk(inner, block.id);
    }
  };
  walk(model, undefined);
  return { blocks, wires };
}

/** Which Goto each From resolves to, by From id. */
export function resolvedPairs(model: RoutingModel): Map<string, string> {
  const pairs = new Map<string, string>();
  for (const block of model.blocks) {
    if (block.type !== "routing.from") continue;
    const result = resolveFrom(block.id, model);
    if ("id" in result) pairs.set(block.id, result.id);
  }
  return pairs;
}

/** The pairs `before` resolves and `after` no longer does, or resolves to a different Goto. */
export function brokenGotoFromPairs(
  before: Pick<Model, "blocks" | "wires">,
  after: Pick<Model, "blocks" | "wires">,
): BrokenGotoFromPair[] {
  const was = routingModelOf(before);
  const now = routingModelOf(after);
  const nowPairs = resolvedPairs(now);
  const byId = new Map(was.blocks.map((block) => [block.id, block]));
  const broken: BrokenGotoFromPair[] = [];
  for (const [from, goto] of resolvedPairs(was)) {
    if (!now.blocks.some((block) => block.id === from)) continue;
    if (nowPairs.get(from) === goto) continue;
    const gotoBlock = byId.get(goto);
    const visibility = gotoBlock?.params?.visibility;
    broken.push({
      tag: String(gotoBlock?.params?.tag ?? "").trim(),
      from,
      goto,
      visibility: visibility === "scoped" || visibility === "global" ? visibility : "local",
    });
  }
  return broken;
}

/** What the group gesture says when it broke pairs: which tags, why, and what to do. */
export function brokenPairsMessage(broken: readonly BrokenGotoFromPair[]): string | null {
  if (broken.length === 0) return null;
  const tags = [...new Set(broken.map((pair) => `"${pair.tag}"`))];
  const local = broken.some((pair) => pair.visibility === "local");
  const subject =
    tags.length === 1
      ? `the Goto/From pair ${tags[0]}`
      : `${broken.length} Goto/From pairs (${tags.join(", ")})`;
  const why = local
    ? "a local Goto is seen only inside its own subsystem"
    : "a scoped Goto is seen only in its subsystem and below it";
  // A From moved below a local Goto is seen again once the Goto is scoped; a Goto moved below
  // its From is seen again only once it is global.
  const widen = local ? "scoped or global" : "global";
  return (
    `Grouping broke ${subject}: ${why}, so the run will refuse the sheet. ` +
    `Set the Goto's visibility to ${widen}, or press Ctrl+Z to undo the group.`
  );
}
