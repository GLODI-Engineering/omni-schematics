#!/usr/bin/env node
/**
 * Install the **packaged** .vsix into a clean VS Code profile, open an example, and assert the
 * extension activated (and, given a solver, that Run completes) -- #491.
 *
 * 0.18.0 was released with a host that could not activate: it required a workspace package
 * that `vsce package --no-dependencies` does not ship. Every test before this one loaded the
 * extension from the checkout (`--extensionDevelopmentPath`), where that package sits in
 * node_modules beside it, so all of them passed. This loads nothing from the checkout: the
 * extension under test is installed from the archive with VS Code's own `--install-extension`,
 * into an extensions directory and a profile that exist only for this run.
 *
 * Usage (needs a display; `xvfb-run -a` on a headless machine):
 *   node tests/packaged-vsix/run.mjs omni-schematics.vsix [example.gsim_sch]
 *
 * Environment:
 *   GSIM_GENERAL_SIMULATOR_PATH  a general-simulator binary; when set, the probe also presses Run
 *   VSCODE_TEST_CACHE            where VS Code is downloaded (default apps/vscode-extension/.vscode-test)
 *   PACKAGED_VSIX_ARTIFACTS      where a failed or hung run leaves VS Code's logs (the Output
 *                                channels among them) and a screenshot (default: in the scratch dir)
 *   PACKAGED_VSIX_TIMEOUT_S      the whole run's deadline in seconds (default 480)
 *
 * Each stage is logged with the time it started, and every stage has a deadline (#547): a run
 * that hangs fails, names the stage it stopped in, and leaves the evidence behind.
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..", "..");
const EXTENSION = join(REPO, "apps", "vscode-extension");
const { downloadAndUnzipVSCode, resolveCliArgsFromVSCodeExecutablePath, runTests } = createRequire(
  join(EXTENSION, "package.json"),
)("@vscode/test-electron");

const vsix = process.argv[2] && resolve(process.argv[2]);
const example = resolve(process.argv[3] ?? join(REPO, "examples", "buck_converter.gsim_sch"));
if (!vsix || !existsSync(vsix)) {
  console.error("usage: run.mjs <extension.vsix> [example.gsim_sch]");
  process.exit(2);
}
const solver = process.env.GSIM_GENERAL_SIMULATOR_PATH;

const scratch = mkdtempSync(join(tmpdir(), "omni-packaged-vsix-"));
const extensionsDir = join(scratch, "extensions");
const userDataDir = join(scratch, "user-data");
const workspace = join(scratch, "workspace");
mkdirSync(extensionsDir, { recursive: true });
mkdirSync(join(workspace, ".vscode"), { recursive: true });
copyFileSync(example, join(workspace, basename(example)));
writeFileSync(
  join(workspace, ".vscode", "settings.json"),
  JSON.stringify(
    {
      ...(solver ? { "omniSchematics.generalSimulatorPath": solver } : {}),
      "window.restoreWindows": "none",
      "workbench.startupEditor": "none",
      "extensions.autoCheckUpdates": false,
      "extensions.autoUpdate": false,
      "telemetry.telemetryLevel": "off",
    },
    null,
    2,
  ),
);

const artifacts = resolve(process.env.PACKAGED_VSIX_ARTIFACTS ?? join(scratch, "artifacts"));
const started = Date.now();
let stage = "start";
function enter(name) {
  stage = name;
  console.log(`[packaged-vsix] +${((Date.now() - started) / 1000).toFixed(1)} s ${name}`);
}

/** VS Code's logs (window, extension host, every Output channel) and a screenshot of the display. */
function saveEvidence(why) {
  mkdirSync(artifacts, { recursive: true });
  writeFileSync(join(artifacts, "why.txt"), `${why}\nstage: ${stage}\n`);
  const logs = join(userDataDir, "logs");
  if (existsSync(logs)) cpSync(logs, join(artifacts, "vscode-logs"), { recursive: true });
  if (process.env.DISPLAY) {
    const shot = spawnSync(
      "import",
      ["-display", process.env.DISPLAY, "-window", "root", join(artifacts, "screen.png")],
      { encoding: "utf8", timeout: 20_000 },
    );
    if (shot.status !== 0) {
      console.error(`packaged-vsix: no screenshot (${shot.error?.message ?? shot.stderr.trim()})`);
    }
  }
  console.error(`packaged-vsix: logs and screenshot saved in ${artifacts}`);
}

const deadlineSeconds = Number(process.env.PACKAGED_VSIX_TIMEOUT_S ?? 480);
setTimeout(() => {
  const why = `packaged-vsix: no result after ${deadlineSeconds} s, stopped in stage "${stage}"`;
  console.error(why);
  saveEvidence(why);
  process.exit(1);
}, deadlineSeconds * 1000).unref();

enter("download VS Code");
const vscodeExecutablePath = await downloadAndUnzipVSCode({
  cachePath: process.env.VSCODE_TEST_CACHE ?? join(EXTENSION, ".vscode-test"),
});

// VS Code's own installer, the step a user takes. Its default profile and extensions directory
// are replaced with this run's own, so nothing already installed on the machine takes part.
const [cli, ...cliArgs] = resolveCliArgsFromVSCodeExecutablePath(vscodeExecutablePath);
const own = cliArgs.filter((arg) => !/^--(extensions-dir|user-data-dir)/.test(arg));
enter("install the .vsix");
const install = spawnSync(
  cli,
  [
    ...own,
    `--extensions-dir=${extensionsDir}`,
    `--user-data-dir=${userDataDir}`,
    "--install-extension",
    vsix,
  ],
  { encoding: "utf8", shell: process.platform === "win32", timeout: 120_000 },
);
process.stdout.write(install.stdout ?? "");
process.stderr.write(install.stderr ?? "");
if (install.status !== 0) {
  console.error(
    `packaged-vsix: --install-extension exited ${install.status}${install.error ? ` (${install.error.message})` : ""}`,
  );
  process.exit(1);
}

enter("launch VS Code and run the probe");
try {
  await runTests({
    vscodeExecutablePath,
    extensionDevelopmentPath: join(HERE, "probe"),
    extensionTestsPath: join(HERE, "probe", "suite.js"),
    extensionTestsEnv: {
      // Makes the installed extension export its test API, as in the integration suite.
      GSIM_INTEGRATION_TEST: "1",
      GSIM_TEST_WORKSPACE: workspace,
      GSIM_PACKAGED_EXTENSIONS_DIR: extensionsDir,
      GSIM_PACKAGED_EXAMPLE: basename(example),
      ...(solver ? { GSIM_GENERAL_SIMULATOR_PATH: solver } : {}),
    },
    launchArgs: [
      workspace,
      `--extensions-dir=${extensionsDir}`,
      `--user-data-dir=${userDataDir}`,
      "--disable-gpu",
      "--disable-workspace-trust",
      "--no-sandbox",
    ],
  });
} catch (error) {
  const why = `packaged-vsix: the installed extension failed in ${scratch}: ${error}`;
  console.error(why);
  saveEvidence(why);
  process.exit(1);
}
enter("done");
// Exit, rather than leave it to the event loop to decide this process is finished (#547).
// A download attempt the CDN aborts leaves debris behind: `@vscode/test-electron`'s
// `spawnDecompressorChild` rejects on the input stream's error and retries, but never kills the
// `tar -xzf -` it already spawned for that attempt, so that tar stays blocked on a stdin which
// will never close. Its ProcessWrap and four stdio pipes hold this event loop open for good.
// `xvfb-run` then waits on this process and the `| tee` in CI never sees EOF, so a run whose
// test *passed* held its job for 38 and 59 minutes before being cancelled by hand (runs
// 49035238625 and 49033394410, both of which logged "Error downloading, retrying").
//
// The integration launcher calls the same downloader and exits for the same reason. AGENTS.md
// states that for both, and anchors the statement to these two lines.
//
// Through the callback, not `console.log` then exit: stdout is a pipe under `| tee`, where a
// write is asynchronous, and exiting in the same tick can drop the last line.
process.stdout.write(
  `packaged-vsix: ${basename(vsix)} installed, activated and opened ${basename(example)}.\n`,
  () => process.exit(0),
);
