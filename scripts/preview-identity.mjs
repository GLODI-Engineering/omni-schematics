/**
 * Is the server answering on the preview port serving *this checkout's* bundle? (#485)
 *
 * Four scripts and the e2e suite reach for `http://127.0.0.1:5173`, and every one of them used
 * to decide "something answers, so reuse it" from a bare `HEAD /`. Nothing asked whose files
 * that server was serving. On 2026-12-12 two `vite preview` processes from another clone of this
 * repository held the port: every render made from a scratch clone, and an e2e run, used the
 * other clone's build while the fresh build sat on disk unread. The output said
 * `building bundle... ok` and produced a PNG, so there was no symptom at all. That makes
 * invariant 6 -- *you may not claim rendering work is done without looking at a render* -- a gate
 * that cannot fail: the picture is of someone else's code.
 *
 * The test is the one the fingerprint gates in this repository already use (#280, #613): hold the
 * server to the bundle's **content**, not to its identity as a process.
 *
 * `dist/index.html` names every entry file Vite emitted, and Vite hashes those names by content.
 * So two servers naming the same hashed assets are serving the same bundle -- another clone at
 * the same commit is then a perfectly good server to reuse, and refusing it would be noise -- and
 * two servers naming different ones are serving different code, whatever the processes are. The
 * comparison needs no network beyond one GET, and it names the asset that differs, which a
 * process check could never do.
 *
 * A `vite dev` server on the same port is refused too, and that is the intended answer rather
 * than a casualty: its index.html names `/src/main.tsx`, not a built asset, so these scripts
 * would be photographing HMR-wrapped source instead of the bundle they just built. The refusal
 * says so and names `--base`, which is what to reach for when that is really what you want.
 */

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

// 127.0.0.1, not "localhost": vite binds loopback as IPv6 (::1) by default while
// Chromium resolves "localhost" to 127.0.0.1, and a render then fails with
// ERR_CONNECTION_REFUSED against a server that is demonstrably up.
export const PREVIEW_HOST = "127.0.0.1";
export const PREVIEW_PORT = 5173;
export const DEFAULT_BASE = `http://${PREVIEW_HOST}:${PREVIEW_PORT}`;

/** Where `pnpm --filter @gensim/frontend build` writes the document a preview serves. */
export const DIST_INDEX = path.join("apps", "frontend", "dist", "index.html");

/**
 * Every built asset an index.html names, in the order it names them.
 *
 * Vite writes `src="./assets/index-D1Sg4wvV.js"` and `href="./assets/app-D0uhaT6t.css"`, the
 * hash being a digest of the file's content. The leading `./` or `/` varies with the configured
 * base and says nothing about the code, so it is dropped before comparing.
 *
 * Document order, not sorted: Vite names the entry script first, so a refusal that reports the
 * first disagreement reports the one worth reading. Equality is decided on sorted copies.
 */
export function assetsNamedBy(html) {
  const found = new Set();
  for (const match of html.matchAll(/(?:src|href)\s*=\s*["']([^"']+)["']/g)) {
    const url = match[1];
    if (/(?:^|\/)assets\//.test(url)) found.add(url.replace(/^\.?\//, ""));
  }
  return [...found];
}

/**
 * Do these two documents describe the same bundle?
 *
 * Returns `{ ok: true }`, or a verdict naming why not. `no-build` is kept apart from
 * `different-build` because it has its own cause and its own fix: a dev server, or some other
 * program on the port, rather than another checkout's preview.
 */
export function bundleVerdict(servedHtml, builtHtml) {
  const served = assetsNamedBy(servedHtml);
  const built = assetsNamedBy(builtHtml);
  if (served.length === 0) return { ok: false, reason: "no-build", served, built };
  const servedSorted = [...served].sort();
  const builtSorted = [...built].sort();
  const sameBundle =
    servedSorted.length === builtSorted.length &&
    servedSorted.every((asset, i) => asset === builtSorted[i]);
  if (sameBundle) return { ok: true, served, built };
  return { ok: false, reason: "different-build", served, built };
}

/** The first asset the two documents disagree about, for a message that points somewhere. */
function firstDisagreement(served, built) {
  const onlyServed = served.filter((a) => !built.includes(a));
  const onlyBuilt = built.filter((a) => !served.includes(a));
  return { onlyServed, onlyBuilt };
}

/**
 * What to print when the port holds a server this checkout did not build for.
 *
 * It names the port, because that is the one fact the reader needs and the one the old
 * twenty-second selector timeout never mentioned.
 */
export function explainRefusal(verdict, { base, hint }) {
  const lines = [`${base} is serving a build that is not this checkout's.`];
  if (verdict.reason === "no-build") {
    lines.push(
      "  that server names no built assets at all -- a `vite dev` server, or something else",
      "  entirely, is on the port. These renders photograph the bundle they just built, so a",
      "  dev server's HMR-wrapped source is not what they are for.",
    );
  } else if (verdict.reason === "missing-dist") {
    lines.push(
      `  and this checkout has no ${DIST_INDEX} to compare it against, so whatever is on the`,
      "  port was not built here. Build this checkout first, or stop that server.",
    );
  } else {
    const { onlyServed, onlyBuilt } = firstDisagreement(verdict.served, verdict.built);
    // "this checkout", not "we just built": only the renders build before probing, and the e2e
    // harness reaches here having reused a server without building anything.
    if (onlyServed.length > 0) lines.push(`  it serves:      ${onlyServed[0]}`);
    if (onlyBuilt.length > 0) lines.push(`  this checkout:  ${onlyBuilt[0]}`);
    lines.push(
      "  Vite hashes an asset's name by its content, so those are different code. Another",
      "  clone of this repository is the usual cause (#485).",
    );
  }
  lines.push(`  Stop it, or ${hint}.`);
  return lines.join("\n");
}

/** `GET /index.html`, answering `{ up: false }` for anything that is not a live document. */
export async function fetchServedIndex(base, fetchImpl = fetch) {
  try {
    const response = await fetchImpl(new URL("index.html", `${base}/`).href);
    if (!response.ok) return { up: false };
    return { up: true, html: await response.text() };
  } catch {
    return { up: false };
  }
}

/**
 * Decide whether a server already on the port may be reused.
 *
 * `true`  -- it is serving this checkout's bundle; reuse it.
 * `false` -- nothing is there; start one.
 * throws  -- something is there and it is somebody else's. Refusing is the whole point: the
 *            alternative is a picture, or a passing e2e run, that is about other code.
 */
export async function previewIsReusable({ base, repoRoot, hint, fetchImpl = fetch }) {
  const served = await fetchServedIndex(base, fetchImpl);
  if (!served.up) return false;

  const distPath = path.resolve(repoRoot, DIST_INDEX);
  const verdict = existsSync(distPath)
    ? bundleVerdict(served.html, readFileSync(distPath, "utf8"))
    : { ok: false, reason: "missing-dist", served: [], built: [] };

  if (verdict.ok) return true;
  throw new Error(explainRefusal(verdict, { base, hint }));
}
