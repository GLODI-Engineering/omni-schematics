import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import pkg from "/home/elvis/node_modules/playwright-core/index.js";
const { _electron } = pkg;

export async function launchVSCode({ S, REPO, file, recordVideo, profile = "pw" }) {
  // The bundle the extension will actually serve, refreshed first.
  //
  // `webview-content.ts` probes `media/frontend` *before* `apps/frontend/dist`, and
  // `media/frontend` is a git-ignored copy that only `bundle-webviews.mjs` writes. A probe that
  // skips this measures whatever bundle was copied there last -- which cost six runs of a UI
  // test reporting that a freshly built feature did not work, while the feature was fine and
  // the window was showing the previous day's code. `check-webviews-fresh.mjs` guards the same
  // trap at packaging time; this is the same guard for the window these tests drive.
  execFileSync(process.execPath, [join(REPO, "scripts", "bundle-webviews.mjs")], {
    stdio: "inherit",
  });

  // And the extension host itself, for exactly the same reason one level up.
  //
  // `--extensionDevelopmentPath` loads `apps/vscode-extension/out`, which `tsc` writes and
  // nothing here was refreshing. So a scenario could drive a window whose *webviews* were
  // current and whose *host* was yesterday's -- which is how an acceptance test for #239 came
  // to report that pressing Run never built a C block, while the build had been wired that
  // morning and only the compiled host had not caught up. A day-old host is harder to spot
  // than a day-old bundle, because the canvas looks right.
  execFileSync("pnpm", ["run", "build:extension"], { cwd: REPO, stdio: "inherit" });

  // A VS Code still holding this profile is the difference between a scenario that fails with
  // its own assertion and one that fails with `firstWindow: Target page, context or browser
  // has been closed` -- which reads like a harness fault and is not one. A previous run that
  // threw before `app.close()` leaves exactly that behind, so name it instead of letting the
  // launch die three frames deeper.
  //
  // Read from `/proc` rather than shelling out to `pgrep`: a pattern passed to `pgrep -f` can
  // match the very process that runs it, which turns a diagnostic into a self-inflicted kill.
  const udd = `${S}/udd-${profile}`;
  const holder = (() => {
    let entries;
    try {
      entries = readdirSync("/proc");
    } catch {
      return null; // not Linux, or no procfs: the guard simply does not apply
    }
    for (const entry of entries) {
      if (!/^\d+$/.test(entry)) continue;
      let cmdline;
      try {
        cmdline = readFileSync(`/proc/${entry}/cmdline`, "utf8");
      } catch {
        continue; // the process exited while we looked, which is not a conflict
      }
      if (cmdline.includes("/usr/share/code/code") && cmdline.includes(`user-data-dir=${udd}`)) {
        return entry;
      }
    }
    return null;
  })();
  if (holder) {
    throw new Error(
      `a VS Code is already using ${udd} (pid ${holder}), left behind by an earlier run. ` +
        "Stop it first: this launch would otherwise attach to its window and measure its build.",
    );
  }

  // Dropping these two is the whole trick: with WAYLAND_DISPLAY set, Electron
  // ignores DISPLAY and maps no window at all, so VS Code starts and shows nothing.
  const { WAYLAND_DISPLAY: _w, XDG_SESSION_TYPE: _x, ...rest } = process.env;
  const env = { ...rest, DISPLAY: ":99", ELECTRON_OZONE_PLATFORM_HINT: "x11" };
  const args = [
    `--extensionDevelopmentPath=${REPO}/apps/vscode-extension`,
    // A profile of this run's own. Sharing one with another VS Code process
    // makes the new launch attach to the running window instead of starting
    // its own, so the test then measures someone else's build and says nothing
    // changed.
    `--user-data-dir=${S}/udd-${profile}`,
    `--extensions-dir=${S}/exts-${profile}`,
    "--ozone-platform=x11",
    "--disable-gpu",
    "--no-sandbox",
    "--disable-dev-shm-usage",
    "--disable-workspace-trust",
    "--skip-release-notes",
    "--disable-updates",
    "--disable-telemetry",
  ];
  if (file) args.push(file);
  const opts = { executablePath: "/usr/share/code/code", args, env, timeout: 120000 };
  if (recordVideo) opts.recordVideo = recordVideo;
  const app = await _electron.launch(opts);

  // Make sure this window dies with us, however we die.
  //
  // `app.close()` at the end of a scenario is not enough: a scenario that throws never reaches
  // it, and an outer `timeout` that kills node reaches it even less. Each of those leaves a VS
  // Code holding this profile, and the next run then fails on the guard above instead of
  // testing anything -- which happened three times while #239's acceptance scenario was being
  // written. A synchronous kill on the way out costs nothing and ends the class.
  const pid = app.process().pid;
  const reap = () => {
    try {
      if (pid) process.kill(pid, "SIGTERM");
    } catch {
      // Already gone, which is the normal case when `app.close()` did its job.
    }
  };
  process.once("exit", reap);
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) {
    process.once(signal, () => {
      reap();
      process.exit(1);
    });
  }
  const win = await app.firstWindow({ timeout: 120000 });
  await app.evaluate(async ({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0];
    w.setSize(1600, 1000);
    w.setPosition(0, 0);
    w.focus();
  });
  // A fresh profile shows two modals, each of which blocks everything behind it
  // and appears a few seconds in: the Copilot sign-in, and "Make It Yours". A
  // screenshot taken without dismissing them is a picture of VS Code's welcome,
  // not of this extension. Keep looking for both for a while rather than once.
  const dismissals = [/Continue without Signing In/i, /^Get Started$/i, /^Mark Done$/i];
  for (let i = 0; i < 14; i++) {
    await win.waitForTimeout(2000);
    let clicked = false;
    for (const name of dismissals) {
      const btn = win.getByRole("button", { name }).first();
      if (await btn.count().catch(() => 0)) {
        await btn.click({ timeout: 4000 }).catch(() => {});
        clicked = true;
        await win.waitForTimeout(1200);
      }
      // The Copilot sign-in is drawn **inside a webview**, and its "Continue
      // without Signing In" is a styled anchor rather than a button -- so the
      // role query above never saw it, and a fresh profile sat behind that
      // modal until the run gave up with "the canvas never rendered". Every
      // frame is swept, by text, for the same handful of names.
      for (const frame of win.frames()) {
        const link = frame.getByText(name).first();
        if (await link.count().catch(() => 0)) {
          await link.click({ timeout: 4000 }).catch(() => {});
          clicked = true;
          await win.waitForTimeout(1200);
        }
      }
    }
    const open = await win
      .locator('.monaco-dialog-box, .welcome-view-content, [class*="onboarding"]')
      .count()
      .catch(() => 0);
    // Never give up before the fifth pass. The Copilot sign-in appears several
    // seconds *after* the window does, and it is not a `.monaco-dialog-box`:
    // the first quiet pass used to end the loop, the modal arrived a moment
    // later, and the run then failed with "the canvas never rendered" -- a
    // message about the editor, for a dialog from VS Code's own onboarding.
    if (i >= 4 && !clicked && !open) break;
  }
  await win.waitForTimeout(2000);
  return { app, win };
}

/** The schematic editor renders in a nested webview iframe. */
export async function schematicFrame(win, { timeout = 60000 } = {}) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    for (const f of win.frames()) {
      const u = f.url() || "";
      if (!u.includes("vscode-webview")) continue;
      // The editor's own root element tells us this is the schematic, not another webview.
      const hit = await f
        .locator("[data-testid], svg, canvas")
        .first()
        .count()
        .catch(() => 0);
      if (hit) return f;
    }
    await win.waitForTimeout(1000);
  }
  return null;
}

/**
 * End a scenario's window, without trusting `app.close()` to come back.
 *
 * `await app.close()` can simply never resolve against VS Code -- the scenario then hangs at
 * the very last line, having printed its results, with the window still up. Every "a VS Code is
 * already using this profile" failure in this suite traced back to that: not a window that
 * refused to die, but a `close()` that never returned, so the exit handler that would have
 * reaped it never ran either.
 *
 * So: ask nicely, wait a bounded time, then stop the process. Scenarios call this instead of
 * `app.close()`.
 */
export async function closeVSCode(app, { graceMs = 10000 } = {}) {
  const pid = app.process()?.pid;
  let grace;
  await Promise.race([
    app.close().catch(() => {}),
    // Not `unref`'d: an unreferenced timer does not keep the loop alive, so node exits with
    // "unsettled top-level await" instead of this promise ever resolving -- which is the same
    // hang in a different costume.
    new Promise((resolve) => {
      grace = setTimeout(resolve, graceMs);
    }),
  ]);
  clearTimeout(grace);
  if (!pid) return;
  for (const signal of ["SIGTERM", "SIGKILL"]) {
    try {
      process.kill(pid, 0); // throws once it is gone
    } catch {
      return;
    }
    try {
      process.kill(pid, signal);
    } catch {
      return;
    }
    // Referenced, for the reason above: this await has to actually come back.
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
}
