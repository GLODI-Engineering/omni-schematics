/**
 * Which of a block's parameters the inspector shows (#464, gsim-core#186).
 *
 * A catalogue parameter may carry `visible_when`, e.g. `{ structure: ["pi", "pid"], form:
 * ["ideal"] }`: it is shown when, for **every** key, the named parameter's current value on the
 * block -- its catalogue default when the block does not carry it -- is one of the listed values.
 * A PD controller then offers no integral gain at all, so the refusal of $T_i = 0$ cannot be
 * reached from the inspector.
 *
 * Hiding is only a matter of what is drawn. A hidden parameter's value stays in the document
 * untouched, and is neither range-checked nor flagged, because it is not rendered. Switching a
 * PID to PD and back gives back the $T_i$ typed before. This is deliberately unlike a fidelity
 * swap, which drops what the new tier does not list: a tier changes the model, and a hidden
 * field is one the compiler promises not to read.
 */
import type { BlockMetadata, ParamValue } from "../model/types";

type CatalogParam = BlockMetadata["params"][number];

/**
 * Whether `param` is shown for a block carrying `values`.
 *
 * gsim-core guarantees that every key names an unconditional enum parameter of the same list,
 * so one pass decides everything. A key naming no parameter of this list is ignored rather than
 * hiding the field: a malformed condition must not take away a field someone may need.
 */
export function isParamVisible(
  param: CatalogParam,
  params: readonly CatalogParam[],
  values: Readonly<Record<string, ParamValue | undefined>>,
): boolean {
  return conditionHolds(param.visible_when, params, values);
}

/**
 * Whether a `visible_when` condition holds for a block carrying `values`: for every key, the
 * named parameter's value (its default when the block does not carry it) is one of the listed
 * ones. Absent holds. Shared by parameters and, since #510, ports.
 */
export function conditionHolds(
  condition: Readonly<Record<string, readonly string[]>> | undefined,
  params: readonly CatalogParam[],
  values: Readonly<Record<string, ParamValue | undefined>>,
): boolean {
  if (!condition) return true;
  for (const [name, allowed] of Object.entries(condition)) {
    const controller = params.find((candidate) => candidate.name === name);
    if (!controller) continue;
    const value = values[name] ?? controller.default;
    if (typeof value !== "string" || !allowed.includes(value)) return false;
  }
  return true;
}

/** The parameters of `metadata` the inspector shows for a block carrying `values`. */
export function visibleParams(
  metadata: BlockMetadata,
  values: Readonly<Record<string, ParamValue | undefined>>,
): CatalogParam[] {
  return metadata.params.filter((param) => isParamVisible(param, metadata.params, values));
}
