/**
 * What a C source looks like it wants as `-D` defines (#263).
 *
 * Decision 0009 forbids *deriving* a build from a file's contents; this only ever offers, for
 * the user to accept, which is what `SourcePorts` already does for ports. What is asserted here
 * is the line between "a tunable with a default" and everything else that looks like a macro.
 */
import { describe, expect, it } from "vitest";

import { definesOfferedBy, pairWithParams } from "./code-defines";

const CONTROLLER = `
/* A filter whose constants the sheet owns. */
#include "gsim_cscript.h"

#ifndef K_GAIN
#define K_GAIN 2.0
#endif

#ifndef L_F
#define L_F 220e-6
#endif

/* Decided here, not by the build. */
#define INTERNAL_SCALE 0.5

static double state;

void cscript_output(const double *u, double *y) {
  y[0] = K_GAIN * u[0] * INTERNAL_SCALE;
}
`;

describe("the defines a source offers", () => {
  it("finds the guarded tunables, in the order they appear", () => {
    expect(definesOfferedBy(CONTROLLER)).toEqual(["K_GAIN", "L_F"]);
  });

  it("leaves a bare #define alone, because the file has already decided", () => {
    // A `-D` of the same name is a redefinition the compiler warns about, and the block's
    // constant then depends on which of the two won.
    expect(definesOfferedBy(CONTROLLER)).not.toContain("INTERNAL_SCALE");
  });

  it("is not fooled by an include guard", () => {
    const header = `
#ifndef CTRL_H
#define CTRL_H
void ctrl(void);
#endif
`;
    expect(definesOfferedBy(header)).toEqual([]);
  });

  it("accepts the #if !defined spelling of the same guard", () => {
    const source = `
#if !defined(F_SW)
#define F_SW 250000.0
#endif
`;
    expect(definesOfferedBy(source)).toEqual(["F_SW"]);
  });

  it("skips a function-like macro, which no -D can stand in for", () => {
    const source = `
#ifndef CLAMP
#define CLAMP(x) ((x) > 1 ? 1 : (x))
#endif
`;
    expect(definesOfferedBy(source)).toEqual([]);
  });

  it("ignores a macro name that only appears in a comment", () => {
    // Commented-out code is the case that matters, and it is indistinguishable from the real
    // thing line by line -- the `#ifndef` sits at the start of its line exactly as a live one
    // does, and only the block comment around it says otherwise.
    const source = `
/*
#ifndef GHOST
#define GHOST 1
#endif
*/
// #ifndef ALSO_GHOST
#ifndef REAL
#define REAL 1.0
#endif
`;
    expect(definesOfferedBy(source)).toEqual(["REAL"]);
  });

  it("names a repeated guard once", () => {
    const source = `
#ifndef K
#define K 1.0
#endif
#ifndef K
#define K 2.0
#endif
`;
    expect(definesOfferedBy(source)).toEqual(["K"]);
  });

  it("does not pair a guard with an unrelated #define that follows it", () => {
    const source = `
#ifndef K_GAIN
#define SOMETHING_ELSE 3
#endif
`;
    expect(definesOfferedBy(source)).toEqual([]);
  });
});

describe("pairing a macro with a model parameter", () => {
  const params = [{ name: "L_f" }, { name: "k_gain" }, { name: "R_load" }];

  it("matches across the two worlds' spelling habits", () => {
    // C macros shout and circuit parameters do not; matching exactly would leave the user
    // filling in by hand what the editor can see.
    expect(pairWithParams(["K_GAIN", "L_F"], params)).toEqual([
      { name: "K_GAIN", from: "k_gain" },
      { name: "L_F", from: "L_f" },
    ]);
  });

  it("leaves `from` empty when the sheet has no such parameter", () => {
    // Decision 0009's refusal, arriving at authoring time instead of at Run.
    expect(pairWithParams(["F_SW"], params)).toEqual([{ name: "F_SW", from: "" }]);
  });

  it("never guesses at a parameter that merely looks related", () => {
    expect(pairWithParams(["LOAD"], params)).toEqual([{ name: "LOAD", from: "" }]);
  });

  it("keeps the macro's own spelling for the define's name", () => {
    // The `-D` has to be what the file wrote, whatever the parameter is called.
    expect(pairWithParams(["L_F"], params)[0]?.name).toBe("L_F");
  });

  it("answers for a sheet with no parameters at all", () => {
    expect(pairWithParams(["K_GAIN"], [])).toEqual([{ name: "K_GAIN", from: "" }]);
  });
});
