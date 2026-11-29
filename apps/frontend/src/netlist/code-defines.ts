/**
 * The `-D` defines a C source is written to accept, offered for a build plan (#263).
 *
 * ## Why this only ever *offers*
 *
 * `gsim-core`'s decision 0009 is explicit that the **document** carries the `defines`
 * declaration and that no reader scans a `.c` for macro names. The reason is not fussiness: a
 * build set that depended on a file's contents could not be reviewed, diffed or compiled
 * without its sources, and a source edited to drop a macro would silently change the build.
 *
 * A front end may still *offer* to fill the list once, for the user to accept — which is
 * exactly what `SourcePorts` already does for ports. Nothing here writes a plan; it answers
 * "what does this file look like it wants" and the user presses a button.
 *
 * ## What counts as a define this build should supply
 *
 * The idiom these blocks are written in:
 *
 * ```c
 * #ifndef K_GAIN
 * #define K_GAIN 1.0
 * #endif
 * ```
 *
 * A name guarded like that is a **tunable with a default**: the file works without a `-D` and
 * takes one when the build supplies it. That is precisely what belongs in a plan.
 *
 * A bare `#define K_GAIN 1.0` is not offered. The file has decided, and a `-D` of the same name
 * is a redefinition the compiler will warn about — offering it would hand the user a build that
 * produces warnings and then, worse, a block whose constant is whichever of the two won.
 *
 * An include guard (`#ifndef CTRL_H` / `#define CTRL_H` with no replacement text) is not a
 * tunable and is not offered either.
 */

/** Comments go first, so a macro name inside one is not offered. */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, " ");
}

/** `#ifndef NAME` and `#if !defined(NAME)` — the two spellings of the same guard. */
const GUARD =
  /^[ \t]*#[ \t]*(?:ifndef[ \t]+([A-Za-z_]\w*)|if[ \t]+!\s*defined\s*\(?\s*([A-Za-z_]\w*)\s*\)?)/;
/** `#define NAME value` — captured separately so a value-less guard can be told apart. */
const DEFINE = /^[ \t]*#[ \t]*define[ \t]+([A-Za-z_]\w*)[ \t]*(\(?)([^\n]*)$/;

/**
 * The macro names this source lets a build override, in the order they appear.
 *
 * Deduplicated: a file that guards the same name twice means it once.
 */
export function definesOfferedBy(source: string): string[] {
  const lines = stripComments(source).split("\n");
  const found: string[] = [];
  const seen = new Set<string>();

  for (let index = 0; index < lines.length; index += 1) {
    const guard = GUARD.exec(lines[index] as string);
    const guarded = guard?.[1] ?? guard?.[2];
    if (guarded === undefined) {
      continue;
    }
    // The `#define` that answers this guard, allowing blank lines between the two.
    for (let next = index + 1; next < lines.length; next += 1) {
      const line = (lines[next] as string).trim();
      if (line === "") {
        continue;
      }
      const define = DEFINE.exec(lines[next] as string);
      if (define?.[1] !== guarded) {
        break;
      }
      // A function-like macro takes arguments, so a `-D` cannot stand in for it; and an
      // include guard's `#define` has no replacement text at all.
      const functionLike = define[2] === "(";
      const value = (define[3] ?? "").trim();
      if (!functionLike && value !== "" && !seen.has(guarded)) {
        seen.add(guarded);
        found.push(guarded);
      }
      break;
    }
  }
  return found;
}

/** One entry of a build plan's `defines`, as §20 spells it. */
export interface OfferedDefine {
  name: string;
  /**
   * The model parameter it is built from — empty when the sheet has none that matches.
   *
   * An empty `from` is not an oversight to be hidden: it is decision 0009's refusal arriving at
   * authoring time instead of at Run, where the same question costs a failed simulation.
   */
  from: string;
}

/**
 * Pair each macro with a model parameter of the same name, ignoring case.
 *
 * Case-insensitively because the two live in different worlds and spell themselves accordingly:
 * C macros shout (`L_F`) and circuit parameters do not (`L_f`). Matching exactly would offer an
 * empty `from` for every pair that is obviously the same thing, and the user would fill in by
 * hand what the editor could see.
 *
 * Anything less obvious than a name match is left empty on purpose. A guess at which parameter
 * a macro means is the one kind of help that is worse than none.
 */
export function pairWithParams(
  names: readonly string[],
  params: readonly { name: string }[],
): OfferedDefine[] {
  const byLower = new Map<string, string>();
  for (const param of params) {
    const key = param.name.toLowerCase();
    // First wins, so a sheet with both `L_f` and `l_f` pairs with the one written first rather
    // than with whichever happens to be last in the table.
    if (!byLower.has(key)) {
      byLower.set(key, param.name);
    }
  }
  return names.map((name) => ({ name, from: byLower.get(name.toLowerCase()) ?? "" }));
}
