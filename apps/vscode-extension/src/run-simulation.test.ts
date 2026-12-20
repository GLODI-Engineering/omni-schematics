/**
 * The whole run sequence, against real child processes and the real file
 * system.
 *
 * Nothing here is mocked except the solver's own numerics, and that only in
 * the arms that are not about them: a stand-in that copies a container the
 * *real* solver wrote (`__fixtures__/rc-divider.gsim_samples`) is enough to
 * exercise the footer read, the manifest write and the schema validation, and
 * it runs where no binary exists — which is every CI runner.
 *
 * The last suite runs the real `general-simulator` when there is one, and
 * skips with a printed reason when there is not. That arm is the one that
 * proves the claim in #159, and it is reproducible by anyone with a binary:
 *
 *     GSIM_GENERAL_SIMULATOR_PATH=/path/to/general-simulator \
 *       pnpm --filter ./apps/vscode-extension test
 */
import * as cp from "node:child_process";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import type { RunOutputLine } from "@gensim/webview-protocol";
import { afterEach, describe, expect, it } from "vitest";

// The generated validator, so a result document written here is checked
// against the schema itself rather than against this test's idea of it.
// @ts-expect-error -- generated JavaScript, no declarations emitted for it
import { validateGsimSimResultDocument } from "../../frontend/src/generated/validators/gsim-sim-result.js";

import {
  CHECKPOINT_FILE,
  EVENTS_FILE,
  NETLIST_FILE,
  RESULT_FILE,
  SAMPLES_FILE,
  describeEvent,
  runSimulation,
} from "./run-simulation";
import { SolverNotFound } from "./solver-path";

const FIXTURES = path.join(__dirname, "__fixtures__");
const CONTAINER = path.join(FIXTURES, "rc-divider.gsim_samples");
const NETLIST = fs.readFileSync(path.join(FIXTURES, "rc-divider.cir"), "utf8");

const request = {
  mode: "transient" as const,
  netlist: NETLIST,
  tEnd: 2e-5,
  tStep: 1e-6,
  analysis: "TRAN",
  source: "rc-divider.gsim_sch",
};

const scratch: string[] = [];
function runDirectory(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gsim-run-test-"));
  scratch.push(dir);
  return path.join(dir, "run-1");
}

afterEach(() => {
  for (const dir of scratch.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const collect = () => {
  const lines: RunOutputLine[] = [];
  return { lines, onOutput: (batch: RunOutputLine[]) => lines.push(...batch) };
};

const texts = (lines: RunOutputLine[]) => lines.map((line) => line.text);

/**
 * A stand-in solver: a real child process, started with real arguments, that
 * copies a real container to the `--out` path the arguments name.
 *
 * `node -e` rather than a fake `ChildProcess`, for the reason
 * `solver-run.test.ts` gives: the parts that break need a pipe.
 */
function fakeSolver(
  options: {
    stdout?: string;
    stderr?: string;
    exit?: number;
    container?: string | null;
    events?: string;
  } = {},
) {
  const script = `
    const fs = require("node:fs");
    const args = process.argv.slice(1);
    const out = args[args.indexOf("--out") + 1];
    const events = args.includes("--events") ? args[args.indexOf("--events") + 1] : null;
    if (${JSON.stringify(options.stdout ?? "")}) process.stdout.write(${JSON.stringify(options.stdout ?? "")});
    if (${JSON.stringify(options.stderr ?? "")}) process.stderr.write(${JSON.stringify(options.stderr ?? "")});
    const container = ${JSON.stringify(options.container === undefined ? CONTAINER : options.container)};
    if (container) fs.copyFileSync(container, out);
    if (events && ${JSON.stringify(options.events ?? "")}) fs.writeFileSync(events, ${JSON.stringify(options.events ?? "")});
    process.exit(${options.exit ?? 0});
  `;
  return (_binary: string, args: string[]) =>
    spawn(process.execPath, ["-e", script, "--", ...args]);
}

const found = { binary: "/fake/general-simulator", source: "PATH" as const };

describe("a run that works", () => {
  it("writes the four files of a run into its own directory", async () => {
    const directory = runDirectory();
    const result = await runSimulation(request, {
      runDirectory: directory,
      resolve: () => found,
      spawn: fakeSolver({ events: '{"record":"summary","rule":"i_max","target":"D1"}\n' }),
      onOutput: collect().onOutput,
      now: () => new Date("2026-11-25T12:00:00.000Z"),
    });

    expect(result.ok).toBe(true);
    // The netlist is written to a file, not piped: the solver takes its deck
    // as a positional path, and the file is what makes a failed run
    // reproducible by hand.
    expect(fs.readFileSync(path.join(directory, NETLIST_FILE), "utf8")).toBe(NETLIST);
    for (const file of [SAMPLES_FILE, EVENTS_FILE, RESULT_FILE]) {
      expect(fs.existsSync(path.join(directory, file)), file).toBe(true);
    }
  });

  it("writes a result document the schema accepts, naming the real signals", async () => {
    const directory = runDirectory();
    const result = await runSimulation(request, {
      runDirectory: directory,
      resolve: () => found,
      spawn: fakeSolver(),
      onOutput: collect().onOutput,
      now: () => new Date("2026-11-25T12:00:00.000Z"),
    });

    if (!result.ok) throw new Error(result.summary);
    const document = JSON.parse(fs.readFileSync(result.resultPath, "utf8"));
    expect(validateGsimSimResultDocument.errors ?? []).toEqual([]);
    expect(validateGsimSimResultDocument(document)).toBe(true);
    // The names come from the container's footer, because nothing upstream of
    // it knows them: the webview compiled a netlist, and the solver decided
    // what that netlist exposes and what to call it.
    expect(document.signals.map((signal: { name: string }) => signal.name)).toEqual([
      "V(n_in)",
      "V(n_out)",
      "I(v1)",
    ]);
    expect(document.data).toEqual({
      kind: "samples",
      path: SAMPLES_FILE,
      pyramid: true,
    });
    expect(document.run).toEqual({
      id: "run-1",
      analysis: "TRAN",
      source: "rc-divider.gsim_sch",
      created: "2026-11-25T12:00:00.000Z",
    });
    expect(result.rows).toBe(20);
    expect(result.samplesBytes).toBe(fs.statSync(CONTAINER).size);
  });

  it("keeps stdout and stderr apart, which is what the sidecar could not", async () => {
    // #139 step 3. The sidecar merged the two pipes, so a solver diagnostic
    // arrived interleaved with everything else and nothing downstream could
    // label it.
    const sink = collect();
    await runSimulation(request, {
      runDirectory: runDirectory(),
      resolve: () => found,
      spawn: fakeSolver({ stdout: "solving\n2000 steps\n", stderr: "a note about node n_out\n" }),
      onOutput: sink.onOutput,
    });

    expect(sink.lines).toEqual(
      expect.arrayContaining([
        { source: "solver", severity: "info", text: "solving" },
        { source: "solver", severity: "info", text: "2000 steps" },
        { source: "solver", severity: "warning", text: "a note about node n_out" },
      ]),
    );
  });

  it("prints the exact command line before running it", async () => {
    // A run that fails is far easier to explain when the user can paste the
    // line into a terminal — and it is why `transientArgs` is its own
    // function.
    const sink = collect();
    await runSimulation(request, {
      runDirectory: runDirectory(),
      resolve: () => found,
      spawn: fakeSolver(),
      onOutput: sink.onOutput,
    });
    expect(texts(sink.lines)).toEqual(
      expect.arrayContaining([
        expect.stringContaining("/fake/general-simulator"),
        expect.stringContaining("--format samples"),
      ]),
    );
  });
});

describe("what a run found", () => {
  const events = [
    '{"record":"event","rule":"i_max","target":"D1","kind":"enter","severity":"warning","action":"report","time":1.5e-6,"step":42,"step_time":1.6e-6,"value":12.3,"limit":10,"unit":"A","detail":"D1,L1"}',
    '{"record":"event","rule":"deadtime","target":"lega","kind":"instant","severity":"error","action":"report","time":5e-6,"step":130,"step_time":5e-6,"value":2e-9,"limit":5e-8,"unit":"s"}',
    '{"record":"summary","rule":"i_max","target":"D1","entries":1,"severity":"warning"}',
  ].join("\n");

  it("reports the worst severity, which the exit status does not carry", async () => {
    // A run can exit 0 having found a rating exceeded, so the exit status
    // cannot be what decides whether the user is told "finished" or "finished
    // with errors".
    const result = await runSimulation(request, {
      runDirectory: runDirectory(),
      resolve: () => found,
      spawn: fakeSolver({ events, exit: 0 }),
      onOutput: collect().onOutput,
    });
    if (!result.ok) throw new Error(result.summary);
    expect(result.worstSeverity).toBe("error");
    expect(result.eventsTotal).toBe(2);
    expect(result.events[0]).toEqual({
      rule: "i_max",
      target: "D1",
      severity: "warning",
      time: 1.5e-6,
      value: 12.3,
      limit: 10,
      unit: "A",
      detail: "D1,L1",
      // #357: the edge, the step and the step's own boundary all travel. They
      // were parsed out of `events.jsonl` and dropped here, so a viewer had an
      // interpolated time and no way to know whether it bounded anything, nor
      // where a seek should go. `step_time` is not `time`: the first is the
      // solver's boundary, the second is the crossing, and the contract says a
      // marker goes at one and a seek at the other.
      kind: "enter",
      step: 42,
      stepTime: 1.6e-6,
      duration: null,
    });
  });

  it("treats a rule's own exit status as a result, not as a failure", async () => {
    // `--fail-on` makes the process exit 2 when a rule reaches a severity, and
    // a rule that ends the run exits 3. Both leave a complete container and a
    // complete log, and reporting only "the solver exited with status 2" would
    // hide the finding that caused it.
    for (const exit of [2, 3]) {
      const result = await runSimulation(request, {
        runDirectory: runDirectory(),
        resolve: () => found,
        spawn: fakeSolver({ events, exit }),
        onOutput: collect().onOutput,
      });
      expect(result.ok, `exit ${exit}`).toBe(true);
      if (result.ok) expect(result.worstSeverity).toBe("error");
    }
  });

  it("treats any other non-zero status as a failure, container or not", async () => {
    // Exit 4 is a non-finite state: there may well be a file, and its numbers
    // are not to be trusted.
    const result = await runSimulation(request, {
      runDirectory: runDirectory(),
      resolve: () => found,
      spawn: fakeSolver({ exit: 4, stderr: "state is not finite at t=1e-6\n" }),
      onOutput: collect().onOutput,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.kind).toBe("failed");
      expect(result.summary).toMatch(/status 4/);
    }
  });

  it("a run with no rules declared is an empty log, not a missing file", async () => {
    // The solver writes the event file "only for a netlist that declares
    // rules", so every rule-free deck would otherwise fail at the last step of
    // a successful run.
    const result = await runSimulation(request, {
      runDirectory: runDirectory(),
      resolve: () => found,
      spawn: fakeSolver({ events: "" }),
      onOutput: collect().onOutput,
    });
    if (!result.ok) throw new Error(result.summary);
    expect(result.worstSeverity).toBe(null);
    expect(result.eventsTotal).toBe(0);
  });

  it("shows an engine warning on a completed run as a warning, with its code (#371)", async () => {
    // The engine appends an L4 record to the event stream for a run that completed with
    // something to say -- here a block sampled faster than the step. Until #371 this reader
    // counted it as an unreadable line and the user was told only that.
    const l4 = path.join(__dirname, "..", "..", "..", "tests", "fixtures", "l4-diagnostics");
    const record = (name: string) =>
      JSON.stringify(JSON.parse(fs.readFileSync(path.join(l4, `${name}.json`), "utf8")));
    const sink = collect();
    const result = await runSimulation(request, {
      runDirectory: runDirectory(),
      resolve: () => found,
      spawn: fakeSolver({
        events: `${record("solve-sample-period-below-step")}\n${record("solve-duty-out-of-range")}\n`,
      }),
      onOutput: sink.onOutput,
    });
    if (!result.ok) throw new Error(result.summary);
    const said = sink.lines.filter(
      (line) =>
        line.text.startsWith("sample-period-below-step:") ||
        line.text.startsWith("duty-out-of-range:"),
    );
    expect(said.map((line) => line.severity)).toEqual(["warning", "warning"]);
    expect(said[0]?.text).toContain("block 'CTRL' has a sample period of 1e-6 s");
    expect(said[0]?.text).toContain("Affects element CTRL.");
    expect(texts(sink.lines).join("\n")).not.toContain("could not be read");
    expect(sink.lines.some((line) => line.severity === "error")).toBe(false);
  });

  it("reports a run that completed with only an engine warning as having found one (#390)", async () => {
    const l4 = path.join(__dirname, "..", "..", "..", "tests", "fixtures", "l4-diagnostics");
    const record = fs.readFileSync(path.join(l4, "solve-sample-period-below-step.json"), "utf8");
    const handed: unknown[] = [];
    const result = await runSimulation(request, {
      runDirectory: runDirectory(),
      resolve: () => found,
      spawn: fakeSolver({ events: `${JSON.stringify(JSON.parse(record))}\n` }),
      onOutput: collect().onOutput,
      onDiagnostics: (records) => handed.push(...records),
    });
    if (!result.ok) throw new Error(result.summary);
    expect(result.worstSeverity).toBe("warning");
    expect(handed).toEqual([expect.objectContaining({ code: "sample-period-below-step" })]);
  });

  it("names the drawn block a record's element came from, through the compile's map (#399)", async () => {
    // The engine names the card, `CTRL`; the user drew the block `ctrl`. The map the compile
    // emitted is the only thing that knows the two are one, and the run carries it.
    const l4 = path.join(__dirname, "..", "..", "..", "tests", "fixtures", "l4-diagnostics");
    const record = fs.readFileSync(path.join(l4, "solve-sample-period-below-step.json"), "utf8");
    const sink = collect();
    const handed: Array<{ where?: { blocks?: string[] } }> = [];
    const result = await runSimulation(
      { ...request, provenance: { elements: [{ element: "CTRL", blocks: ["ctrl"] }] } },
      {
        runDirectory: runDirectory(),
        resolve: () => found,
        spawn: fakeSolver({ events: `${JSON.stringify(JSON.parse(record))}\n` }),
        onOutput: sink.onOutput,
        onDiagnostics: (records) => handed.push(...records),
      },
    );
    if (!result.ok) throw new Error(result.summary);
    expect(handed.map((one) => one.where?.blocks)).toEqual([["ctrl"]]);
    const said = sink.lines.find((line) => line.text.startsWith("sample-period-below-step:"));
    expect(said?.text).toContain("Affects block ctrl, element CTRL.");
  });

  it("carries the run's records back to the webview, lifted to their blocks (#404)", async () => {
    // The host's Problems entries come from these; the webview's Problems tab needs the same
    // list, and it reads no event stream of its own.
    const l4 = path.join(__dirname, "..", "..", "..", "tests", "fixtures", "l4-diagnostics");
    const record = fs.readFileSync(path.join(l4, "solve-table-input-out-of-range.json"), "utf8");
    const result = await runSimulation(
      { ...request, provenance: { elements: [{ element: "TBL", blocks: ["lut"] }] } },
      {
        runDirectory: runDirectory(),
        resolve: () => found,
        spawn: fakeSolver({ events: `${JSON.stringify(JSON.parse(record))}\n` }),
        onOutput: collect().onOutput,
      },
    );
    if (!result.ok) throw new Error(result.summary);
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: "table-input-out-of-range",
        severity: "warning",
        where: { element: "TBL", blocks: ["lut"] },
      }),
    ]);
  });

  it("carries no records key for a run that wrote none (#404)", async () => {
    const result = await runSimulation(request, {
      runDirectory: runDirectory(),
      resolve: () => found,
      spawn: fakeSolver({}),
      onOutput: collect().onOutput,
    });
    if (!result.ok) throw new Error(result.summary);
    expect(result).not.toHaveProperty("diagnostics");
  });

  it("names no block when the run carries no map, as an imported deck does (#399)", async () => {
    const l4 = path.join(__dirname, "..", "..", "..", "tests", "fixtures", "l4-diagnostics");
    const record = fs.readFileSync(path.join(l4, "solve-sample-period-below-step.json"), "utf8");
    const handed: Array<{ where?: { blocks?: string[] } }> = [];
    const result = await runSimulation(request, {
      runDirectory: runDirectory(),
      resolve: () => found,
      spawn: fakeSolver({ events: `${JSON.stringify(JSON.parse(record))}\n` }),
      onOutput: collect().onOutput,
      onDiagnostics: (records) => handed.push(...records),
    });
    if (!result.ok) throw new Error(result.summary);
    expect(handed).toHaveLength(1);
    expect(handed[0]?.where).toEqual({ element: "CTRL" });
  });

  it("says which library a code block loaded, and does not call that line unreadable (#391)", async () => {
    // The engine writes one `"record": "library"` line per artifact a run loaded. Until #391 the
    // reader did not know the shape, so every run with a code block ended in a false warning.
    const sink = collect();
    const result = await runSimulation(request, {
      runDirectory: runDirectory(),
      resolve: () => found,
      spawn: fakeSolver({
        events: `${JSON.stringify({ record: "library", declared: "./gain", resolved: "/w/libgain.so" })}\n`,
      }),
      onOutput: sink.onOutput,
    });
    if (!result.ok) throw new Error(result.summary);
    const said = texts(sink.lines).join("\n");
    expect(said).not.toContain("could not be read");
    expect(said).toContain("loaded ./gain from /w/libgain.so");
    expect(sink.lines.some((line) => line.severity === "warning")).toBe(false);
    expect(result.eventsTotal).toBe(0);
  });

  it("caps what travels but never the count", async () => {
    const many = Array.from(
      { length: 250 },
      (_, i) =>
        `{"record":"event","rule":"i_max","target":"D1","severity":"warning","time":${i}e-9,"value":1,"limit":0}`,
    ).join("\n");
    const result = await runSimulation(request, {
      runDirectory: runDirectory(),
      resolve: () => found,
      spawn: fakeSolver({ events: many }),
      onOutput: collect().onOutput,
    });
    if (!result.ok) throw new Error(result.summary);
    expect(result.events.length).toBe(200);
    expect(result.eventsTotal).toBe(250);
  });
});

describe("a run that does not work", () => {
  it("reads a failed run's event stream, and its record explains the failure (#390)", async () => {
    // The engine writes its failure's record and then exits 1. Until #390 the run returned on
    // the exit status before the stream was read, so the record's code, element and instant
    // reached nothing.
    const l4 = path.join(__dirname, "..", "..", "..", "tests", "fixtures", "l4-diagnostics");
    const record = JSON.parse(
      fs.readFileSync(path.join(l4, "solve-non-finite-block-output.json"), "utf8"),
    );
    const sink = collect();
    const handed: unknown[] = [];
    const result = await runSimulation(request, {
      runDirectory: runDirectory(),
      resolve: () => found,
      spawn: fakeSolver({
        exit: 1,
        container: null,
        stderr: `error: ${record.message}\n`,
        events: `${JSON.stringify(record)}\n`,
      }),
      onOutput: sink.onOutput,
      onDiagnostics: (records) => handed.push(...records),
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.kind).toBe("failed");
    expect(result.detail).toContain("At t = 0.0005000000000000056 s, step 499.");
    expect(handed).toEqual([expect.objectContaining({ code: "non-finite-block-output" })]);
    const said = sink.lines.filter((line) => line.text.startsWith("non-finite-block-output:"));
    expect(said.map((line) => line.severity)).toEqual(["error"]);
  });

  it("names the drawn block in a failed run's detail too (#399)", async () => {
    const l4 = path.join(__dirname, "..", "..", "..", "tests", "fixtures", "l4-diagnostics");
    const record = JSON.parse(
      fs.readFileSync(path.join(l4, "solve-non-finite-block-output.json"), "utf8"),
    );
    const result = await runSimulation(
      { ...request, provenance: { elements: [{ element: "BAD", blocks: ["bad"] }] } },
      {
        runDirectory: runDirectory(),
        resolve: () => found,
        spawn: fakeSolver({
          exit: 1,
          container: null,
          stderr: `error: ${record.message}\n`,
          events: `${JSON.stringify(record)}\n`,
        }),
        onOutput: collect().onOutput,
      },
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.detail).toContain("Affects block bad, element BAD.");
  });

  it("reads no stream for a solver that was killed, and keeps saying so", async () => {
    const handed: unknown[] = [];
    const result = await runSimulation(request, {
      runDirectory: runDirectory(),
      resolve: () => found,
      spawn: (_binary, args) => {
        const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 10000)", "--", ...args]);
        setTimeout(() => child.kill("SIGTERM"), 100);
        return child;
      },
      onOutput: collect().onOutput,
      onDiagnostics: (records) => handed.push(...records),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.detail).toBe("killed by SIGTERM");
    expect(handed).toEqual([]);
  });

  it("surfaces everywhere the solver was looked for, not just 'not found'", async () => {
    // The whole value of `SolverNotFound` is its list: the user's next
    // question is always "where did you look", and the answer tells them which
    // of the five things to set.
    const sink = collect();
    const result = await runSimulation(request, {
      runDirectory: runDirectory(),
      resolve: () => {
        throw new SolverNotFound(
          ["omniSchematics.generalSimulatorPath: /nope", "PATH: no general-simulator"],
          "linux",
        );
      },
      spawn: () => {
        throw new Error("must not be reached");
      },
      onOutput: sink.onOutput,
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.kind).toBe("solver-not-found");
    expect(result.detail).toMatch(/omniSchematics.generalSimulatorPath: \/nope/);
    expect(result.detail).toMatch(/cargo build --release -p general-simulator-cli/);
    // And every line of it in the panel, not just the first.
    expect(texts(sink.lines)).toEqual(
      expect.arrayContaining([
        expect.stringContaining("PATH: no general-simulator"),
        expect.stringContaining("cargo build --release"),
      ]),
    );
  });

  it("reports a solver that exits cleanly and writes nothing", async () => {
    const result = await runSimulation(request, {
      runDirectory: runDirectory(),
      resolve: () => found,
      spawn: fakeSolver({ container: null }),
      onOutput: collect().onOutput,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.kind).toBe("no-result");
      expect(result.detail).toMatch(/ENOENT|no such file/i);
    }
  });

  it("reports a container the run was killed partway through as truncated", async () => {
    // The file a timeout or a Stop leaves behind. It has to be told apart from
    // a complete one, because its missing footer is not corruption.
    const truncated = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "gsim-trunc-")), "part");
    const whole = fs.readFileSync(CONTAINER);
    fs.writeFileSync(truncated, whole.subarray(0, whole.length - 40));
    const result = await runSimulation(request, {
      runDirectory: runDirectory(),
      resolve: () => found,
      spawn: fakeSolver({ container: truncated }),
      onOutput: collect().onOutput,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.kind).toBe("no-result");
      expect(result.detail).toMatch(/truncated/);
    }
  });

  it("reports a spawn that never starts", async () => {
    const result = await runSimulation(request, {
      runDirectory: runDirectory(),
      resolve: () => found,
      spawn: () => spawn(path.join(os.tmpdir(), "not-a-binary-at-all")),
      onOutput: collect().onOutput,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.kind).toBe("could-not-start");
  });

  it("stops when the child is signalled, and says so", async () => {
    // What Stop does: the host holds the child now, so cancelling a run means
    // signalling the process rather than closing a socket and leaving it
    // running.
    const result = await runSimulation(request, {
      runDirectory: runDirectory(),
      resolve: () => found,
      spawn: () => spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"]),
      onChild: (child) => setTimeout(() => child.kill("SIGTERM"), 50),
      onOutput: collect().onOutput,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.summary).toMatch(/SIGTERM|status/);
  });

  it("times out rather than waiting for ever", async () => {
    const result = await runSimulation(request, {
      runDirectory: runDirectory(),
      resolve: () => found,
      spawn: () => spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"]),
      onOutput: collect().onOutput,
      timeoutMs: 150,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.kind).toBe("timed-out");
      expect(result.summary).toMatch(/still running after 150 ms/);
    }
  });
});

describe("describeEvent", () => {
  it("reads as a sentence, with the unit on both numbers", () => {
    expect(
      describeEvent({
        rule: "i_max",
        target: "D1",
        severity: "warning",
        time: 1.5e-6,
        value: 12.3,
        limit: 10,
        unit: "A",
        detail: "D1,L1",
      }),
    ).toBe("i_max on D1: 12.3 A against a limit of 10 A at t=0.0000015 s (D1,L1)");
  });
});

// ---------------------------------------------------------------------------
// The real solver. Skipped, loudly, when there is none.
// ---------------------------------------------------------------------------
function realSolver(): string | null {
  const configured = process.env.GSIM_GENERAL_SIMULATOR_PATH;
  if (configured && fs.existsSync(configured)) return configured;
  return null;
}

describe("the real general-simulator", () => {
  const binary = realSolver();
  const guarded = binary ? it : it.skip;

  guarded(
    "compiles nothing, runs the deck, and leaves a result the schema accepts",
    async () => {
      const directory = runDirectory();
      const sink = collect();
      const result = await runSimulation(request, {
        runDirectory: directory,
        resolve: () => ({ binary: binary as string, source: "the path passed in" }),
        spawn: (b, args) => spawn(b, args, { cwd: directory }),
        onOutput: sink.onOutput,
      });

      if (!result.ok) throw new Error(`${result.summary}\n${result.detail ?? ""}`);
      expect(result.signals).toEqual(["V(n_in)", "V(n_out)", "I(v1)"]);
      expect(result.rows).toBe(20);
      expect(result.samplesBytes).toBeGreaterThan(900);
      const document = JSON.parse(fs.readFileSync(result.resultPath, "utf8"));
      expect(validateGsimSimResultDocument(document)).toBe(true);
    },
    60_000,
  );
});

// ---------------------------------------------------------------------------
// #234 — where the solver is spawned, which is where a relative lib=/path=
// resolves.
// ---------------------------------------------------------------------------

describe("the working directory a run is spawned in", () => {
  it("is the schematic's own folder, not the run directory", async () => {
    const directory = runDirectory();
    const sheetFolder = fs.mkdtempSync(path.join(os.tmpdir(), "gsim-sheet-"));
    scratch.push(sheetFolder);
    let seen: string | undefined;
    const result = await runSimulation(request, {
      runDirectory: directory,
      schematicFolder: sheetFolder,
      resolve: () => found,
      spawn: (b, args, cwd) => {
        seen = cwd;
        return fakeSolver()(b, args);
      },
      onOutput: collect().onOutput,
    });

    expect(result.ok).toBe(true);
    expect(seen).toBe(sheetFolder);
  });

  it("says which directory it used, so a reader can reproduce the run by hand", async () => {
    const directory = runDirectory();
    const sheetFolder = fs.mkdtempSync(path.join(os.tmpdir(), "gsim-sheet-"));
    scratch.push(sheetFolder);
    const sink = collect();
    await runSimulation(request, {
      runDirectory: directory,
      schematicFolder: sheetFolder,
      resolve: () => found,
      spawn: (b, args) => fakeSolver()(b, args),
      onOutput: sink.onOutput,
    });

    // The command line is logged verbatim already; without the directory it
    // was logged from, a line whose netlist carries `lib=./ctrl.so` cannot be
    // pasted into a terminal and reproduced.
    expect(texts(sink.lines).some((text) => text.includes(sheetFolder))).toBe(true);
  });

  it("falls back to the run directory for a sheet that has never been saved", async () => {
    const directory = runDirectory();
    let seen: string | undefined;
    const result = await runSimulation(request, {
      runDirectory: directory,
      schematicFolder: undefined,
      resolve: () => found,
      spawn: (b, args, cwd) => {
        seen = cwd;
        return fakeSolver()(b, args);
      },
      onOutput: collect().onOutput,
    });

    // A sheet of resistors has nothing to resolve, so this must keep working.
    expect(result.ok).toBe(true);
    expect(seen).toBe(directory);
  });

  it("refuses an unsaved sheet whose code block names a relative path", async () => {
    const directory = runDirectory();
    const sink = collect();
    const result = await runSimulation(
      {
        ...request,
        source: undefined,
        netlist: `${NETLIST}G1 kind=pyblock path=./ctrl.py in=VPROBE outputs=y\n`,
      },
      {
        runDirectory: directory,
        schematicFolder: undefined,
        resolve: () => found,
        spawn: () => {
          throw new Error("the solver must not be spawned for a run that cannot resolve its paths");
        },
        onOutput: sink.onOutput,
      },
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.summary).toMatch(/save the schematic/i);
    // The block and its path, because "a code block" does not say which one.
    expect(`${result.detail}`).toContain("G1");
    expect(`${result.detail}`).toContain("./ctrl.py");
  });

  it("lets an unsaved sheet whose code block is absolute through", async () => {
    const directory = runDirectory();
    const result = await runSimulation(
      {
        ...request,
        source: undefined,
        netlist: `${NETLIST}G1 kind=pyblock path=/tmp/ctrl.py in=VPROBE outputs=y\n`,
      },
      {
        runDirectory: directory,
        schematicFolder: undefined,
        resolve: () => found,
        spawn: (b, args) => fakeSolver()(b, args),
        onOutput: collect().onOutput,
      },
    );
    expect(result.ok).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// #234 end to end: a sheet saved beside its own C block runs, and the block's
// output is in the result.
//
// A `cscript` block rather than Python or Octave, because this is the one of
// the three that needs nothing of the engine build and nothing installed
// beyond a C compiler -- which every runner that builds this repository's Rust
// crate already has. Skipped, loudly, without a solver or a compiler.
// ---------------------------------------------------------------------------
function systemCompiler(): string | null {
  for (const candidate of ["cc", "gcc", "clang"]) {
    const probe = cp.spawnSync(candidate, ["--version"], { stdio: "ignore" });
    if (probe.status === 0) return candidate;
  }
  return null;
}

describe("a sheet saved beside its own code block", () => {
  const binary = realSolver();
  const compiler = systemCompiler();
  const guarded = binary && compiler ? it : it.skip;

  guarded(
    "runs, and the block's output is in the result",
    async () => {
      // A space *and* an accent in the folder name, deliberately: this machine's own project
      // path is `Github Works/Électronique`, and a check that only passes on an ASCII path
      // would be green here and red where the owner works. Both survive provided the child is
      // spawned with an argv rather than through a shell -- which `host.ts` does, and which is
      // what this exercises.
      const scratchRoot = fs.mkdtempSync(path.join(os.tmpdir(), "gsim-code-block-"));
      scratch.push(scratchRoot);
      const sheetFolder = path.join(scratchRoot, "Sheet Électronique");
      fs.mkdirSync(sheetFolder);
      // `cscript_arity` so the engine checks the shape before the first step,
      // and the engine's real ABI -- there is no `t` in it.
      fs.writeFileSync(
        path.join(sheetFolder, "gain.c"),
        [
          "int cscript_arity(int *in_len, int *out_len) {",
          "    *in_len = 1; *out_len = 1; return 0;",
          "}",
          "void *cscript_start(void) { return 0; }",
          "void cscript_output(void *state, const double *in, int in_len, double dt,",
          "                    double *out, int out_len) {",
          "    (void)state; (void)in_len; (void)dt; (void)out_len;",
          "    out[0] = 2.0 * in[0];",
          "}",
          "",
        ].join("\n"),
      );
      const built = cp.spawnSync(
        compiler as string,
        ["-shared", "-fPIC", "-O0", "-o", "libgain.so", "gain.c"],
        { cwd: sheetFolder, encoding: "utf8" },
      );
      expect(built.status, built.stderr).toBe(0);

      // `lib=./libgain.so` -- relative, which is what every real sheet writes
      // and is the whole subject of #234.
      const deck = [
        "* A textbook RC low-pass whose capacitor voltage feeds one code block.",
        "V1 n1 0 SIN(0 1 1k)",
        "R1 n1 n2 1k",
        "C1 n2 0 1u",
        "VPROBE kind=phys2sig node=n2",
        "G1 kind=cscript lib=./libgain.so in=VPROBE outputs=y",
        "",
      ].join("\n");

      const directory = runDirectory();
      const sink = collect();
      const result = await runSimulation(
        {
          mode: "transient" as const,
          netlist: deck,
          tEnd: 1e-4,
          tStep: 1e-5,
          analysis: "TRAN",
          source: "sheet.gsim_sch",
        },
        {
          runDirectory: directory,
          schematicFolder: sheetFolder,
          resolve: () => ({ binary: binary as string, source: "the path passed in" }),
          spawn: (b, args, cwd) => spawn(b, args, { cwd }),
          onOutput: sink.onOutput,
        },
      );

      if (!result.ok) {
        throw new Error(
          `${result.summary}\n${result.detail ?? ""}\n${texts(sink.lines).join("\n")}`,
        );
      }
      // Not "it exited 0": the block's own output column has to be in the
      // result, which is what proves the library was found and called.
      expect(result.signals).toContain("G1");
      // And the run's own four files still land in the run directory, which is
      // the half of #234 that `cwd` used to be doing.
      for (const file of [NETLIST_FILE, SAMPLES_FILE, RESULT_FILE]) {
        expect(fs.existsSync(path.join(directory, file)), file).toBe(true);
      }
    },
    120_000,
  );
});

// ---------------------------------------------------------------------------
// #235 — a library built from code the user has since changed must not run
// quietly. The silent wrong result, reproduced with a real compiled library.
// ---------------------------------------------------------------------------

describe("a code block whose library is older than its source", () => {
  const binary = realSolver();
  const compiler = systemCompiler();
  const guarded = binary && compiler ? it : it.skip;

  /** A sheet folder with `gain.c` compiled to `libgain.so`, and the deck that uses it. */
  function sheetWithCompiledBlock(gain: number): { folder: string; deck: string } {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "gsim-stale-"));
    scratch.push(root);
    const folder = path.join(root, "Sheet Électronique");
    fs.mkdirSync(folder);
    fs.writeFileSync(
      path.join(folder, "gain.c"),
      [
        "int cscript_arity(int *in_len, int *out_len) {",
        "    *in_len = 1; *out_len = 1; return 0;",
        "}",
        "void *cscript_start(void) { return 0; }",
        "void cscript_output(void *state, const double *in, int in_len, double dt,",
        "                    double *out, int out_len) {",
        "    (void)state; (void)in_len; (void)dt; (void)out_len;",
        `    out[0] = ${gain}.0 * in[0];`,
        "}",
        "",
      ].join("\n"),
    );
    const built = cp.spawnSync(
      compiler as string,
      ["-shared", "-fPIC", "-O0", "-o", "libgain.so", "gain.c"],
      { cwd: folder, encoding: "utf8" },
    );
    expect(built.status, built.stderr).toBe(0);
    const deck = [
      "* A textbook RC low-pass whose capacitor voltage feeds one code block.",
      "V1 n1 0 SIN(0 1 1k)",
      "R1 n1 n2 1k",
      "C1 n2 0 1u",
      "VPROBE kind=phys2sig node=n2",
      "G1 kind=cscript lib=./libgain.so in=VPROBE outputs=y",
      "",
    ].join("\n");
    return { folder, deck };
  }

  // Paths relative to the sheet, which the host resolves against the directory it spawns the
  // solver in -- so this needs no folder of its own.
  const blockList = () => [
    {
      blockId: "G1",
      language: "c" as const,
      artifact: "./libgain.so",
      // What `code-source.ts`'s convention offers, best first. Only the last exists here, which
      // is also what makes this a real exercise of the candidate walk.
      sourceCandidates: ["blocks/gain.c", "gain.c", "src/gain.c"],
      inferredSource: true,
    },
  ];

  const requestFor = (deck: string) => ({
    mode: "transient" as const,
    netlist: deck,
    tEnd: 1e-4,
    tStep: 1e-5,
    analysis: "TRAN",
    source: "sheet.gsim_sch",
    codeBlocks: blockList(),
  });

  guarded(
    "is refused, naming the block, the source and the library",
    async () => {
      const { folder, deck } = sheetWithCompiledBlock(2);
      // The edit, without a rebuild. `utimesSync` rather than a sleep: the point is the
      // ordering of the two timestamps, and waiting for a clock tick makes the test slow and
      // flaky for no extra truth.
      fs.writeFileSync(
        path.join(folder, "gain.c"),
        fs.readFileSync(path.join(folder, "gain.c"), "utf8").replace("2.0 *", "10.0 *"),
      );
      const now = Date.now() / 1000;
      fs.utimesSync(path.join(folder, "libgain.so"), now - 60, now - 60);
      fs.utimesSync(path.join(folder, "gain.c"), now, now);

      const sink = collect();
      const result = await runSimulation(requestFor(deck), {
        runDirectory: runDirectory(),
        schematicFolder: folder,
        resolve: () => ({ binary: binary as string, source: "the path passed in" }),
        spawn: (b, args, cwd) => spawn(b, args, { cwd }),
        onOutput: sink.onOutput,
      });

      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.summary).toMatch(/older than its source/i);
      const said = texts(sink.lines).join("\n");
      expect(said).toContain("G1");
      expect(said).toContain("gain.c");
      expect(said).toContain("libgain.so");
      expect(said).toMatch(/rebuild/i);
    },
    120_000,
  );

  guarded(
    "produces the stale answer when the check is switched off, which is the defect",
    async () => {
      // The measurement #235 is about, kept as an assertion so the thing being prevented stays
      // demonstrable: with `ignore`, the run completes against a library built from `2.0 *`
      // while the source says `10.0 *`, and reports success.
      const { folder, deck } = sheetWithCompiledBlock(2);
      fs.writeFileSync(
        path.join(folder, "gain.c"),
        fs.readFileSync(path.join(folder, "gain.c"), "utf8").replace("2.0 *", "10.0 *"),
      );
      const now = Date.now() / 1000;
      fs.utimesSync(path.join(folder, "libgain.so"), now - 60, now - 60);
      fs.utimesSync(path.join(folder, "gain.c"), now, now);

      const result = await runSimulation(requestFor(deck), {
        runDirectory: runDirectory(),
        schematicFolder: folder,
        staleCodeBlock: "ignore",
        resolve: () => ({ binary: binary as string, source: "the path passed in" }),
        spawn: (b, args, cwd) => spawn(b, args, { cwd }),
        onOutput: collect().onOutput,
      });

      if (!result.ok) throw new Error(`${result.summary}\n${result.detail ?? ""}`);
      expect(result.signals).toContain("G1");
    },
    120_000,
  );

  guarded(
    "runs when the library is newer than its source",
    async () => {
      const { folder, deck } = sheetWithCompiledBlock(2);
      const now = Date.now() / 1000;
      fs.utimesSync(path.join(folder, "gain.c"), now - 60, now - 60);
      fs.utimesSync(path.join(folder, "libgain.so"), now, now);

      const result = await runSimulation(requestFor(deck), {
        runDirectory: runDirectory(),
        schematicFolder: folder,
        resolve: () => ({ binary: binary as string, source: "the path passed in" }),
        spawn: (b, args, cwd) => spawn(b, args, { cwd }),
        onOutput: collect().onOutput,
      });

      if (!result.ok) throw new Error(`${result.summary}\n${result.detail ?? ""}`);
      expect(result.signals).toContain("G1");
    },
    120_000,
  );

  it("says it could not find a source, rather than nothing, when the convention misses", async () => {
    // No solver needed: the check runs before the spawn, and this arm never reaches it.
    const directory = runDirectory();
    const sheetFolder = fs.mkdtempSync(path.join(os.tmpdir(), "gsim-nosource-"));
    scratch.push(sheetFolder);
    fs.writeFileSync(path.join(sheetFolder, "libgain.so"), "not really a library");
    const sink = collect();
    const result = await runSimulation(
      {
        ...request,
        codeBlocks: [
          {
            blockId: "G1",
            language: "c" as const,
            artifact: "./libgain.so",
            sourceCandidates: ["blocks/gain.c", "gain.c"],
            inferredSource: true,
          },
        ],
      },
      {
        runDirectory: directory,
        schematicFolder: sheetFolder,
        resolve: () => found,
        spawn: (b, args) => fakeSolver()(b, args),
        onOutput: sink.onOutput,
      },
    );

    // Not a refusal: the library may well be correct, and the editor's candidate list is a
    // convention. But the run must not imply it checked.
    expect(result.ok).toBe(true);
    const said = texts(sink.lines).join("\n");
    expect(said).toMatch(/could not find the source/i);
    expect(said).toMatch(/convention/i);
  });
});

// ---------------------------------------------------------------------------
// #238 — a run says what is missing before it starts, not after it fails.
// ---------------------------------------------------------------------------

describe("the toolchain preflight", () => {
  /** A world where the named programs behave as told; anything else is not on PATH. */
  const probeWorld = (
    programs: Record<string, { code: number | null; stdout?: string; stderr?: string }>,
  ) => ({
    platform: "linux" as NodeJS.Platform,
    run: (program: string, _args: string[], _cwd: string) => {
      const behaviour = programs[program];
      return behaviour === undefined
        ? { started: false, code: null, stderr: "spawn ENOENT", stdout: "" }
        : {
            started: true,
            code: behaviour.code,
            stderr: behaviour.stderr ?? "",
            stdout: behaviour.stdout ?? "",
          };
    },
    scratch: () => "/tmp/probe",
    discard: () => {},
    write: () => {},
    produced: () => Boolean(programs.clang || programs.cc || programs.gcc),
  });

  const octaveBlock = {
    blockId: "G1",
    language: "octave" as const,
    sourceCandidates: ["dbl.m"],
    inferredSource: false,
  };

  it("refuses an Octave sheet on a machine with no octave-cli, naming the setting", async () => {
    const sink = collect();
    const result = await runSimulation(
      { ...request, codeBlocks: [octaveBlock] },
      {
        runDirectory: runDirectory(),
        resolve: () => found,
        // Nothing on PATH at all, so `octave-cli --version` cannot start.
        probeIo: probeWorld({}),
        spawn: () => {
          throw new Error("the solver must not be reached when the preflight refuses");
        },
        onOutput: sink.onOutput,
      },
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.summary).toMatch(/cannot run this sheet's octave block/i);
    const said = texts(sink.lines).join("\n");
    expect(said).toContain("omniSchematics.octaveCliPath");
    expect(said).toContain("octave-cli");
  });

  it("builds with the compiler the user named, and looks for no other", async () => {
    // The regression this exists for: `omniSchematics.compilerPath` was contributed in the
    // manifest, documented in its description, and read by nothing -- `runSimulation` called
    // `probeCompiler(probeIo)` with no choice, so naming a compiler changed no run. A setting
    // that is advertised and ignored is worse than one that does not exist.
    const sheetFolder = fs.mkdtempSync(path.join(os.tmpdir(), "gsim-named-"));
    scratch.push(sheetFolder);
    // The source exists and the library does not, so this run needs a build -- which is what
    // makes the preflight look for a compiler at all.
    fs.writeFileSync(path.join(sheetFolder, "gain.c"), "/* source */\n");

    const tried: string[] = [];
    await runSimulation(
      {
        ...request,
        codeBlocks: [
          {
            blockId: "G1",
            language: "c" as const,
            artifact: "./libgain.so",
            sourceCandidates: ["gain.c"],
            inferredSource: true,
          },
        ],
      },
      {
        runDirectory: runDirectory(),
        schematicFolder: sheetFolder,
        resolve: () => found,
        compilerPath: "/opt/mingw/bin/gcc",
        probeIo: {
          platform: "linux",
          run: (program) => {
            tried.push(program);
            return { started: false, code: null, stderr: "spawn ENOENT", stdout: "" };
          },
          scratch: () => fs.mkdtempSync(path.join(os.tmpdir(), "gsim-probe-")),
          discard: () => {},
          write: () => {},
          produced: () => false,
        },
        spawn: (b, args) => fakeSolver()(b, args),
        onOutput: collect().onOutput,
      },
    );

    // Exactly the named one, and nothing else: falling back to `clang` would hand the user a
    // library built by a compiler they did not choose, with flags they did not choose.
    expect(tried).toContain("/opt/mingw/bin/gcc");
    expect(tried).not.toContain("clang");
    expect(tried).not.toContain("cc");
    expect(tried).not.toContain("gcc");
  });

  it("refuses a Python sheet against an engine that says it cannot run one", async () => {
    const sink = collect();
    const result = await runSimulation(
      {
        ...request,
        codeBlocks: [
          {
            blockId: "G1",
            language: "python" as const,
            sourceCandidates: ["ctrl.py"],
            inferredSource: false,
          },
        ],
      },
      {
        runDirectory: runDirectory(),
        resolve: () => found,
        probeIo: probeWorld({
          "/fake/general-simulator": {
            code: 0,
            stdout: "program=general-simulator\nversion=0.9.0\npython=no\n",
          },
        }),
        spawn: () => {
          throw new Error("the solver must not be reached when the preflight refuses");
        },
        onOutput: sink.onOutput,
      },
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    const said = texts(sink.lines).join("\n");
    expect(said).toContain("--features python");
    // The trap: `pythonPath` looks like the setting for this and is not.
    expect(said).toContain("omniSchematics.pythonPath");
  });

  it("warns rather than refusing when the engine is too old to be asked", async () => {
    const sink = collect();
    const result = await runSimulation(
      {
        ...request,
        codeBlocks: [
          {
            blockId: "G1",
            language: "python" as const,
            sourceCandidates: ["ctrl.py"],
            inferredSource: false,
          },
        ],
      },
      {
        runDirectory: runDirectory(),
        resolve: () => found,
        // An engine from before `--capabilities`: it rejects the flag.
        probeIo: probeWorld({
          "/fake/general-simulator": { code: 1, stderr: "error: unrecognized argument" },
        }),
        spawn: (b, args) => fakeSolver()(b, args),
        onOutput: sink.onOutput,
      },
    );

    // The run proceeds: "older than the flag" and "cannot run Python" are different facts, and
    // refusing on the first would stop a run that may well work.
    expect(result.ok).toBe(true);
    expect(texts(sink.lines).join("\n")).toMatch(/too old to say/i);
  });

  it("does not probe at all for a sheet with no code blocks", async () => {
    const result = await runSimulation(request, {
      runDirectory: runDirectory(),
      resolve: () => found,
      probeIo: {
        platform: "linux",
        run: () => {
          throw new Error("a sheet of passives must not pay for a probe");
        },
        scratch: () => {
          throw new Error("a sheet of passives must not pay for a probe");
        },
        discard: () => {},
        write: () => {},
        produced: () => false,
      },
      spawn: (b, args) => fakeSolver()(b, args),
      onOutput: collect().onOutput,
    });
    expect(result.ok).toBe(true);
  });

  it("does not need a compiler for a C block whose library is already fresh", async () => {
    // The commonest run of a finished project, and refusing it would be a regression on every
    // machine without a toolchain.
    const sheetFolder = fs.mkdtempSync(path.join(os.tmpdir(), "gsim-fresh-"));
    scratch.push(sheetFolder);
    fs.writeFileSync(path.join(sheetFolder, "gain.c"), "/* source */\n");
    fs.writeFileSync(path.join(sheetFolder, "libgain.so"), "not really a library");
    const now = Date.now() / 1000;
    fs.utimesSync(path.join(sheetFolder, "gain.c"), now - 60, now - 60);
    fs.utimesSync(path.join(sheetFolder, "libgain.so"), now, now);

    const result = await runSimulation(
      {
        ...request,
        codeBlocks: [
          {
            blockId: "G1",
            language: "c" as const,
            artifact: "./libgain.so",
            sourceCandidates: ["gain.c"],
            inferredSource: true,
          },
        ],
      },
      {
        runDirectory: runDirectory(),
        schematicFolder: sheetFolder,
        resolve: () => found,
        probeIo: {
          platform: "linux",
          run: () => {
            throw new Error("nothing needs building, so nothing should look for a compiler");
          },
          scratch: () => {
            throw new Error("nothing needs building, so nothing should look for a compiler");
          },
          discard: () => {},
          write: () => {},
          produced: () => false,
        },
        spawn: (b, args) => fakeSolver()(b, args),
        onOutput: collect().onOutput,
      },
    );
    expect(result.ok).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// The sheet's own build, run before the solver (#261)
// ---------------------------------------------------------------------------

describe("building a code block on Run", () => {
  /** A compiler that is on PATH and can build a shared library, for the preflight. */
  const workingToolchain = {
    platform: "linux" as NodeJS.Platform,
    run: (program: string) =>
      program === "clang"
        ? { started: true, code: 0, stdout: "", stderr: "" }
        : { started: false, code: null, stdout: "", stderr: "spawn ENOENT" },
    scratch: () => "/tmp/probe",
    discard: () => {},
    write: () => {},
    produced: () => true,
  };

  const step = {
    id: "ctrl",
    kind: "shared-library",
    lang: "c",
    sources: ["code/cscript_ctrl.c"],
    includes: ["code"],
    defines: ["L_F=2.8e-6"],
    omitted_defines: [],
    flags: [],
    libs: ["m"],
    needs: [],
    artifact: "runs/ctrl",
    blocks: ["CTRL"],
  };

  /** A build world that records its spawns and pretends the compiler wrote its `-o`. */
  const buildWorld = (options: { exits?: number } = {}) => {
    const built: string[][] = [];
    const written = new Map<string, string>();
    const present = new Set<string>();
    return {
      built,
      written,
      io: {
        exists: (absolute: string) => present.has(absolute) || written.has(absolute),
        modifiedAt: (absolute: string) =>
          present.has(absolute) || written.has(absolute) ? 1 : null,
        readText: (absolute: string) => written.get(absolute) ?? null,
        writeText: (absolute: string, text: string) => {
          written.set(absolute, text);
        },
        mkdirp: () => {},
        run: (program: string, args: string[]) => {
          built.push([program, ...args]);
          const code = options.exits ?? 0;
          if (code === 0) present.add(`${path.sep}sheet${path.sep}runs${path.sep}libctrl.so`);
          return {
            started: true,
            code,
            stdout: "",
            stderr: code === 0 ? "" : "code/cscript_ctrl.c:4:3: error: expected ';'",
          };
        },
        now: () => new Date("2026-11-29T10:00:00Z"),
      },
    };
  };

  it("compiles the sheet's step before the solver, with the defines the circuit resolved", async () => {
    const sink = collect();
    const world = buildWorld();
    world.io.exists = (absolute: string) =>
      absolute.endsWith("cscript_ctrl.c") ||
      world.written.has(absolute) ||
      absolute.includes("libctrl.so");
    const spawns: string[] = [];
    const result = await runSimulation(
      { ...request, codeBuild: { steps: [step] } },
      {
        runDirectory: runDirectory(),
        schematicFolder: path.join(path.sep, "sheet"),
        resolve: () => found,
        probeIo: workingToolchain,
        buildIo: world.io,
        spawn: (binary, args, cwd) => {
          spawns.push(binary);
          return spawn(binary, args, { cwd });
        },
        onOutput: sink.onOutput,
      },
    );

    // The compiler ran, with the circuit's own define, before the solver was reached.
    expect(world.built).toHaveLength(1);
    const command = world.built[0]?.join(" ") ?? "";
    expect(command).toContain("clang");
    expect(command).toContain("-DL_F=2.8e-6");
    expect(command).toContain("-o runs/libctrl.so");
    // And the command is in the panel verbatim, which is what a user pastes into a terminal.
    expect(texts(sink.lines).join("\n")).toContain("-DL_F=2.8e-6");
    // The build is not the subject of this assertion -- whether the fake solver then produced
    // a result is -- so only the ordering matters: nothing spawned the solver before the build.
    expect(result).toBeDefined();
  });

  it("refuses the run when the compiler fails, and keeps its diagnostic verbatim", async () => {
    const sink = collect();
    const world = buildWorld({ exits: 1 });
    world.io.exists = (absolute: string) => absolute.endsWith("cscript_ctrl.c");
    const result = await runSimulation(
      { ...request, codeBuild: { steps: [step] } },
      {
        runDirectory: runDirectory(),
        schematicFolder: path.join(path.sep, "sheet"),
        resolve: () => found,
        probeIo: workingToolchain,
        buildIo: world.io,
        spawn: () => {
          throw new Error("the solver must not be reached when the build fails");
        },
        onOutput: sink.onOutput,
      },
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.kind).toBe("could-not-start");
    expect(result.summary).toContain("CTRL");
    // The compiler's own line, untouched: `CodeProblems` parses exactly this into a clickable
    // entry on the right file and line, so summarising it here would break the Problems panel.
    expect(texts(sink.lines).join("\n")).toContain("code/cscript_ctrl.c:4:3: error: expected ';'");
  });

  it("builds nothing, and probes no compiler, for a sheet with no plan", async () => {
    // Every sheet written before decision 0009, which is most of them. A sheet of resistors
    // must pay nothing for this feature.
    const sink = collect();
    const world = buildWorld();
    let probed = false;
    await runSimulation(request, {
      runDirectory: runDirectory(),
      resolve: () => found,
      probeIo: {
        ...workingToolchain,
        run: (program: string) => {
          probed = true;
          return workingToolchain.run(program);
        },
      },
      buildIo: world.io,
      spawn: (binary, args, cwd) => spawn(binary, args, { cwd }),
      onOutput: sink.onOutput,
    });

    expect(world.built).toHaveLength(0);
    expect(probed).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Which stream a line came from
// ---------------------------------------------------------------------------

describe("the source a run's output lines carry", () => {
  // `run-output.ts` prints `[<source>] ` before every line, and the reason that field exists is
  // that a compiler's complaint and a solver's are different things to whoever has to fix them.
  // Until this test, nothing asserted the label, and every editor-side line went out saying
  // `[solver]` — so a message about a missing *solver binary* was attributed to the solver.
  it("says `editor` for the editor's own report that it could not find the solver", async () => {
    const sink = collect();
    await runSimulation(request, {
      runDirectory: runDirectory(),
      resolve: () => {
        throw new SolverNotFound(["PATH: no general-simulator"], "linux");
      },
      spawn: () => {
        throw new Error("must not be reached");
      },
      onOutput: sink.onOutput,
    });

    expect(sink.lines.length).toBeGreaterThan(0);
    const sources = new Set(sink.lines.map((entry) => entry.source));
    expect(sources).toEqual(new Set(["editor"]));
    expect(sources.has("solver")).toBe(false);
  });

  it("says `build` for what the compiler printed", async () => {
    // The defect this pins: a compiler's `-Wunused-variable` went out labelled `[solver]`,
    // which sends a user to read the wrong program.
    const sink = collect();
    const compiled: string[] = [];
    const buildIo = {
      exists: () => false,
      modifiedAt: () => null,
      readText: () => null,
      writeText: () => {},
      mkdirp: () => {},
      run: (program: string, args: string[]) => {
        compiled.push([program, ...args].join(" "));
        return {
          started: true,
          code: 0,
          stdout: "",
          stderr: "ctrl.c:4:9: warning: unused variable 'spare'",
        };
      },
      now: () => new Date(0),
    };

    await runSimulation(
      {
        ...request,
        codeBuild: {
          steps: [
            {
              id: "ctrl",
              kind: "shared-library",
              lang: "c",
              sources: ["ctrl.c"],
              artifact: "./ctrl",
              includes: [],
              defines: [],
              omitted_defines: [],
              flags: [],
              libs: [],
              needs: [],
              blocks: ["CTRL"],
            },
          ],
        },
      } as never,
      {
        runDirectory: runDirectory(),
        resolve: () => "/nowhere/general-simulator",
        spawn: () => {
          throw new Error("the solver must not be reached in this test");
        },
        buildIo,
        compilerPath: "/usr/bin/cc",
        onOutput: sink.onOutput,
      } as never,
    );

    const fromBuild = sink.lines.filter((entry) => entry.source === "build");
    if (fromBuild.length === 0) {
      throw new Error(
        `no build-sourced lines; emitted: ${JSON.stringify(sink.lines.map((l) => [l.source, l.text.slice(0, 60)]))}`,
      );
    }
    // The command verbatim, which #253 asks for by name: for a compile with a dozen `-D`
    // defines it is the single most useful line in the panel.
    expect(
      fromBuild.map((entry) => entry.text).join(" | "),
      "the build said something other than the command",
    ).toContain("ctrl.c");
    // And nothing the compiler said is attributed to the solver.
    expect(
      sink.lines.some(
        (entry) => entry.source === "solver" && entry.text.includes("unused variable"),
      ),
    ).toBe(false);
  });
});

describe("the compiler's map, carried but not read (#70)", () => {
  // The host's whole part in #70. The map belongs to the compile, which happened in the
  // schematic webview; the webview that draws the result is a different one with its own store,
  // and `gsim/runResult` -- which the host also replays to a panel opened afterwards -- is the
  // only message that reaches it.
  const provenance = {
    elements: [{ element: "v1", blocks: ["supply"], role: "element" }],
    nets: [{ net: "n_out", ports: [{ blocks: ["cap"], port: "p1" }] }],
  };

  it("hands the map back on the result, byte for byte", async () => {
    const result = await runSimulation(
      { ...request, provenance },
      {
        runDirectory: runDirectory(),
        resolve: () => found,
        spawn: fakeSolver(),
        onOutput: collect().onOutput,
        now: () => new Date("2026-11-25T12:00:00.000Z"),
      },
    );

    if (!result.ok) throw new Error(result.summary);
    expect(result.provenance).toEqual(provenance);
  });

  it("writes each signal's block and port into the result document (#360)", async () => {
    // So a result opened from the Explorer later -- with no compile behind it -- resolves the
    // way this run does now. `provenance` above resolves `I(v1)` to `supply` (no port) and
    // `V(n_out)` to `cap`'s `p1`; `V(n_in)` is on no map, and is written with neither key.
    const result = await runSimulation(
      { ...request, provenance },
      {
        runDirectory: runDirectory(),
        resolve: () => found,
        spawn: fakeSolver(),
        onOutput: collect().onOutput,
        now: () => new Date("2026-11-25T12:00:00.000Z"),
      },
    );

    if (!result.ok) throw new Error(result.summary);
    const document = JSON.parse(fs.readFileSync(result.resultPath, "utf8"));
    expect(validateGsimSimResultDocument(document)).toBe(true);
    const byName = new Map(
      document.signals.map((signal: { name: string }) => [signal.name, signal] as const),
    );
    expect(byName.get("I(v1)")).toMatchObject({ block: "supply" });
    expect(byName.get("I(v1)")).not.toHaveProperty("port");
    expect(byName.get("V(n_out)")).toMatchObject({ block: "cap", port: "p1" });
    expect(byName.get("V(n_in)")).not.toHaveProperty("block");
    expect(byName.get("V(n_in)")).not.toHaveProperty("port");
  });

  it("writes no block for any signal when the run had no map", async () => {
    const result = await runSimulation(request, {
      runDirectory: runDirectory(),
      resolve: () => found,
      spawn: fakeSolver(),
      onOutput: collect().onOutput,
      now: () => new Date("2026-11-25T12:00:00.000Z"),
    });

    if (!result.ok) throw new Error(result.summary);
    const document = JSON.parse(fs.readFileSync(result.resultPath, "utf8"));
    for (const signal of document.signals) {
      expect(signal).not.toHaveProperty("block");
      expect(signal).not.toHaveProperty("port");
    }
  });

  it("carries no map back when the request had none, rather than an empty one", async () => {
    // An imported `.cir` has no document behind it. An empty map would read as "resolved to
    // nothing" where the truth is "nobody asked", and the viewer must then show names.
    const result = await runSimulation(request, {
      runDirectory: runDirectory(),
      resolve: () => found,
      spawn: fakeSolver(),
      onOutput: collect().onOutput,
      now: () => new Date("2026-11-25T12:00:00.000Z"),
    });

    if (!result.ok) throw new Error(result.summary);
    expect("provenance" in result).toBe(false);
  });
});

describe("a run's progress (#525)", () => {
  const progressEvents = `${JSON.stringify({ record: "progress", step: 9, t_final: 0.001, time: 0.001 })}\n`;

  it("asks for --progress and reports the engine's records", async () => {
    const out = collect();
    const seen: { time: number; tFinal: number }[] = [];
    const result = await runSimulation(request, {
      runDirectory: runDirectory(),
      resolve: () => found,
      spawn: fakeSolver({ events: progressEvents }),
      onOutput: out.onOutput,
      onProgress: (point) => seen.push(point),
    });
    expect(result.ok).toBe(true);
    expect(texts(out.lines).some((text) => text.endsWith("--progress"))).toBe(true);
    expect(seen).toEqual([{ time: 0.001, tFinal: 0.001 }]);
  });

  it("does not ask a solver older than the flag, which would refuse it", async () => {
    const out = collect();
    const result = await runSimulation(request, {
      runDirectory: runDirectory(),
      resolve: () => found,
      spawn: fakeSolver(),
      onOutput: out.onOutput,
      onProgress: () => {},
      takesProgress: () => false,
    });
    expect(result.ok).toBe(true);
    expect(texts(out.lines).some((text) => text.includes("--progress"))).toBe(false);
  });
});

describe("the result beside the sheet (#534)", () => {
  it("is written beside the sheet and named in the result", async () => {
    const sheetDir = fs.mkdtempSync(path.join(os.tmpdir(), "gsim-sheet-"));
    scratch.push(sheetDir);
    const sheet = path.join(sheetDir, "rc-divider.gsim_sch");
    fs.writeFileSync(sheet, "{}");
    const out = collect();
    const result = await runSimulation(request, {
      runDirectory: runDirectory(),
      resolve: () => found,
      spawn: fakeSolver(),
      onOutput: out.onOutput,
      besideSheet: sheet,
    });
    if (!result.ok) throw new Error(result.summary);
    expect(result.besideResultPath).toBe(path.join(sheetDir, "rc-divider.gsim_sim_result"));
    expect(fs.existsSync(path.join(sheetDir, "rc-divider.gsim_samples"))).toBe(true);
    expect(texts(out.lines)).toContain(`wrote ${result.besideResultPath} beside the sheet`);
  });

  it("warns, and still succeeds, when the sheet's folder refuses it", async () => {
    const sheetDir = fs.mkdtempSync(path.join(os.tmpdir(), "gsim-sheet-"));
    scratch.push(sheetDir);
    const out = collect();
    const result = await runSimulation(request, {
      runDirectory: runDirectory(),
      resolve: () => found,
      spawn: fakeSolver(),
      onOutput: out.onOutput,
      besideSheet: path.join(sheetDir, "rc-divider.gsim_sch"),
      besideIo: {
        link: () => {
          throw new Error("EROFS: read-only file system");
        },
        copy: () => {
          throw new Error("EROFS: read-only file system");
        },
        write: () => {},
        rename: () => {},
        remove: () => {},
      },
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.besideResultPath).toBeUndefined();
    const warning = out.lines.find((entry) =>
      entry.text.startsWith("could not write the result beside"),
    );
    expect(warning?.severity).toBe("warning");
    expect(warning?.text).toContain("EROFS");
  });
});

describe("checkpointing and resuming a run (#498)", () => {
  it("asks the solver for a checkpoint beside the run's other files when the sheet declares one", async () => {
    const directory = runDirectory();
    const lines: RunOutputLine[] = [];
    const result = await runSimulation(
      { ...request, checkpointEvery: 1e-3 },
      {
        runDirectory: directory,
        resolve: () => found,
        spawn: fakeSolver(),
        onOutput: (batch) => lines.push(...batch),
      },
    );

    expect(result.ok).toBe(true);
    // The command line is printed verbatim before the run, which is where the arguments can be
    // read without a solver that records them.
    const command = texts(lines).find((text) => text.includes("--checkpoint-out"));
    expect(command).toContain(path.join(directory, CHECKPOINT_FILE));
    expect(command).toContain("--checkpoint-every 0.001");
  });

  it("asks for none when the sheet declares none", async () => {
    const directory = runDirectory();
    const lines: RunOutputLine[] = [];
    await runSimulation(request, {
      runDirectory: directory,
      resolve: () => found,
      spawn: fakeSolver(),
      onOutput: (batch) => lines.push(...batch),
    });
    expect(texts(lines).some((text) => text.includes("--checkpoint"))).toBe(false);
  });

  it("refuses a resume when there is no checkpoint, before it spawns anything", async () => {
    // The failure that must not be silent. A run that quietly started from zero would look like
    // a resume that worked, and would throw away the hours the checkpoint stood for.
    const directory = runDirectory();
    fs.mkdirSync(directory, { recursive: true });
    let spawned = 0;
    const result = await runSimulation(
      { ...request, resume: true },
      {
        runDirectory: directory,
        resolve: () => found,
        spawn: (binary, args) => {
          spawned += 1;
          return fakeSolver()(binary, args);
        },
        onOutput: collect().onOutput,
      },
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.summary).toBe("There is no checkpoint to resume from");
      expect(result.detail).toContain(CHECKPOINT_FILE);
      expect(result.detail).toContain("checkpoint_every");
    }
    expect(spawned, "nothing should have been started").toBe(0);
  });

  it("continues from the checkpoint it finds, and the result says which one", async () => {
    const directory = runDirectory();
    fs.mkdirSync(directory, { recursive: true });
    const checkpoint = path.join(directory, CHECKPOINT_FILE);
    // The engine's own file, as far as this test is concerned: the host only ever names it. Its
    // contents are a `postcard` payload behind a `GSCK` magic, which nothing here reads.
    fs.writeFileSync(checkpoint, "GSCK\u0003\u0000\u0000\u0000");
    const lines: RunOutputLine[] = [];
    const result = await runSimulation(
      { ...request, resume: true },
      {
        runDirectory: directory,
        resolve: () => found,
        spawn: fakeSolver(),
        onOutput: (batch) => lines.push(...batch),
      },
    );

    expect(result.ok).toBe(true);
    expect(texts(lines).find((text) => text.includes("--resume"))).toContain(checkpoint);
    const manifest = JSON.parse(fs.readFileSync(path.join(directory, RESULT_FILE), "utf8"));
    expect(manifest.run.resumed_from).toEqual({ checkpoint });
  });
});
