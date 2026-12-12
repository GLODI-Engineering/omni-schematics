/**
 * #525: how far a running transient has got, from the `--progress` records the solver appends
 * to its event stream while it runs.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { parseEventLogText } from "./event-log";
import { type ProgressPoint, type TailIo, parseProgressLines, tailProgress } from "./run-progress";
import { transientArgs } from "./solver-run";

const progress = (time: number) =>
  JSON.stringify({ record: "progress", step: 1, t_final: 0.005, time });

describe("progress records (#525)", () => {
  afterEach(() => vi.useRealTimers());

  it("reads only progress records out of the stream", () => {
    const text = [
      progress(0.001),
      '{"record":"summary","rule":"r","target":"x"}',
      "not json",
      progress(0.002),
    ].join("\n");
    expect(parseProgressLines(text)).toEqual([
      { time: 0.001, tFinal: 0.005 },
      { time: 0.002, tFinal: 0.005 },
    ]);
  });

  it("follows the file as it grows, keeps a half-written line, and reads once more at stop", () => {
    vi.useFakeTimers();
    let file = "";
    const io: TailIo = {
      readFrom: (_path, offset) => (file === "" ? null : Buffer.from(file.slice(offset))),
    };
    const seen: ProgressPoint[] = [];
    const tail = tailProgress("events.jsonl", (point) => seen.push(point), {
      intervalMs: 500,
      io,
    });

    vi.advanceTimersByTime(500); // no file yet
    file = `${progress(0.001)}\n${progress(0.002).slice(0, 20)}`;
    vi.advanceTimersByTime(500);
    expect(seen.map((p) => p.time)).toEqual([0.001]);

    file = `${progress(0.001)}\n${progress(0.002)}\n${progress(0.005)}\n`;
    tail.stop(); // the record written as the run ends
    expect(seen.map((p) => p.time)).toEqual([0.001, 0.002, 0.005]);
  });

  it("asks the engine for progress only under transient with a stream", () => {
    const base = {
      netlistPath: "n.cir",
      samplesPath: "s",
      eventsPath: "e.jsonl",
      tEnd: 1,
      tStep: 1e-3,
    };
    expect(transientArgs({ ...base, mode: "transient", progress: true })).toContain("--progress");
    expect(transientArgs({ ...base, mode: "transient" })).not.toContain("--progress");
    expect(transientArgs({ ...base, mode: "dc", progress: true })).not.toContain("--progress");
    expect(
      transientArgs({ ...base, eventsPath: undefined, mode: "transient", progress: true }),
    ).not.toContain("--progress");
  });

  it("is not an unreadable line to the event-log reader", () => {
    const warnings: string[] = [];
    const log = parseEventLogText(progress(0.005), { onWarning: (w) => warnings.push(w) });
    expect(log.unreadableLines).toBe(0);
    expect(warnings).toEqual([]);
  });
});
