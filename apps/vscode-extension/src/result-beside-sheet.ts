/**
 * The result of a sheet's last run, beside the sheet (#534).
 *
 * A run's files go to `.gsim/runs/<run id>/` under the workspace root, which is the history
 * "past runs" read and stays. But it is a hidden folder far from the sheet, and a user who ran
 * `buck.gsim_sch` looks for the result next to it, the way a SPICE `.raw` sits next to its
 * `.asc`. So each run also leaves `<sheet>.gsim_sim_result` and the `<sheet>.gsim_samples` it
 * points at in the sheet's own folder, replaced by the next run of that sheet.
 *
 * The samples are hard-linked from the run's own container when the file system allows it (no
 * copy, no extra space: neither file is ever written again) and copied when it does not. Both
 * files are written under a temporary name and renamed into place, so a viewer that has the
 * previous result open never reads half of the next one.
 */
import * as fs from "node:fs";
import * as path from "node:path";

import type { GsimSimResultManifest } from "./result-manifest";
import { serializeManifest } from "./result-manifest";

export const SHEET_EXTENSION = ".gsim_sch";

/** The file system calls this needs, so a test can refuse any of them. */
export interface BesideIo {
  link(from: string, to: string): void;
  copy(from: string, to: string): void;
  write(file: string, text: string): void;
  rename(from: string, to: string): void;
  remove(file: string): void;
}

export const nodeBesideIo: BesideIo = {
  link: (from, to) => fs.linkSync(from, to),
  copy: (from, to) => fs.copyFileSync(from, to),
  write: (file, text) => fs.writeFileSync(file, text),
  rename: (from, to) => fs.renameSync(from, to),
  remove: (file) => fs.rmSync(file, { force: true }),
};

/** Where a sheet's beside-the-sheet result goes: `<folder>/<stem>.gsim_sim_result` and its samples. */
export function besidePaths(sheetPath: string): { resultPath: string; samplesPath: string } {
  const folder = path.dirname(sheetPath);
  const base = path.basename(sheetPath);
  const stem = base.endsWith(SHEET_EXTENSION) ? base.slice(0, -SHEET_EXTENSION.length) : base;
  return {
    resultPath: path.join(folder, `${stem}.gsim_sim_result`),
    samplesPath: path.join(folder, `${stem}.gsim_samples`),
  };
}

export type BesideOutcome =
  | { ok: true; resultPath: string; samplesPath: string; copied: boolean }
  | { ok: false; detail: string };

/**
 * Write the sheet's result beside it: the run's container under `<stem>.gsim_samples`, and the
 * run's result document with its `data.path` pointing at that file, relative to itself.
 */
export function writeBesideSheet(
  input: { sheetPath: string; runSamplesPath: string; manifest: GsimSimResultManifest },
  io: BesideIo = nodeBesideIo,
): BesideOutcome {
  const target = besidePaths(input.sheetPath);
  const suffix = `.tmp-${process.pid}`;
  const samplesTemp = `${target.samplesPath}${suffix}`;
  const resultTemp = `${target.resultPath}${suffix}`;
  let copied = false;
  try {
    io.remove(samplesTemp);
    try {
      io.link(input.runSamplesPath, samplesTemp);
    } catch {
      // Another device, or a file system without hard links: a copy says the same thing.
      io.copy(input.runSamplesPath, samplesTemp);
      copied = true;
    }
    const manifest: GsimSimResultManifest = {
      ...input.manifest,
      data: { ...input.manifest.data, path: path.basename(target.samplesPath) },
    };
    io.write(resultTemp, serializeManifest(manifest));
    io.rename(samplesTemp, target.samplesPath);
    io.rename(resultTemp, target.resultPath);
    return { ok: true, ...target, copied };
  } catch (error) {
    for (const leftover of [samplesTemp, resultTemp]) {
      try {
        io.remove(leftover);
      } catch {
        // Nothing more to do: the folder refused the write in the first place.
      }
    }
    return { ok: false, detail: error instanceof Error ? error.message : String(error) };
  }
}
