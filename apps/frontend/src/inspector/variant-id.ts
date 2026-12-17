/**
 * #487: the id a block gets when its variant changes, and the rename that keeps the sheet
 * pointing at it.
 *
 * A block placed from the library is named after its type, `source-voltage-dc-<uuid>`. Switched
 * to another variant it kept that name, so the parameter dialog titled a SIN source
 * "source-voltage-dc-..." and anything reading the id's prefix saw a DC source. The type part is
 * swapped and the unique part kept. An id someone chose (`vin`, `l1`) does not start with the
 * old type and is left as it is: it names the part, not its type.
 */

import { sanitizeId } from "../library/insert";
import type { Model } from "../model/types";
import { branchAfterRename } from "./branch-choices";

/** The block's id under `nextType`, or the same id when it was not named after `previousType`. */
export function idForVariant(
  id: string,
  previousType: string,
  nextType: string,
  taken: ReadonlySet<string>,
): string {
  const previous = `${sanitizeId(previousType)}-`;
  if (!id.startsWith(previous)) return id;
  const base = `${sanitizeId(nextType)}-${id.slice(previous.length)}`;
  if (base === id || !taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base}-${n}`)) n += 1;
  return `${base}-${n}`;
}

/**
 * Rename block `from` to `to` in `model`, in place: the block, both ends of every wire, a
 * subsystem port's boundary block, the probes that clicked it (`metadata.probes[].blockId`),
 * and every `converter.phys2sig` reading its current through `branch` (#497).
 */
export function renameBlockId(model: Model, from: string, to: string): void {
  if (from === to) return;
  for (const block of model.blocks) {
    if (block.id === from) block.id = to;
  }
  for (const wire of model.wires) {
    if (wire.from.block === from) wire.from = { ...wire.from, block: to };
    if (wire.to.block === from) wire.to = { ...wire.to, block: to };
  }
  for (const block of model.blocks) {
    const branch = block.params?.branch;
    if (block.type === "converter.phys2sig" && typeof branch === "string" && branch !== "") {
      const next = branchAfterRename(branch, from, to);
      if (next !== branch) block.params = { ...block.params, branch: next };
    }
  }
  for (const port of model.ports ?? []) {
    if (port.boundary_block === from) port.boundary_block = to;
  }
  const probes = (model.metadata as Record<string, unknown> | undefined)?.probes;
  if (Array.isArray(probes)) {
    for (const probe of probes) {
      if (probe && typeof probe === "object" && (probe as { blockId?: unknown }).blockId === from) {
        (probe as { blockId: string }).blockId = to;
      }
    }
  }
}
