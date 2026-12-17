/**
 * #499: the C stub includes the engine's header, so a wrong entry-point signature fails to compile
 * at the user's own line instead of loading and running with undefined behaviour.
 *
 * The real half needs a compiler and an engine to print `gsim_cscript.h`
 * (`GENSIM_GENERAL_SIMULATOR_PATH`), and is skipped, said out loud, without either.
 */
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { sourceStub } from "../../frontend/src/netlist/code-source";
import { readCompilerDiagnostics } from "./code-block-failure";
import { cscriptIncludeDirectory } from "./toolchain-probe";

const BLOCK = {
  id: "sig",
  type: "extensibility.cscript",
  params: { input_names: ["u"], output_names: ["y"] },
} as unknown as Parameters<typeof sourceStub>[0];

describe("the C stub (#499)", () => {
  it("includes the engine's header on its first line", () => {
    expect(sourceStub(BLOCK).split("\n")[0]).toBe('#include "gsim_cscript.h"');
  });
});

describe("where the build finds gsim_cscript.h (#499)", () => {
  const header = "void cscript_output(void *state, const double *in, int in_len, double dt,";
  const io = (stdout: string, code = 0) => ({
    run: () => ({ started: true, code, stdout, stderr: "" }),
  });

  it("uses the directory the engine names", () => {
    const written: string[] = [];
    expect(
      cscriptIncludeDirectory(
        io(header),
        "gs",
        { tooOldToAsk: false, cscriptInclude: "/opt/gs/include", cscriptHeaderEmbedded: true },
        "/run/inc",
        (file) => written.push(file),
      ),
    ).toBe("/opt/gs/include");
    expect(written).toEqual([]);
  });

  it("writes an embedded header into the run's directory and uses that", () => {
    const written: Array<[string, string]> = [];
    expect(
      cscriptIncludeDirectory(
        io(header),
        "gs",
        { tooOldToAsk: false, cscriptHeaderEmbedded: true },
        "/run/inc",
        (file, text) => written.push([file, text]),
      ),
    ).toBe("/run/inc");
    expect(written).toEqual([["/run/inc/gsim_cscript.h", header]]);
  });

  it("gives none when the engine has no header to give", () => {
    const none = (stdout: string, code: number, embedded: boolean) =>
      cscriptIncludeDirectory(
        io(stdout, code),
        "gs",
        { tooOldToAsk: false, ...(embedded ? { cscriptHeaderEmbedded: true } : {}) },
        "/run/inc",
        () => {},
      );
    expect(none(header, 0, false)).toBeUndefined();
    expect(none("", 2, true)).toBeUndefined();
    expect(none("usage: ...", 0, true)).toBeUndefined();
  });
});

function findCompiler(): string | null {
  for (const program of ["clang", "cc", "gcc"]) {
    const probe = spawnSync(program, ["--version"], { encoding: "utf8" });
    if (probe.error === undefined && probe.status === 0) return program;
  }
  return null;
}

/** The engine's header, printed by the engine, or `null` when there is no engine to ask. */
function engineHeader(): string | null {
  const binary = process.env.GENSIM_GENERAL_SIMULATOR_PATH;
  if (!binary) return null;
  const printed = spawnSync(binary, ["--cscript-header"], { encoding: "utf8" });
  return printed.status === 0 && printed.stdout.includes("cscript_output") ? printed.stdout : null;
}

const compiler = findCompiler();
const header = engineHeader();
const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

function build(source: string): { status: number | null; lines: string[] } {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "gsim-499-"));
  directories.push(directory);
  fs.mkdirSync(path.join(directory, "inc"));
  fs.writeFileSync(path.join(directory, "inc", "gsim_cscript.h"), header as string);
  fs.writeFileSync(path.join(directory, "sig.c"), source);
  const result = spawnSync(
    compiler as string,
    ["-shared", "-fPIC", "-O2", "-Iinc", "sig.c", "-o", "libsig.so"],
    { cwd: directory, encoding: "utf8" },
  );
  return { status: result.status, lines: `${result.stderr}`.split("\n") };
}

describe.skipIf(compiler === null || header === null)(
  "a stub edited wrong, against a real compiler and the engine's header (#499)",
  () => {
    it("builds as written", () => {
      expect(build(sourceStub(BLOCK)).status).toBe(0);
    });

    it("is refused at the edited line, which the Problems panel shows", () => {
      const lines = sourceStub(BLOCK).split("\n");
      const at = lines.findIndex((line) => line.startsWith("void cscript_output("));
      expect(at).toBeGreaterThan(0);
      // The beginner's mistake the issue names: the output written as if it were a plain map.
      lines[at] = "void cscript_output(void *state, double *out) {";
      lines.splice(at + 1, 1);
      const body = lines.findIndex((line, index) => index > at && line.includes("(void)state"));
      lines.splice(body, 1, "    (void)state;");
      const outcome = build(lines.join("\n"));
      expect(outcome.status).not.toBe(0);

      const diagnostics = readCompilerDiagnostics(outcome.lines);
      const conflict = diagnostics.find((d) => /conflicting types/.test(d.message));
      expect(conflict, outcome.lines.join("\n")).toBeDefined();
      expect(conflict?.location?.file).toBe("sig.c");
      expect(conflict?.location?.line).toBe(at + 1);
    });
  },
);

if (compiler === null || header === null) {
  console.warn(
    "#499's real build skipped: it needs a C compiler and GENSIM_GENERAL_SIMULATOR_PATH " +
      "pointing at an engine that prints its header with --cscript-header",
  );
}
