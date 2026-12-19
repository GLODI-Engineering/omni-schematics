import { defineConfig, devices } from "@playwright/test";
import { WEB_BASE_URL } from "./tests/e2e/fixtures/build";

/**
 * FE-40: Playwright configuration
 *
 * Drives the browser dev harness on localhost:5173 (Chromium, Firefox,
 * WebKit). The extension host has its own integration suite.
 * - Artifacts (traces, screenshots, downloaded .gsim files) uploaded on failure
 */

const baseURL = WEB_BASE_URL;

/**
 * An escape hatch for a machine Playwright has no build for, and nothing more.
 *
 * Playwright maps the host distribution to a download, and a distribution it
 * does not know is refused outright — `playwright install chromium` answers
 * "Playwright does not support chromium on <distro>" and installs nothing.
 * Setting PLAYWRIGHT_BROWSER_CHANNEL=chrome runs the suite against the browser
 * already on the machine instead.
 *
 * **Reach for it last.** A suite running against whatever Chrome a developer
 * happens to have is a suite whose failures nobody else can reproduce, and a
 * rendering or input difference between that browser and the pinned revision
 * shows up as a wrong assertion with no hint of the cause (#233). Bumping
 * Playwright until `playwright install` works is the fix; this is what to do
 * while waiting for one. It is opt-in through the environment for that reason,
 * and CI never sets it.
 */
const channel = process.env.PLAYWRIGHT_BROWSER_CHANNEL;

function project(name: string, browser: keyof typeof devices, grepInvert?: RegExp) {
  return {
    name,
    use: {
      ...devices[browser],
      baseURL,
      ...(channel && name === "chromium" ? { channel } : {}),
    },
    grepInvert,
  };
}

export default defineConfig({
  // Keep root e2e specs and frontend-owned e2e specs discoverable.
  testDir: ".",
  testMatch: ["tests/e2e/**/*.spec.ts", "apps/frontend/tests/e2e/**/*.spec.ts"],
  timeout: 60_000,
  expect: { timeout: 10_000 },

  /* Retry once on CI to distinguish flakes from real regressions */
  retries: process.env.CI ? 1 : 0,

  /* Serial execution — perf budgets require an uncontended preview server */
  workers: 1,

  reporter: [
    ["list"],
    ["html", { open: "never", outputFolder: "playwright-report" }],
    ...(process.env.CI ? [["github"] as [string]] : []),
  ],

  use: {
    baseURL,
    trace: "on-first-retry",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
  },

  /**
   * Chromium by default; the others only when asked for.
   *
   * Chromium is not an arbitrary default — the VS Code webview this app
   * ships inside *is* Chromium, so it is the engine that matters most.
   *
   * Firefox and WebKit stay available but opt-in, because Playwright has no
   * Firefox build for every host it runs on (Ubuntu 26.04 among them) and a
   * project that cannot launch fails the whole run with "Executable doesn't
   * exist", which reads as a broken suite rather than a missing download.
   *
   *     GSIM_E2E_BROWSERS=all pnpm e2e
   *
   * Note what this cannot cover: the Tauri shell runs on WebKitGTK, which
   * Playwright's "webkit" is not, and `canvas/dnd.ts` documents real
   * drag-and-drop differences there. That gap is covered by neither project
   * and is worth knowing rather than assuming away.
   */
  projects:
    process.env.GSIM_E2E_BROWSERS === "all"
      ? [
          project("chromium", "Desktop Chrome"),
          project("firefox", "Desktop Firefox", /Perf budgets/),
          project("webkit", "Desktop Safari", /Perf budgets/),
        ]
      : [project("chromium", "Desktop Chrome")],

  /**
   * Hold the server to this checkout's build (#485).
   *
   * `reuseExistingServer` below adopts whatever answers on the port, and a preview from another
   * clone of this repository answers just as well. Playwright starts plugins -- `webServer` is
   * one -- before global setup, so this runs with the server up and can tell the two apart.
   */
  globalSetup: "./tests/e2e/global-setup.ts",

  /* Start the Vite preview server for the harness */
  webServer: {
    command:
      "pnpm --filter @gensim/frontend build && pnpm --filter @gensim/frontend preview --port 5173",
    url: baseURL,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    stdout: "pipe",
    stderr: "pipe",
  },

  outputDir: "test-results",
});
