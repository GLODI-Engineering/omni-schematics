/**
 * The netlist number grammar, as the solver actually implements it.
 *
 * This mirrors `parse_spice_number` in general-mna (`src/expression.rs`)
 * deliberately and exactly, because the frontend's job here is to show the
 * user what the solver will read — not what a reasonable person might expect
 * it to read. The two differ in one place that matters enormously.
 *
 * **`M` is milli, not mega.** Suffixes are case-insensitive, so `1M`, `1m`
 * and `1Milli` are all 0.001, and mega is spelled `MEG`. This is standard
 * SPICE and it is also a trap: in power electronics `1M` is naturally read
 * as a megohm, and getting milli instead is a factor of 10^9 on a
 * resistance. Nothing downstream catches it — the value is legal, just a
 * billion times off — which is why the editor should say what it parsed.
 *
 * A trailing unit is allowed and ignored, as in SPICE: `1kohm` is 1000 and
 * `10uF` is 1e-5. Only the first letter (or the `meg` prefix) is read.
 */

/**
 * Powers of ten, keyed by the lowercased first letter of the suffix.
 *
 * Exponents rather than multipliers, because the value is built by appending the exponent to
 * the base and parsing once — `300n` becomes `300e-9` — instead of multiplying. The solver
 * does the same, for the same reason: `300 * 1e-9` is 3.0000000000000004e-7 while `300e-9` is
 * exactly 3e-7, and an echo that says what the solver will read has to agree in the last bit
 * too. See general-mna#41.
 */
const EXPONENTS: Record<string, number> = {
  t: 12,
  g: 9,
  k: 3,
  m: -3,
  u: -6,
  n: -9,
  p: -12,
  f: -15,
};

/** A decimal float as Rust's `f64::from_str` writes one; its non-finite spellings are refused anyway. */
const RUST_FLOAT = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;

export interface ParsedNumber {
  value: number;
  /** The multiplier that was applied, 1 when the text was a plain number. */
  factor: number;
  /** The suffix as written, empty for a plain number. */
  suffix: string;
}

/**
 * Parse a netlist number, or return null if the solver would not accept it.
 *
 * Plain floating point is tried first, exactly as the solver does, so `1e3`
 * is 1000 rather than being read as the base `1` with an `e3` suffix.
 */
export function parseSpiceNumber(raw: string): ParsedNumber | null {
  const text = raw.trim();
  if (text === "") return null;

  // `Number("")` is 0 and `Number(" ")` is 0, both already excluded above.
  // `Number("1,5")` is NaN, which is what we want — a comma is not a decimal
  // point in this grammar.
  // Only what Rust's float parser accepts: `Number` also reads `0x10`, `0b11` and `0o7`, which
  // the solver refuses.
  const plain = RUST_FLOAT.test(text) ? Number(text) : Number.NaN;
  if (Number.isFinite(plain)) {
    return { value: plain, factor: 1, suffix: "" };
  }

  const split = text.search(/[a-zA-Z]/);
  if (split <= 0) return null;

  const base = Number(text.slice(0, split));
  if (!Number.isFinite(base)) return null;

  const suffix = text.slice(split);
  const lower = suffix.toLowerCase();
  const exponent = lower.startsWith("meg") ? 6 : EXPONENTS[lower[0] as string];
  if (exponent === undefined) return null;

  const factor = 10 ** exponent;
  // Parsed from the concatenation, so the result is the same number the solver reads. A base
  // the concatenation cannot express falls back to the multiplication — `300.` is a valid
  // number and `300.e-9` is not — which is the solver's own fallback as well.
  const concatenated = Number(`${text.slice(0, split)}e${exponent}`);
  const value = Number.isFinite(concatenated) ? concatenated : base * factor;

  return { value, factor, suffix };
}

/**
 * What general-mna reads from one netlist value: `Expression::parse_scalar` in
 * `src/expression.rs`, mirrored (#467, general-mna#127).
 *
 * - `number`: a constant, including arithmetic over constants, which the solver folds;
 * - `expression`: a value that reads symbols, which the solver resolves against its `.param`s;
 * - `refused`: the solver will not read it, with the reason it gives.
 *
 * A value holding an operator is read as arithmetic **before** the number grammar, because that
 * grammar ignores whatever follows a magnitude suffix: `1k*rbase` used to be read as 1000 and
 * the rest dropped without a word, here and in the solver alike.
 *
 * Arithmetic is `+ - * /`, parentheses, a sign and `sqrt()`, over SPICE numbers and symbols.
 * `**`, `^`, any other function, a comparison, division by a constant zero, an unclosed
 * parenthesis and the square root of a negative constant are refused, as the solver refuses
 * them. One case is the solver's alone: it also refuses a division by a symbolic expression
 * that simplifies to zero, such as `a/(b-b)`, which takes its algebra to see.
 */
export type ScalarReading =
  | { kind: "number"; value: number }
  | { kind: "expression" }
  | { kind: "refused"; reason: string };

export function readNetlistScalar(raw: string): ScalarReading {
  const text = raw.trim().replace(/^[{}'"]+|[{}'"]+$/g, "");
  if (text === "") return { kind: "refused", reason: "empty scalar value" };
  if (hasOperator(text)) return readArithmetic(text);
  const number = parseSpiceNumber(text);
  if (number) return { kind: "number", value: number.value };
  if (isNonFiniteSpelling(text)) {
    return { kind: "refused", reason: `value '${text}' is not a finite number` };
  }
  if (/^[A-Za-z_][A-Za-z0-9_$.]*$/.test(text)) return { kind: "expression" };
  return readArithmetic(text);
}

/** `inf`, `nan`, `infinity`: the spellings Rust's float parser reads as a non-finite number. */
function isNonFiniteSpelling(text: string): boolean {
  return /^[+-]?(inf|infinity|nan)$/i.test(text);
}

/** An operator, as opposed to a number's own sign: a leading one, or an exponent's. */
export function hasOperator(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const c = value[index] as string;
    if (c === "*" || c === "/" || c === "(" || c === ")" || c === "^") return true;
    if ((c === "+" || c === "-") && index > 0) {
      const before = value[index - 1] as string;
      const twoBefore = index >= 2 ? (value[index - 2] as string) : "";
      const exponentSign = (before === "e" || before === "E") && /[0-9.]/.test(twoBefore);
      if (!exponentSign) return true;
    }
  }
  return false;
}

/** A value during arithmetic: a constant the solver folds, or something that reads a symbol. */
type Term = number | "symbolic";

class ArithmeticError extends Error {}

function readArithmetic(source: string): ScalarReading {
  let position = 0;
  const peek = (): string | undefined => source[position];
  const skipSpace = () => {
    while (peek() !== undefined && /\s/.test(peek() as string)) position++;
  };
  const fail = (message: string): never => {
    throw new ArithmeticError(message);
  };
  const unexpected = (character: string): never => {
    if (source.startsWith("**", position) || character === "^") {
      fail("exponentiation is not supported");
    }
    return fail(`unexpected '${character}' at column ${position + 1}`);
  };
  const combine = (left: Term, right: Term, op: (a: number, b: number) => number): Term =>
    left === "symbolic" || right === "symbolic" ? "symbolic" : op(left, right);

  const sum = (): Term => {
    let value = product();
    for (;;) {
      skipSpace();
      const c = peek();
      if (c === "+") {
        position++;
        value = combine(value, product(), (a, b) => a + b);
      } else if (c === "-") {
        position++;
        value = combine(value, product(), (a, b) => a - b);
      } else {
        return value;
      }
    }
  };
  const product = (): Term => {
    let value = signed();
    for (;;) {
      skipSpace();
      const c = peek();
      if (c === "*" && !source.startsWith("**", position)) {
        position++;
        value = combine(value, signed(), (a, b) => a * b);
      } else if (c === "/") {
        position++;
        const divisor = signed();
        if (divisor === 0) fail("division by zero");
        value = combine(value, divisor, (a, b) => a / b);
      } else {
        return value;
      }
    }
  };
  const signed = (): Term => {
    skipSpace();
    const c = peek();
    if (c === "-") {
      position++;
      const value = signed();
      return value === "symbolic" ? value : -value;
    }
    if (c === "+") {
      position++;
      return signed();
    }
    return atom();
  };
  const close = () => {
    skipSpace();
    const c = peek();
    if (c === ")") {
      position++;
      return;
    }
    if (c === undefined) fail("a '(' is never closed");
    unexpected(c as string);
  };
  const atom = (): Term => {
    skipSpace();
    const start = position;
    const c = peek();
    if (c === "(") {
      position++;
      const inner = sum();
      close();
      return inner;
    }
    if (c !== undefined && /[0-9.]/.test(c)) {
      while (peek() !== undefined && /[0-9.]/.test(peek() as string)) position++;
      const rest = source.slice(position);
      if (/^[eE]/.test(rest)) {
        const digitsAt = /^[eE][+-]/.test(rest) ? 2 : 1;
        if (/[0-9]/.test(rest[digitsAt] ?? "")) {
          position += digitsAt;
          while (peek() !== undefined && /[0-9]/.test(peek() as string)) position++;
        }
      }
      while (peek() !== undefined && /[A-Za-z]/.test(peek() as string)) position++;
      const token = source.slice(start, position);
      const parsed = parseSpiceNumber(token);
      return parsed ? parsed.value : fail(`'${token}' is not a finite number`);
    }
    if (c !== undefined && /[A-Za-z_]/.test(c)) {
      while (peek() !== undefined && /[A-Za-z0-9_$.]/.test(peek() as string)) position++;
      const name = source.slice(start, position);
      skipSpace();
      if (peek() === "(") {
        if (name.toLowerCase() !== "sqrt") fail(`function '${name}' is not supported`);
        position++;
        const inner = sum();
        close();
        if (inner === "symbolic") return inner;
        if (inner < 0) fail(`sqrt of a negative number (${inner})`);
        return Math.sqrt(inner);
      }
      if (isNonFiniteSpelling(name)) fail(`'${name}' is not a finite number`);
      return "symbolic";
    }
    if (c === undefined) return fail("the expression ends where a value was expected");
    return unexpected(c);
  };

  try {
    const value = sum();
    skipSpace();
    const c = peek();
    if (c !== undefined) unexpected(c);
    if (value === "symbolic") return { kind: "expression" };
    // Folding constants can overflow where no single number did: `1e308*10`.
    if (!Number.isFinite(value))
      return { kind: "refused", reason: "the value is not a finite number" };
    return { kind: "number", value };
  } catch (error) {
    if (error instanceof ArithmeticError) return { kind: "refused", reason: error.message };
    throw error;
  }
}

/** Just the number, for callers that do not care how it was written. */
export function spiceValueOf(raw: string): number | null {
  return parseSpiceNumber(raw)?.value ?? null;
}

const PREFIXES: Array<[number, string]> = [
  [1e12, "T"],
  [1e9, "G"],
  [1e6, "M"],
  [1e3, "k"],
  [1, ""],
  [1e-3, "m"],
  [1e-6, "µ"],
  [1e-9, "n"],
  [1e-12, "p"],
  [1e-15, "f"],
];

/**
 * Write a parsed value back in SI, for showing the user what was understood.
 *
 * Uses the real SI micro sign and a capital M for mega, which is the whole
 * point: the echo has to be unambiguous in exactly the way the input is not.
 * So `1M` in the box shows as `1 m` here, and `1MEG` shows as `1 M`.
 */
export function formatSiValue(value: number, unit = ""): string {
  if (!Number.isFinite(value)) return String(value);
  if (value === 0) return unit ? `0 ${unit}` : "0";

  const magnitude = Math.abs(value);
  const entry = PREFIXES.find(([scale]) => magnitude >= scale) ?? PREFIXES[PREFIXES.length - 1];
  const [scale, prefix] = entry as [number, string];
  const scaled = value / scale;
  // Three significant figures is enough to see a mistake and not so many
  // that the echo becomes noise.
  const text = Number.parseFloat(scaled.toPrecision(3)).toString();
  const tail = `${prefix}${unit}`;
  return tail ? `${text} ${tail}` : text;
}

/**
 * True when `raw` is written in a way whose meaning is commonly mistaken.
 *
 * Only one case so far, and it is the expensive one: a bare `M` or `m`
 * suffix. Both are milli, and `M` is routinely written meaning mega.
 */
export function isAmbiguousSuffix(raw: string): boolean {
  const parsed = parseSpiceNumber(raw);
  if (!parsed || parsed.suffix === "") return false;
  return /^m$/i.test(parsed.suffix) || /^m(?!eg)[a-z]*$/i.test(parsed.suffix);
}

/**
 * Was this text *meant* to be a number?
 *
 * The distinction matters because a parameter may legitimately hold an
 * expression or a parameter reference — `{Rload}`, `Vin*2` — which is not a
 * number and must be kept as written. But `10x` is not an expression; it is
 * a number with a suffix the solver does not know, and storing it as text
 * means a run fails later with something unhelpful instead of the field
 * saying so now.
 *
 * The rule: text that starts like a number was meant to be one.
 */
export function looksNumeric(raw: string): boolean {
  return /^[+-]?(\d|\.\d)/.test(raw.trim());
}

/**
 * What to store for a typed numeric parameter, or null to refuse the edit.
 *
 * - a number the solver can read      -> that number
 * - arithmetic, an expression, a name -> the text, unchanged; the solver evaluates it
 * - anything the solver would refuse  -> null, so the previous value survives
 */
export function paramValueFrom(raw: string): number | string | null {
  // A braced expression or a bare parameter name is the compiler's to resolve (§5.2), and it
  // reaches the netlist only as the number it resolves to, so it is kept as written.
  if (raw.trim().startsWith("{")) return raw;
  const reading = readNetlistScalar(raw);
  switch (reading.kind) {
    // Not `parseSpiceNumber`: that is the number grammar alone, which reads `1k*rbase` as 1000.
    case "number":
      return hasOperator(raw.trim()) ? raw : reading.value;
    case "expression":
      return raw;
    case "refused":
      return null;
  }
}

/**
 * What to store for a parameter that is not a number -- a path, a name, a list -- which is never
 * refused here: its grammar is not the netlist number grammar.
 *
 * A plain number is still stored as one, as it always was. Text holding an operator is kept as
 * written, because the number grammar alone would read `1k*x` as 1000, and a path such as
 * `../capture.csv` is not arithmetic.
 */
export function textParamValueFrom(raw: string): number | string {
  if (hasOperator(raw.trim())) return raw;
  return parseSpiceNumber(raw)?.value ?? raw;
}
