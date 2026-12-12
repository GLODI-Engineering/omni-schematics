/**
 * Runs inside the extension host of a VS Code whose only Omni Schematics is the one installed
 * from the packaged .vsix (#491). Plain CommonJS with no dependencies, because nothing here
 * may lean on a node_modules the .vsix does not carry either.
 */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const vscode = require("vscode");

const EXTENSION_ID = "GLODI-Engineering.omni-schematics";
const log = (message) => console.log(`[packaged] ${message}`);

exports.run = async function run() {
  const extensionsDir = fs.realpathSync(process.env.GSIM_PACKAGED_EXTENSIONS_DIR);
  const workspace = process.env.GSIM_TEST_WORKSPACE;
  const example = path.join(workspace, process.env.GSIM_PACKAGED_EXAMPLE);
  const solver = process.env.GSIM_GENERAL_SIMULATOR_PATH;

  const extension = vscode.extensions.getExtension(EXTENSION_ID);
  assert.ok(extension, `${EXTENSION_ID} is not installed in this window`);
  // The installed copy, not a checkout: a development path would have node_modules beside it
  // and hide exactly the fault this exists to catch.
  const where = fs.realpathSync(extension.extensionPath);
  assert.ok(
    where.startsWith(extensionsDir + path.sep),
    `the extension runs from ${where}, not from the extensions directory ${extensionsDir}`,
  );
  log(`installed at ${where}, version ${extension.packageJSON.version}`);

  // Rejects with the activation error itself -- "Cannot find module ..." in 0.18.0.
  const api = await extension.activate();
  assert.equal(extension.isActive, true, "the extension did not activate");
  assert.ok(api && typeof api.waitForWebview === "function", "the test API was not exported");
  log("activated");

  await vscode.commands.executeCommand(
    "vscode.openWith",
    vscode.Uri.file(example),
    "omniSchematics.schematic",
  );
  await api.waitForWebview("schematic");
  log(`opened ${path.basename(example)} in the schematic editor`);

  if (!solver) {
    log("no GSIM_GENERAL_SIMULATOR_PATH: not running a simulation");
    return;
  }
  const report = await api.probe("schematic", "run", {}, 120_000);
  assert.ok(report.netlist, "the webview compiled no netlist");
  assert.ok(
    report.toasts.some((message) => /Simulation finished/.test(message)),
    `the run did not finish: ${JSON.stringify(report.toasts)}`,
  );
  const runs = path.join(workspace, ".gsim", "runs");
  const latest = fs.readdirSync(runs).sort().pop();
  assert.ok(latest, "no run directory was written");
  assert.ok(
    fs.existsSync(path.join(runs, latest, "result.gsim_sim_result")),
    "the run wrote no result document",
  );
  log(`Run finished: ${path.join(".gsim", "runs", latest, "result.gsim_sim_result")}`);
};
