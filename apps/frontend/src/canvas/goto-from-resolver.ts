export type GotoVisibility = "local" | "scoped" | "global";

export type RoutingBlock = {
  id: string;
  type: string;
  params?: { tag?: string; visibility?: GotoVisibility };
  parentId?: string;
  /** The block's primary port-kind (§6), read when no wire touches it. */
  domain?: string;
};

/** The part of a wire the kind rule reads: which blocks it touches, and its port-kind (§8.4). */
export type RoutingWire = {
  from: { block: string };
  to: { block: string };
  kind?: string;
};

export type RoutingModel = {
  blocks: RoutingBlock[];
  /** The sheet's wires, for each routing block's port-kind (§10.2). */
  wires?: RoutingWire[];
};

export type ResolveResult =
  | { id: string }
  | { error: "unresolved" | "ambiguous"; candidates?: string[] };

function ancestors(id: string | undefined, byId: Map<string, RoutingBlock>): Set<string> {
  const out = new Set<string>();
  let cur = id;
  while (cur) {
    out.add(cur);
    cur = byId.get(cur)?.parentId;
  }
  return out;
}

function visibilityOf(block: RoutingBlock): GotoVisibility {
  const v = block.params?.visibility;
  if (v === "local" || v === "scoped" || v === "global") return v;
  return "local";
}

function tagOf(block: RoutingBlock): string {
  return String(block.params?.tag ?? "").trim();
}

function isGoto(block: RoutingBlock): boolean {
  return block.type === "routing.goto";
}

function isFrom(block: RoutingBlock): boolean {
  return block.type === "routing.from";
}

/**
 * The port-kind a routing block carries, read the way the compiler reads it (gsim-core's
 * `routing::port_kind_of`): the kind of the first wire touching the block, which §8.4 makes the
 * authoritative value, and the block's own `domain` when no wire touches it (#418).
 *
 * Tags are partitioned by this (§10.2): a `signal` `"CLK"` and a `physical-signal` `"CLK"` do not
 * collide. Reading it any other way is how the editor called a From ambiguous that the compiler
 * binds, and bound one the compiler refuses.
 */
function portKindOf(block: RoutingBlock, wires: readonly RoutingWire[]): string {
  const touching = wires.find((w) => w.from.block === block.id || w.to.block === block.id);
  return touching?.kind ?? block.domain ?? "";
}

function visibleToFrom(
  gotoBlock: RoutingBlock,
  fromBlock: RoutingBlock,
  byId: Map<string, RoutingBlock>,
): boolean {
  const vis = visibilityOf(gotoBlock);
  if (vis === "global") return true;

  const gotoParent = gotoBlock.parentId;
  const fromParent = fromBlock.parentId;

  if (vis === "local") {
    return gotoParent === fromParent;
  }

  // scoped: visible in same subsystem and descendants of goto's parent
  if (!gotoParent) {
    // root-scoped behaves like root-global within hierarchy roots only
    return true;
  }
  if (fromParent === gotoParent) return true;
  const fromAnc = ancestors(fromParent, byId);
  return fromAnc.has(gotoParent);
}

export function resolveFrom(fromBlockId: string, model: RoutingModel): ResolveResult {
  const byId = new Map(model.blocks.map((b) => [b.id, b]));
  const from = byId.get(fromBlockId);
  if (!from || !isFrom(from)) return { error: "unresolved" };

  const tag = tagOf(from);
  if (!tag) return { error: "unresolved" };

  const wires = model.wires ?? [];
  const kind = portKindOf(from, wires);
  const candidates = model.blocks.filter(
    (b) =>
      isGoto(b) &&
      tagOf(b) === tag &&
      portKindOf(b, wires) === kind &&
      visibleToFrom(b, from, byId),
  );

  if (candidates.length === 0) return { error: "unresolved" };
  if (candidates.length > 1) return { error: "ambiguous", candidates: candidates.map((c) => c.id) };
  // candidates.length === 1 is guaranteed by the checks above, so the element exists.
  // biome-ignore lint/style/noNonNullAssertion: length checked on lines 83-84
  return { id: candidates[0]!.id };
}

export default resolveFrom;
