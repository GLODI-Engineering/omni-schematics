#!/usr/bin/env node
/**
 * Hold `tests/fixtures/l4-diagnostics/` to the upstream contract it is a copy of (#371).
 *
 * The directory is a byte-for-byte copy of `gsim-core`'s `docs/contract/fixtures/` and of the two
 * producers' code registries: `gsim-core`'s `docs/contract/codes.json` (its build and compile
 * codes) and `general-simulator`'s `docs/contract/solve-codes.json` (its solve, parse and io codes).
 * Each producer generates its file from its own code, the vocabulary is their union, and no code
 * is in both (gsim-core#207). Until #371 the only record of where it came from was a commit
 * written in a README, and nothing failed when the source moved: the copy went stale within a day,
 * and the editor was tested against two records the engine cannot produce. `UPSTREAM.json` now
 * pins each copied path to a commit, and this script compares.
 *
 * Two arms, and the second is opt-in for the reason `check-gsim-wasm-fresh.mjs` gives:
 *
 *   1. **the copy is the pinned upstream** (always): every pinned file exists here with the same
 *      bytes as upstream at the pinned commit, and a pinned directory holds exactly upstream's set
 *      of files — one added, removed or renamed on either side fails. Catches a hand-edited
 *      fixture, a half-done re-copy, and a pin that names a commit the copy was not taken from.
 *
 *   2. **upstream has not moved** (`--against-upstream`): the same paths on each repository's
 *      default branch still hold what the pinned commit holds. Compared by content, not by commit
 *      identity, so an upstream commit that touches nothing here does not redden this repository.
 *      This is the arm that would have caught the staleness #371 is about.
 *
 * Compared by git blob id: the GitHub contents API reports each upstream file's blob SHA, and the
 * local file's is computed the way git computes it, so no file body is downloaded to check.
 *
 * Usage:
 *   node scripts/check-l4-fixtures.mjs                     # arm 1, exit 1 on drift
 *   node scripts/check-l4-fixtures.mjs --against-upstream  # arms 1 and 2
 *   node scripts/check-l4-fixtures.mjs --update            # re-copy from each default branch,
 *                                                          # and re-pin UPSTREAM.json
 *
 * `GH_TOKEN` or `GITHUB_TOKEN` is sent when set: both repositories are public, but an
 * unauthenticated client is limited to 60 requests an hour and CI runner addresses are shared.
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const COPY = join(ROOT, "tests", "fixtures", "l4-diagnostics");
const PINS = join(COPY, "UPSTREAM.json");
/** Files of this repository's own that live beside the copy and are not part of it. */
const LOCAL_ONLY = new Set(["README.md", "UPSTREAM.json"]);

const AGAINST_UPSTREAM = process.argv.includes("--against-upstream");
const UPDATE = process.argv.includes("--update");

const TOKEN = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || "";

function die(message) {
  console.error(`check-l4-fixtures: ${message}`);
  process.exit(1);
}

async function github(url) {
  let response;
  try {
    response = await fetch(url, {
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "omni-schematics-check-l4-fixtures",
        ...(TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {}),
      },
    });
  } catch (error) {
    die(`could not reach ${url}: ${error.message}`);
  }
  if (!response.ok) die(`${url}: HTTP ${response.status} ${await response.text()}`);
  return response;
}

/** `git hash-object`: the id git gives these bytes, which is what the contents API reports. */
function blobId(bytes) {
  return createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}

/**
 * Upstream's files for one pinned path at one ref, as `{relative name → blob id}`.
 *
 * A directory answers the files directly inside it (a subdirectory is not part of the copy); a
 * file answers itself under its own base name.
 */
async function upstreamFiles(pin, ref) {
  const url =
    `https://api.github.com/repos/${pin.repository}/contents/${pin.from}` +
    `?ref=${encodeURIComponent(ref)}`;
  const body = await (await github(url)).json();
  const entries = Array.isArray(body) ? body.filter((entry) => entry.type === "file") : [body];
  return new Map(entries.map((entry) => [entry.name, entry.sha]));
}

/** The local side of one pin, in the same shape as {@link upstreamFiles}. */
function localFiles(pin) {
  const target = join(COPY, pin.to);
  if (pin.kind === "file") {
    return existsSync(target)
      ? new Map([[posix.basename(pin.from), blobId(readFileSync(target))]])
      : new Map();
  }
  if (!existsSync(target)) return new Map();
  return new Map(
    readdirSync(target, { withFileTypes: true })
      .filter((entry) => entry.isFile() && !LOCAL_ONLY.has(entry.name))
      .map((entry) => [entry.name, blobId(readFileSync(join(target, entry.name)))]),
  );
}

/** Every way `actual` differs from `expected`, one line each. */
function differences(expected, actual, expectedName, actualName) {
  const lines = [];
  for (const [name, id] of expected) {
    if (!actual.has(name)) lines.push(`${name}: in ${expectedName}, missing from ${actualName}`);
    else if (actual.get(name) !== id) lines.push(`${name}: differs`);
  }
  for (const name of actual.keys()) {
    if (!expected.has(name)) lines.push(`${name}: in ${actualName}, not in ${expectedName}`);
  }
  return lines;
}

async function headCommit(pin) {
  const url = `https://api.github.com/repos/${pin.repository}/commits/${pin.branch}`;
  return (await (await github(url)).json()).sha;
}

async function recopy(pins) {
  for (const pin of pins.copies) {
    const commit = await headCommit(pin);
    const files = await upstreamFiles(pin, commit);
    const target = join(COPY, pin.to);
    if (pin.kind === "directory") {
      mkdirSync(target, { recursive: true });
      for (const name of localFiles(pin).keys()) rmSync(join(target, name));
    } else {
      mkdirSync(dirname(target), { recursive: true });
    }
    for (const name of files.keys()) {
      const path = pin.kind === "directory" ? `${pin.from}/${name}` : pin.from;
      const raw = `https://raw.githubusercontent.com/${pin.repository}/${commit}/${path}`;
      const bytes = Buffer.from(await (await github(raw)).arrayBuffer());
      writeFileSync(pin.kind === "directory" ? join(target, name) : target, bytes);
    }
    console.log(`${pin.repository}:${pin.from} -> ${pin.to} at ${commit} (${files.size} file(s))`);
    pin.commit = commit;
  }
  writeFileSync(PINS, `${JSON.stringify(pins, null, 2)}\n`);
}

const pins = JSON.parse(readFileSync(PINS, "utf8"));
if (!Array.isArray(pins.copies) || pins.copies.length === 0) die(`${PINS} pins nothing`);
for (const pin of pins.copies) {
  for (const key of ["repository", "branch", "commit", "from", "to", "kind"]) {
    if (typeof pin[key] !== "string" || pin[key] === "") {
      die(`a pin in UPSTREAM.json has no "${key}": ${JSON.stringify(pin)}`);
    }
  }
  if (!/^[0-9a-f]{40}$/.test(pin.commit)) die(`"${pin.commit}" is not a full commit id`);
}

if (UPDATE) {
  await recopy(pins);
  console.log("re-copied; review the diff and update the README's table if the set changed.");
  process.exit(0);
}

let failed = false;
for (const pin of pins.copies) {
  const label = `${pin.repository}:${pin.from} @ ${pin.commit.slice(0, 12)}`;
  const pinned = await upstreamFiles(pin, pin.commit);
  if (pinned.size === 0) die(`${label} holds no files; the pin is wrong`);

  const copyDrift = differences(pinned, localFiles(pin), "upstream", "the copy");
  if (copyDrift.length > 0) {
    failed = true;
    console.error(
      `\n${label}: the copy in ${posix.join("tests/fixtures/l4-diagnostics", pin.to)} is not it`,
    );
    for (const line of copyDrift) console.error(`  ${line}`);
  } else {
    console.log(`ok  ${label}: the copy is upstream's, ${pinned.size} file(s)`);
  }

  if (AGAINST_UPSTREAM) {
    const head = await upstreamFiles(pin, pin.branch);
    const moved = differences(pinned, head, "the pin", pin.branch);
    if (moved.length > 0) {
      failed = true;
      console.error(`\n${pin.repository}:${pin.from} has moved on ${pin.branch} since the pin`);
      for (const line of moved) console.error(`  ${line}`);
    } else {
      console.log(`ok  ${pin.repository}:${pin.from} on ${pin.branch} is unchanged since the pin`);
    }
  }
}

if (failed) {
  console.error(
    "\nThe copy is data and is never edited by hand. Re-copy it with\n" +
      "  node scripts/check-l4-fixtures.mjs --update\n" +
      "which also re-pins UPSTREAM.json, then fix whatever the new records break.",
  );
  process.exit(1);
}
