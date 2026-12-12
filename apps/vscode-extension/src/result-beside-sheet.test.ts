import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { besidePaths, nodeBesideIo, writeBesideSheet } from "./result-beside-sheet";
import { buildManifest } from "./result-manifest";

const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function setUp() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "gsim-beside-"));
  scratch.push(root);
  const runDir = path.join(root, ".gsim", "runs", "run-1");
  fs.mkdirSync(runDir, { recursive: true });
  const runSamples = path.join(runDir, "run.gsim_samples");
  fs.writeFileSync(runSamples, "samples of run 1");
  const sheetDir = path.join(root, "power", "buck");
  fs.mkdirSync(sheetDir, { recursive: true });
  const sheetPath = path.join(sheetDir, "buck_converter.gsim_sch");
  fs.writeFileSync(sheetPath, "{}");
  const manifest = buildManifest({
    runId: "run-1",
    analysis: "TRAN",
    samplesPath: runSamples,
    manifestPath: path.join(runDir, "result.gsim_sim_result"),
    sweep: { name: "t", unit: "s", domain: "time" },
    signals: [{ name: "V(out)", unit: "V" }],
    created: "2026-12-12T00:00:00.000Z",
  });
  return { root, runDir, runSamples, sheetDir, sheetPath, manifest };
}

describe("the result beside the sheet (#534)", () => {
  it("is named after the sheet, in the sheet's folder", () => {
    expect(besidePaths("/w/power/buck_converter.gsim_sch")).toEqual({
      resultPath: "/w/power/buck_converter.gsim_sim_result",
      samplesPath: "/w/power/buck_converter.gsim_samples",
    });
  });

  it("writes the samples and a document that finds them relative to itself", () => {
    const { runSamples, sheetDir, sheetPath, manifest } = setUp();
    const outcome = writeBesideSheet({ sheetPath, runSamplesPath: runSamples, manifest });
    expect(outcome.ok).toBe(true);
    const doc = JSON.parse(
      fs.readFileSync(path.join(sheetDir, "buck_converter.gsim_sim_result"), "utf8"),
    );
    expect(doc.data.path).toBe("buck_converter.gsim_samples");
    expect(doc.run.id).toBe("run-1");
    expect(fs.readFileSync(path.join(sheetDir, doc.data.path), "utf8")).toBe("samples of run 1");
    // Nothing left over under a temporary name.
    expect(fs.readdirSync(sheetDir).sort()).toEqual([
      "buck_converter.gsim_samples",
      "buck_converter.gsim_sch",
      "buck_converter.gsim_sim_result",
    ]);
  });

  it("is replaced by the next run, and the first run's own files stay as they were", () => {
    const { root, runSamples, sheetDir, sheetPath, manifest } = setUp();
    writeBesideSheet({ sheetPath, runSamplesPath: runSamples, manifest });
    const run2 = path.join(root, ".gsim", "runs", "run-2");
    fs.mkdirSync(run2);
    fs.writeFileSync(path.join(run2, "run.gsim_samples"), "samples of run 2");
    const second = { ...manifest, run: { ...manifest.run, id: "run-2" } };
    writeBesideSheet({
      sheetPath,
      runSamplesPath: path.join(run2, "run.gsim_samples"),
      manifest: second,
    });
    const doc = JSON.parse(
      fs.readFileSync(path.join(sheetDir, "buck_converter.gsim_sim_result"), "utf8"),
    );
    expect(doc.run.id).toBe("run-2");
    expect(fs.readFileSync(path.join(sheetDir, "buck_converter.gsim_samples"), "utf8")).toBe(
      "samples of run 2",
    );
    expect(fs.readFileSync(runSamples, "utf8")).toBe("samples of run 1");
  });

  it("copies when a hard link is refused", () => {
    const { runSamples, sheetDir, sheetPath, manifest } = setUp();
    const outcome = writeBesideSheet(
      { sheetPath, runSamplesPath: runSamples, manifest },
      {
        ...nodeBesideIo,
        link: () => {
          throw new Error("EXDEV: cross-device link not permitted");
        },
      },
    );
    expect(outcome).toMatchObject({ ok: true, copied: true });
    expect(fs.readFileSync(path.join(sheetDir, "buck_converter.gsim_samples"), "utf8")).toBe(
      "samples of run 1",
    );
  });

  it("reports a folder that refuses the write, and leaves nothing behind", () => {
    const { runSamples, sheetDir, sheetPath, manifest } = setUp();
    const outcome = writeBesideSheet(
      { sheetPath, runSamplesPath: runSamples, manifest },
      {
        ...nodeBesideIo,
        write: () => {
          throw new Error("EACCES: permission denied");
        },
      },
    );
    expect(outcome).toEqual({ ok: false, detail: "EACCES: permission denied" });
    expect(fs.readdirSync(sheetDir)).toEqual(["buck_converter.gsim_sch"]);
  });
});
