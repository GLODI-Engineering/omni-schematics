/**
 * Which drawn blocks a compile refusal is about (#260).
 *
 * A refusal from `gsim-core` names what it refused — a define, a parameter, a build step — and
 * not which block the user drew. It cannot: `compile()` returned `Err`, so there is no resolved
 * step carrying its `blocks` list. The document can say, though, and the webview is the only
 * side holding it.
 *
 * Deliberately conservative. A wrong block id on a Problems entry is worse than none: it sends
 * a user to read code that is fine while the broken one sits unmarked. So this answers only
 * when the document makes the answer plain, and returns nothing otherwise.
 */

/** The parts of a sheet this needs. Structural, so no store or document type is imported. */
export interface BuildPlanShape {
  defines?: { name?: string }[];
  steps?: { id?: string; defines?: { name?: string }[] }[];
}

export interface BlockShape {
  id: string;
  build?: string;
}

/** The define a refusal is about, when its message names one. */
export function defineNamedIn(message: string): string | null {
  // `define 'L_F' is built from model parameter 'L_f', and that parameter is ...` — the engine's
  // own sentence (`CompileError::UnderivableDefine`). Matched on the quoted name rather than on
  // the whole sentence, so a reworded message degrades to "no block named" and not to a wrong one.
  const found = /define '([^']+)'/.exec(message);
  return found?.[1] ?? null;
}

/**
 * The blocks a refusal is about, in document order, or `[]` when the document cannot say.
 *
 * A define declared on **one step** implicates that step's blocks. A define declared at the
 * **plan** level applies to every step, so it implicates every block that names one — which is
 * the honest answer, not a guess: all of them really are built with it.
 */
export function blocksForRefusal(
  message: string,
  plan: BuildPlanShape | undefined,
  blocks: readonly BlockShape[],
): string[] {
  if (plan === undefined) return [];
  const built = blocks.filter((block) => typeof block.build === "string" && block.build !== "");
  if (built.length === 0) return [];

  const define = defineNamedIn(message);
  if (define === null) return [];

  const owningStep = (plan.steps ?? []).find((step) =>
    (step.defines ?? []).some((entry) => entry.name === define),
  );
  if (owningStep?.id !== undefined) {
    return built.filter((block) => block.build === owningStep.id).map((block) => block.id);
  }
  // Plan-level, or declared on a step this document does not name: every block that is built
  // carries it. Said rather than narrowed, because narrowing here would be the guess.
  const planLevel = (plan.defines ?? []).some((entry) => entry.name === define);
  return planLevel ? built.map((block) => block.id) : [];
}
