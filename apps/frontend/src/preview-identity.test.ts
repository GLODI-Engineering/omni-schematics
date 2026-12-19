/**
 * A preview server is reused only when it serves *this checkout's* bundle (#485).
 *
 * The bug this covers had no symptom. Two `vite preview` processes from another clone of this
 * repository held :5173; `scripts/render-schematic.mjs` probed the port with `HEAD /`, saw an
 * answer, reused it, and printed `building bundle... ok` followed by a PNG of the other clone's
 * code. `pnpm e2e` did the same through `reuseExistingServer`. Invariant 6 says rendering work
 * is not done until someone looks at a render; what the renders showed was someone else's work.
 *
 * So the question the code now asks is the one the fingerprint gates ask (#280, #613): not *who*
 * is serving, but *what*. Vite hashes an asset's filename by its content and `dist/index.html`
 * names those files, which makes one GET enough to answer it -- and makes "another clone at the
 * same commit" a server worth reusing rather than a false alarm, because it is the same bundle.
 *
 * Each case below is a server that really was, or really could be, on that port.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  DEFAULT_BASE,
  DIST_INDEX,
  assetsNamedBy,
  bundleVerdict,
  previewIsReusable,
} from "../../../scripts/preview-identity.mjs";

/** What `pnpm --filter @gensim/frontend build` writes, trimmed to the shape that matters. */
function builtIndex(hash: string): string {
  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <title>General Simulator</title>
    <script type="module" crossorigin src="./assets/index-${hash}.js"></script>
    <link rel="modulepreload" crossorigin href="./assets/App-${hash}.js">
    <link rel="stylesheet" crossorigin href="./assets/app-${hash}.css">
  </head>
  <body><div id="root"></div></body>
</html>
`;
}

/** What `vite dev` serves on the same port: source modules, no build. */
const DEV_SERVER_INDEX = `<!DOCTYPE html>
<html lang="en">
  <head>
    <script type="module" src="/@vite/client"></script>
    <title>General Simulator</title>
  </head>
  <body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body>
</html>
`;

const scratch: string[] = [];

/** A checkout whose `dist/index.html` is the given document — or which has never been built. */
function checkoutWith(html: string | null): string {
  const root = mkdtempSync(join(tmpdir(), "preview-identity-"));
  scratch.push(root);
  if (html !== null) {
    const index = join(root, DIST_INDEX);
    mkdirSync(dirname(index), { recursive: true });
    writeFileSync(index, html);
  }
  return root;
}

/** A server answering `GET /index.html` with this document, as vite preview does. */
async function serving(html: string): Promise<{ base: string; close: () => Promise<void> }> {
  const server = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end(html);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

afterEach(() => {
  while (scratch.length > 0) {
    const dir = scratch.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("the assets an index.html names", () => {
  it("are the hashed files, in document order, with the base-relative prefix dropped", () => {
    // Document order, so a refusal reports the entry chunk rather than whichever name sorts
    // first — `assets/App-…` tells a reader far less than `assets/index-…`.
    expect(assetsNamedBy(builtIndex("D1Sg4wvV"))).toEqual([
      "assets/index-D1Sg4wvV.js",
      "assets/App-D1Sg4wvV.js",
      "assets/app-D1Sg4wvV.css",
    ]);
  });

  it("do not include a dev server's source modules", () => {
    expect(assetsNamedBy(DEV_SERVER_INDEX)).toEqual([]);
  });

  it("are the same list whether the base is `./assets` or `/assets`", () => {
    const absolute = builtIndex("D1Sg4wvV").replaceAll('"./assets/', '"/assets/');

    expect(assetsNamedBy(absolute)).toEqual(assetsNamedBy(builtIndex("D1Sg4wvV")));
  });
});

describe("the verdict on two documents", () => {
  it("accepts a server naming the same assets — another clone at this commit is this bundle", () => {
    expect(bundleVerdict(builtIndex("D1Sg4wvV"), builtIndex("D1Sg4wvV")).ok).toBe(true);
  });

  it("refuses a server naming other hashes, because the hash is the content", () => {
    const verdict = bundleVerdict(builtIndex("OTHERCLONE"), builtIndex("D1Sg4wvV"));

    expect(verdict).toMatchObject({ ok: false, reason: "different-build" });
  });

  it("tells a dev server apart from another checkout's preview", () => {
    expect(bundleVerdict(DEV_SERVER_INDEX, builtIndex("D1Sg4wvV"))).toMatchObject({
      ok: false,
      reason: "no-build",
    });
  });
});

describe("deciding whether to reuse the server on the port", () => {
  it("reuses one serving the bundle this checkout built", async () => {
    const server = await serving(builtIndex("D1Sg4wvV"));
    try {
      await expect(
        previewIsReusable({
          base: server.base,
          repoRoot: checkoutWith(builtIndex("D1Sg4wvV")),
          hint: "use --base <url>",
        }),
      ).resolves.toBe(true);
    } finally {
      await server.close();
    }
  });

  it("refuses another clone's preview, naming the port and both assets", async () => {
    const server = await serving(builtIndex("OTHERCLONE"));
    try {
      const refused = previewIsReusable({
        base: server.base,
        repoRoot: checkoutWith(builtIndex("D1Sg4wvV")),
        hint: "render against it deliberately with --base <url>",
      });

      await expect(refused).rejects.toThrow(server.base);
      await expect(refused).rejects.toThrow("assets/index-OTHERCLONE.js");
      await expect(refused).rejects.toThrow("assets/index-D1Sg4wvV.js");
      await expect(refused).rejects.toThrow("--base <url>");
    } finally {
      await server.close();
    }
  });

  it("refuses a dev server, and says that is what it looks like", async () => {
    const server = await serving(DEV_SERVER_INDEX);
    try {
      await expect(
        previewIsReusable({
          base: server.base,
          repoRoot: checkoutWith(builtIndex("D1Sg4wvV")),
          hint: "use --base <url>",
        }),
      ).rejects.toThrow("vite dev");
    } finally {
      await server.close();
    }
  });

  it("refuses when this checkout has no build to compare against", async () => {
    const server = await serving(builtIndex("D1Sg4wvV"));
    try {
      await expect(
        previewIsReusable({
          base: server.base,
          repoRoot: checkoutWith(null),
          hint: "use --base <url>",
        }),
      ).rejects.toThrow(DIST_INDEX);
    } finally {
      await server.close();
    }
  });

  it("answers false when nothing is listening, so the caller starts its own", async () => {
    const server = await serving(builtIndex("D1Sg4wvV"));
    const { base } = server;
    await server.close();

    await expect(
      previewIsReusable({ base, repoRoot: checkoutWith(builtIndex("D1Sg4wvV")), hint: "x" }),
    ).resolves.toBe(false);
  });

  it("still defaults to the loopback address Chromium resolves", () => {
    expect(DEFAULT_BASE).toBe("http://127.0.0.1:5173");
  });
});
