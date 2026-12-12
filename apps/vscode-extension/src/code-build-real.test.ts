/**
 * The build, against a real compiler and a real disk (#261).
 *
 * `code-build.test.ts` drives every branch through an injected world, which is where the
 * decisions are tested. This one exists because an in-memory compiler cannot fail the way a
 * real one does: a flag this file assembles wrongly, an output name the linker refuses, an
 * argv a shell would have re-split. One real build of one real shared library catches all
 * three, and nothing else here does.
 *
 * Skipped when the machine has no compiler, because a developer without one should still be
 * able to run the suite — and said out loud rather than passing quietly, since a skipped test
 * that looks like a passing one is how a gate stops meaning anything.
 */
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { type BuildIo, artifactFile, recordFile, runCodeBuild } from "./code-build";

/** The first compiler that is actually there, or `null`. Mirrors `toolchain-probe`'s order. */
function findCompiler(): string | null {
  for (const program of ["clang", "cc", "gcc"]) {
    const probe = spawnSync(program, ["--version"], { encoding: "utf8" });
    if (probe.error === undefined && probe.status === 0) return program;
  }
  return null;
}

const compiler = findCompiler();
const directories: string[] = [];

function scratch(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "gsim-build-"));
  directories.push(directory);
  return directory;
}

afterEach(() => {
  for (const directory of directories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

const realIo: BuildIo = {
  exists: (absolute) => fs.existsSync(absolute),
  modifiedAt: (absolute) => {
    try {
      return fs.statSync(absolute).mtimeMs;
    } catch {
      return null;
    }
  },
  readText: (absolute) => {
    try {
      return fs.readFileSync(absolute, "utf8");
    } catch {
      return null;
    }
  },
  writeText: (absolute, text) => fs.writeFileSync(absolute, text),
  mkdirp: (absolute) => fs.mkdirSync(absolute, { recursive: true }),
  run: (program, args, cwd) => {
    const result = spawnSync(program, args, { cwd, encoding: "utf8" });
    return {
      started: result.error === undefined,
      code: result.status,
      stdout: result.stdout ?? "",
      stderr: result.stderr ?? "",
    };
  },
  now: () => new Date(),
};

/**
 * A block whose gain is a compile-time constant, which is the whole point: the number in the
 * library can only have come from the define, so a stale artifact is visible in the output
 * rather than inferred from a timestamp.
 */
const SOURCE = `#include <stdlib.h>
#ifndef K_GAIN
#error "K_GAIN must come from the sheet's build plan"
#endif
int cscript_arity(int *in_len, int *out_len) { *in_len = 1; *out_len = 1; return 0; }
void *cscript_start(void) { return NULL; }
void cscript_output(void *state, const double *in, int in_len, double dt,
                    double *out, int out_len) {
  (void)state; (void)in_len; (void)dt; (void)out_len;
  out[0] = K_GAIN * in[0];
}
`;

function step(gain: string) {
  return {
    id: "gain",
    kind: "shared-library",
    lang: "c",
    sources: ["code/cscript_gain.c"],
    includes: ["code"],
    defines: [`K_GAIN=${gain}`],
    omitted_defines: [],
    flags: [],
    libs: ["m"],
    needs: [],
    artifact: "./gain",
    blocks: ["GAIN"],
  };
}

const options = (cwd: string) => ({
  cwd,
  compiler: { program: compiler ?? "cc", source: "discovered" },
  platform: process.platform,
});

describe.skipIf(compiler === null)("a real build, with whatever compiler this machine has", () => {
  it("compiles a shared library the engine's own resolution would find", () => {
    const cwd = scratch();
    fs.mkdirSync(path.join(cwd, "code"));
    fs.writeFileSync(path.join(cwd, "code", "cscript_gain.c"), SOURCE);

    const outcome = runCodeBuild([step("3")], realIo, options(cwd), () => {});
    expect(outcome.ok).toBe(true);

    // The file the engine looks for first, by name -- not merely "a file appeared".
    const artifact = path.join(cwd, artifactFile("./gain", process.platform));
    expect(fs.existsSync(artifact)).toBe(true);
    // And a record beside it, carrying the define the library was built with.
    const record = JSON.parse(
      fs.readFileSync(path.join(cwd, recordFile(artifactFile("./gain", process.platform))), "utf8"),
    );
    expect(record.defines).toEqual(["K_GAIN=3"]);
    expect(record.compiler.program).toBe(compiler);
  });

  it("builds a sheet in exp/a against a shared library two folders up (#516)", () => {
    // What a build root makes possible (gsim-core#256): the engine passes `../../lib/src/...`
    // when it stays inside the workspace folder, and the host builds it from the sheet's folder.
    const workspace = scratch();
    fs.mkdirSync(path.join(workspace, "lib", "src"), { recursive: true });
    fs.writeFileSync(path.join(workspace, "lib", "src", "cscript_gain.c"), SOURCE);
    const cwd = path.join(workspace, "exp", "a");
    fs.mkdirSync(cwd, { recursive: true });

    const shared = {
      ...step("2"),
      sources: ["../../lib/src/cscript_gain.c"],
      includes: ["../../lib/src"],
    };
    const outcome = runCodeBuild([shared], realIo, options(cwd), () => {});
    expect(outcome.ok).toBe(true);
    // The library lands beside the sheet, and nothing is written into the shared folder.
    expect(fs.existsSync(path.join(cwd, artifactFile("./gain", process.platform)))).toBe(true);
    expect(fs.readdirSync(path.join(workspace, "lib", "src"))).toEqual(["cscript_gain.c"]);
  });

  it("does not rebuild when nothing changed, and does when the circuit's number does", () => {
    // The sequence that matters, in one test because the second half is only meaningful after
    // the first: an artifact newer than its source, built for a different circuit, is the case
    // a timestamp calls fresh and the record calls stale.
    const cwd = scratch();
    fs.mkdirSync(path.join(cwd, "code"));
    fs.writeFileSync(path.join(cwd, "code", "cscript_gain.c"), SOURCE);

    const first = runCodeBuild([step("3")], realIo, options(cwd), () => {});
    expect(first.steps[0]).toMatchObject({ kind: "built" });

    const again = runCodeBuild([step("3")], realIo, options(cwd), () => {});
    expect(again.steps[0]).toMatchObject({ kind: "up-to-date" });

    const reasons: string[] = [];
    const changed = runCodeBuild([step("5")], realIo, options(cwd), (_severity, text) => {
      reasons.push(text);
    });
    expect(changed.steps[0]).toMatchObject({ kind: "built" });
    expect(reasons.join("\n")).toContain(
      "built with 'K_GAIN=3' and the circuit now says 'K_GAIN=5'",
    );
  });

  it("fails with the compiler's own diagnostic, which is what the Problems panel parses", () => {
    const cwd = scratch();
    fs.mkdirSync(path.join(cwd, "code"));
    // The `#error` fires: the define this build omits is the one the source insists on.
    fs.writeFileSync(path.join(cwd, "code", "cscript_gain.c"), SOURCE);
    const said: string[] = [];
    const outcome = runCodeBuild(
      [{ ...step("3"), defines: [] }],
      realIo,
      options(cwd),
      (_severity, text) => said.push(text),
    );
    expect(outcome.ok).toBe(false);
    const transcript = said.join("\n");
    expect(transcript).toContain("cscript_gain.c");
    expect(transcript).toContain("K_GAIN");
  });

  it("writes nothing into the user's source folder", () => {
    // A generated header is a build output and belongs beside the artifact. Asserted against a
    // real directory because "did not write a file" is exactly the claim an in-memory world
    // cannot make.
    const cwd = scratch();
    fs.mkdirSync(path.join(cwd, "code"));
    fs.writeFileSync(path.join(cwd, "code", "cscript_gain.c"), SOURCE);
    runCodeBuild(
      [
        {
          ...step("3"),
          header: { path: "gain_gsim_constants.h", defines: ["#define LUT { 0, 1 }"] },
        },
      ],
      realIo,
      options(cwd),
      () => {},
    );
    expect(fs.readdirSync(path.join(cwd, "code"))).toEqual(["cscript_gain.c"]);
    expect(fs.existsSync(path.join(cwd, "gain_gsim_constants.h"))).toBe(true);
  });
});

describe.skipIf(compiler !== null)("without a compiler", () => {
  it("says the real build was skipped rather than reporting a pass", () => {
    expect(compiler).toBeNull();
  });
});
