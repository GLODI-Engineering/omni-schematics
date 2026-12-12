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
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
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

const vscodeExecutablePath = await downloadAndUnzipVSCode({
  cachePath: process.env.VSCODE_TEST_CACHE ?? join(EXTENSION, ".vscode-test"),
});

// VS Code's own installer, the step a user takes. Its default profile and extensions directory
// are replaced with this run's own, so nothing already installed on the machine takes part.
const [cli, ...cliArgs] = resolveCliArgsFromVSCodeExecutablePath(vscodeExecutablePath);
const own = cliArgs.filter((arg) => !/^--(extensions-dir|user-data-dir)/.test(arg));
const install = spawnSync(
  cli,
  [
    ...own,
    `--extensions-dir=${extensionsDir}`,
    `--user-data-dir=${userDataDir}`,
    "--install-extension",
    vsix,
  ],
  { encoding: "utf8", shell: process.platform === "win32" },
);
process.stdout.write(install.stdout ?? "");
process.stderr.write(install.stderr ?? "");
if (install.status !== 0) {
  console.error(`packaged-vsix: --install-extension exited ${install.status}`);
  process.exit(1);
}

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
  console.error(`packaged-vsix: the installed extension failed in ${scratch}:`, error);
  process.exit(1);
}
console.log(
  `packaged-vsix: ${basename(vsix)} installed, activated and opened ${basename(example)}.`,
);
