import { describe, expect, it } from "vitest";

import type { RunEventSummary } from "@gensim/webview-protocol";

import { eventDrawings } from "./event-marks";

/**
 * #357: an `enter`/`leave` pair is one violation with a duration, and a plot
 * that draws it as two marks has said there were two problems.
 */
const event = (over: Partial<RunEventSummary>): RunEventSummary => ({
  rule: "overvoltage",
  target: "DSW",
  severity: "warning",
  time: 0,
  value: 0,
  limit: 0,
  unit: "V",
  detail: "",
  ...over,
});

describe("what a run's events draw (#357)", () => {
  it("pairs an enter with its leave into one band", () => {
    const [drawn, ...rest] = eventDrawings([
      event({ kind: "enter", time: 1e-3, value: 420 }),
      event({ kind: "leave", time: 3e-3, duration: 2e-3 }),
    ]);
    expect(rest).toHaveLength(0);
    expect(drawn.kind).toBe("band");
    expect(drawn).toMatchObject({ from: 1e-3, to: 3e-3, open: false });
  });

  it("keeps two rules on one target apart, and one rule on two targets", () => {
    // Interleaved on purpose: a pairing that matched the nearest `leave`
    // instead of the matching one would close the wrong condition here.
    const drawings = eventDrawings([
      event({ kind: "enter", rule: "overvoltage", target: "DSW", time: 1 }),
      event({ kind: "enter", rule: "overcurrent", target: "DSW", time: 2 }),
      event({ kind: "leave", rule: "overvoltage", target: "DSW", time: 3 }),
      event({ kind: "leave", rule: "overcurrent", target: "DSW", time: 4 }),
    ]);
    expect(drawings).toHaveLength(2);
    expect(drawings[0]).toMatchObject({ kind: "band", rule: "overvoltage", from: 1, to: 3 });
    expect(drawings[1]).toMatchObject({ kind: "band", rule: "overcurrent", from: 2, to: 4 });
  });

  it("draws a violation the run ended inside of as a band to the run's end, and says so", () => {
    // Not "it stopped at its last sample": the condition was still true, and a
    // band that stopped where the data stops would read as a violation that
    // ended on its own.
    const [drawn] = eventDrawings([event({ kind: "enter", time: 2e-3 })], { runEnd: 5e-3 });
    expect(drawn).toMatchObject({ kind: "band", from: 2e-3, to: 5e-3, open: true });
    expect(drawn.label).toMatch(/still true when the run ended/);
  });

  it("draws a leave with no enter as a mark, claiming no duration", () => {
    // The log may be truncated, or the run may have begun in violation. A band
    // back to zero would be a duration nobody measured.
    const [drawn] = eventDrawings([event({ kind: "leave", time: 4e-3 })]);
    expect(drawn).toMatchObject({ kind: "mark", time: 4e-3 });
  });

  it("draws an instant as a mark at its interpolated time", () => {
    const [drawn] = eventDrawings([event({ kind: "instant", time: 7e-6, step: 3 })]);
    expect(drawn).toMatchObject({ kind: "mark", time: 7e-6 });
  });

  it("draws a record whose kind it does not know rather than dropping it", () => {
    // A finding the viewer cannot classify is still a finding.
    const [drawn, ...rest] = eventDrawings([event({ kind: "something-new", time: 1e-6 })]);
    expect(rest).toHaveLength(0);
    expect(drawn).toMatchObject({ kind: "mark", time: 1e-6 });
  });

  it("draws an event with no kind at all, which is every older record", () => {
    expect(eventDrawings([event({ time: 1e-6 })])).toHaveLength(1);
  });

  it("takes the worse of the two edges' severities for a band", () => {
    const [drawn] = eventDrawings([
      event({ kind: "enter", severity: "error", time: 1 }),
      event({ kind: "leave", severity: "info", time: 2 }),
    ]);
    // A violation that was an error on the way in is not an info because it
    // ended quietly.
    expect(drawn.severity).toBe("error");
  });

  it("keeps the engine's order, so two findings at one instant do not shuffle", () => {
    const drawings = eventDrawings([
      event({ rule: "first", kind: "instant", time: 1 }),
      event({ rule: "second", kind: "enter", time: 1 }),
      event({ rule: "third", kind: "instant", time: 1 }),
      event({ rule: "second", kind: "leave", time: 2 }),
    ]);
    expect(drawings.map((d) => d.rule)).toEqual(["first", "second", "third"]);
  });

  it("draws nothing at all for a run that found nothing", () => {
    // #357's last checkbox, from this side: no drawing means no mark, and no
    // mark means nothing on the plot that could be read as a pass.
    expect(eventDrawings([])).toEqual([]);
  });

  it("names the rule, the target and the numbers in a label a person can read", () => {
    const [drawn] = eventDrawings([
      event({
        kind: "instant",
        rule: "dead-time",
        target: "DSW",
        value: 12,
        limit: 50,
        unit: "ns",
        time: 1.5e-6,
      }),
    ]);
    // "1.5µs", not "1.5e-6 s": the same formatter the time axis uses, so the
    // label and the axis under it do not disagree about one number.
    expect(drawn.label).toBe("dead-time on DSW: 12 ns against a limit of 50 ns at 1.5µs");
  });
});
