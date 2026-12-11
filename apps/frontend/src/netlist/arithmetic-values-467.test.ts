/**
 * The editor reads a value's arithmetic as general-mna does (#467, general-mna#127).
 *
 * The cases are general-mna's own, from `src/expression.rs`'s
 * `parses_arithmetic_over_numbers_and_symbols` and
 * `refuses_arithmetic_it_cannot_represent_and_says_why`, with the reason each refusal must name.
 * A case added there belongs here too: this file is the editor's half of that test.
 */
import { describe, expect, it } from "vitest";

import { hasOperator, paramValueFrom, readNetlistScalar, textParamValueFrom } from "./spice-number";

describe("readNetlistScalar agrees with general-mna's parse_scalar", () => {
  it.each([
    ["{(1k+1k)/2}", 1000],
    // Divided, not multiplied by a reciprocal: the same bits as the literal.
    ["{6/3}", 2],
    ["{1/3}", 1 / 3],
    ["{-(2)}", -2],
    ["{sqrt(4)}", 2],
    ["{1e-3*2}", 2e-3],
  ])("folds %s to a constant", (raw, value) => {
    expect(readNetlistScalar(raw)).toEqual({ kind: "number", value });
  });

  it.each([
    "{rbase*2}",
    "{rbase+0}",
    "{ 1/FS }",
    "{DUTY*TPER-2*TD}",
    "{sqrt(2)*VAC}",
    "{-rbase}",
    "{2e-3*rbase}",
    "{1k*rbase}",
    "{2m+rbase}",
    "{1meg/rbase}",
    "rbase",
  ])("reads %s as an expression the solver resolves", (raw) => {
    expect(readNetlistScalar(raw)).toEqual({ kind: "expression" });
  });

  it.each([
    ["{a**2}", "exponentiation"],
    ["{a^2}", "exponentiation"],
    ["{pow(a,2)}", "function 'pow'"],
    ["{1/0}", "division by zero"],
    ["{a+}", "ends where a value was expected"],
    ["{(a+b}", "never closed"],
    ["{inf*2}", "'inf' is not a finite number"],
    ["{1e308*10}", "not a finite number"],
    ["{sqrt(-4)}", "sqrt of a negative"],
    ["{a>b}", "unexpected '>'"],
    ["nan", "not a finite number"],
    ["10x", "'10x' is not a finite number"],
  ])("refuses %s, naming %s", (raw, reason) => {
    const reading = readNetlistScalar(raw);
    expect(reading.kind).toBe("refused");
    expect(reading.kind === "refused" && reading.reason).toContain(reason);
  });

  it("does not drop what follows a magnitude suffix", () => {
    // The misread general-mna#127 fixed on both sides: the number grammar alone reads this as
    // 1000 and ignores the rest.
    expect(readNetlistScalar("1k*rbase")).toEqual({ kind: "expression" });
    expect(readNetlistScalar("10kOhm")).toEqual({ kind: "number", value: 10_000 });
  });

  it("tells an operator from a number's own signs", () => {
    expect(hasOperator("-1e-3")).toBe(false);
    expect(hasOperator("2.5E+6")).toBe(false);
    expect(hasOperator("1.e-3")).toBe(false);
    expect(hasOperator("rate-1")).toBe(true);
    expect(hasOperator("a(1)")).toBe(true);
  });

  it("refuses what Rust's float parser refuses, though JavaScript's Number reads it", () => {
    expect(readNetlistScalar("0x10").kind).toBe("refused");
    expect(readNetlistScalar("0b11").kind).toBe("refused");
  });
});

describe("what a numeric field stores", () => {
  it("keeps arithmetic as written, for the solver to evaluate", () => {
    expect(paramValueFrom("1k*rbase")).toBe("1k*rbase");
    expect(paramValueFrom("6/3")).toBe("6/3");
  });

  it("refuses what the solver would refuse, so the stored value survives", () => {
    expect(paramValueFrom("a**2")).toBeNull();
    expect(paramValueFrom("1/0")).toBeNull();
    expect(paramValueFrom("(a+b")).toBeNull();
  });

  it("leaves a braced value to the compiler, which resolves it first", () => {
    // gsim-core resolves `{...}` against the sheet's parameters and writes a number on the
    // card, with its own grammar, which accepts `**`: the netlist never sees this text.
    expect(paramValueFrom("{Rload**2}")).toBe("{Rload**2}");
  });

  it("still stores a plain number as a number", () => {
    expect(paramValueFrom("2.2k")).toBe(2200);
  });
});

describe("what a text field stores", () => {
  it("is never refused, and a path is not arithmetic", () => {
    expect(textParamValueFrom("../captures/run-1.csv")).toBe("../captures/run-1.csv");
    expect(textParamValueFrom("10x")).toBe("10x");
  });

  it("does not read 1k*x as 1000", () => {
    expect(textParamValueFrom("1k*x")).toBe("1k*x");
    expect(textParamValueFrom("10u")).toBe(1e-5);
  });
});
