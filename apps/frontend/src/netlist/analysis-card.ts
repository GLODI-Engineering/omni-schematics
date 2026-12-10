/**
 * Reading a netlist the user brought with them.
 *
 * This is the half of the old `netlist/generate.ts` that was never the compiler's job done
 * twice. That file also emitted netlists -- 400 lines of union-find net resolution and SPICE
 * card formatting, in TypeScript, for a document `gsim-core` compiles -- and omni#111 deleted
 * it. What is left is here because **reading is not compiling**: this parses text that arrived
 * from outside the editor, which no compiler of ours produced and none of ours has to.
 */
import { spiceValueOf } from "./spice-number";

/** The analysis cards this reader recognises, by their dot-keyword. */
type CardType = "TRAN" | "AC" | "DC" | "OP" | "NOISE";

/**
 * What an imported deck asks Run to do, or why the editor cannot say.
 *
 * A `TRAN` carries the window the run will use. Any other type carries none: `OP` needs no
 * window, and the rest are refused by name further on (`routeAnalysis` in `shell/run.ts`).
 */
export type DeckAnalysis =
  | {
      ok: true;
      type: "TRAN";
      tEnd: number;
      tStep: number;
      /** What the card asked for that this run does not do, said in Output, never silently. */
      notes: string[];
    }
  | { ok: true; type: Exclude<CardType, "TRAN"> }
  | { ok: false; reason: string };

interface Card {
  type: CardType;
  /** One-based, as an editor shows it. */
  line: number;
  args: string[];
  text: string;
}

/**
 * The analysis an imported deck declares, read from its own analysis card (#394).
 *
 * ## Why the editor reads the card at all
 *
 * `general-simulator` reads no analysis card. Its parser keeps `.tran` as raw text and nothing
 * downstream looks at it: the CLI takes its mode, `--tfinal` and `--dt` from the command line
 * alone. So the window of an imported deck is whatever the editor passes, and the editor used to
 * pass a settings store nothing in the UI writes -- 10 ms at 10 µs, whatever the deck said. A
 * deck with `.tran 0.2u 2m` ran five times too long at a step fifty times too coarse.
 *
 * ## The card, as the engine's dialect spells it
 *
 * The engine parses decks as ngspice does: `.tran <tstep> <tstop> [<tstart> [<tmax>]] [uic]`.
 *
 * - `tstop` is the end of the run.
 * - The step is `tstep`, or `tmax` when the deck gives a smaller one. The editor runs at a fixed
 *   step (`--dt`), so the step is also the output grid: `tstep` is the deck's print interval and
 *   `tmax` its ceiling on the step, and the smaller of the two honours both.
 * - `tstart` only suppresses output in SPICE. The engine has no such flag, so the run starts at
 *   0 and a note says so.
 * - `uic` is ignored: the engine always starts from the deck's `.ic` values.
 *
 * Numbers are read by `spiceValueOf`, the editor's mirror of the solver's own grammar, so `2m` is
 * 2 ms and `2MEG` is 2 Ms -- never the other way round.
 *
 * ## When the editor will not guess
 *
 * The same rule #244 holds a sheet to: a run whose window the editor cannot state is refused,
 * not given a default. That covers a deck with no analysis card, a deck with several (ngspice
 * would run each in turn; this engine runs one per invocation, and picking the first silently
 * is how the old detector answered), and a `.tran` whose numbers are not numbers -- a `{param}`
 * reference, which the editor cannot evaluate without the deck's whole parameter scope.
 */
export function analysisOfNetlist(netlist: string): DeckAnalysis {
  const cards = analysisCards(netlist);

  if (cards.length === 0) {
    return {
      ok: false,
      reason:
        "it has no analysis card, and the engine takes its window from the editor rather than " +
        "from the deck. Add one -- `.tran <tstep> <tstop>` for a transient, `.op` for an " +
        "operating point -- and import it again.",
    };
  }
  if (cards.length > 1) {
    const listed = cards.map((card) => `line ${card.line}: ${card.text}`).join("; ");
    return {
      ok: false,
      reason:
        `it declares ${cards.length} analysis cards (${listed}), and one run solves one ` +
        "analysis. Keep the one you want to run and import it again.",
    };
  }

  const card = cards[0] as Card;
  if (card.type !== "TRAN") {
    return { ok: true, type: card.type };
  }
  return tranWindow(card);
}

function tranWindow(card: Card): DeckAnalysis {
  const words = card.args.filter((word) => word.toLowerCase() !== "uic");
  const names = ["tstep", "tstop", "tstart", "tmax"];
  if (words.length < 2) {
    return {
      ok: false,
      reason:
        `its card on line ${card.line} (${card.text}) does not give both tstep and tstop. ` +
        "Write `.tran <tstep> <tstop>`.",
    };
  }
  if (words.length > names.length) {
    return {
      ok: false,
      reason:
        `its card on line ${card.line} (${card.text}) has more fields than ` +
        "`.tran <tstep> <tstop> [<tstart> [<tmax>]] [uic]` takes.",
    };
  }

  const values = words.map((word) => spiceValueOf(word));
  const unreadable = words
    .map((word, index) => ({ word, name: names[index], value: values[index] }))
    .filter((field) => field.value === null || field.value === undefined);
  if (unreadable.length > 0) {
    const named = unreadable.map((field) => `${field.name} = ${field.word}`).join(" and ");
    return {
      ok: false,
      reason:
        `its card on line ${card.line} declares ${named}, which is not a number the editor ` +
        "can read. A parameter reference needs the deck's whole parameter scope, which the " +
        "editor does not evaluate, so the window would be a guess. Write the number.",
    };
  }

  const [tStep, tStop, tStart, tMax] = values as number[];
  if (!(tStep !== undefined && tStep > 0) || !(tStop !== undefined && tStop > 0)) {
    return {
      ok: false,
      reason: `its card on line ${card.line} (${card.text}) needs a tstep and a tstop above zero.`,
    };
  }
  if (tStart !== undefined && tStart >= tStop) {
    return {
      ok: false,
      reason: `its card on line ${card.line} (${card.text}) starts at or after it stops.`,
    };
  }

  const notes: string[] = [];
  if (tStart !== undefined && tStart > 0) {
    notes.push(
      `the deck's tstart (${words[2]}) is not applied: the engine has no flag for it, so the ` +
        "run and its output start at 0.",
    );
  }
  const step = tMax !== undefined && tMax > 0 && tMax < tStep ? tMax : tStep;
  return { ok: true, type: "TRAN", tEnd: tStop, tStep: step, notes };
}

/**
 * Every top-level analysis card, in file order.
 *
 * A `+` line continues the card before it, and an inline `;`, `$` or `//` comment ends a line --
 * the engine's own comment rules (its grammar chapter, "`--devices <file>`"). A `*` line is a
 * comment. Lines inside a `.control` block are ngspice's script language, not cards.
 */
function analysisCards(netlist: string): Card[] {
  const lines = netlist.split(/\r?\n/);
  const cards: Card[] = [];
  let inControl = false;

  for (let index = 0; index < lines.length; index++) {
    let text = withoutComment(lines[index] ?? "").trim();
    if (text === "" || text.startsWith("*")) continue;

    const keyword = /^\.([a-z]+)\b/i.exec(text)?.[1]?.toLowerCase();
    if (keyword === "control") {
      inControl = true;
      continue;
    }
    if (keyword === "endc") {
      inControl = false;
      continue;
    }
    if (inControl || keyword === undefined) continue;

    const type = CARD_TYPES[keyword];
    if (type === undefined) continue;

    const line = index + 1;
    while (index + 1 < lines.length) {
      const next = withoutComment(lines[index + 1] ?? "").trim();
      if (!next.startsWith("+")) break;
      text = `${text} ${next.slice(1).trim()}`;
      index++;
    }
    cards.push({ type, line, args: text.split(/\s+/).slice(1), text });
  }
  return cards;
}

const CARD_TYPES: Record<string, CardType> = {
  tran: "TRAN",
  ac: "AC",
  dc: "DC",
  noise: "NOISE",
  op: "OP",
};

function withoutComment(line: string): string {
  return line.replace(/(;|\s\$|\/\/).*$/, "");
}
