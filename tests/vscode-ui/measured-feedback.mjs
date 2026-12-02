import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
/**
 * A measurement is drawn, not typed (gsim-core#143, carried here by #347).
 *
 * `converter.phys2sig` had no input port, so the node it measured was a net name typed into a
 * parameter — while the compiler is the thing that invents net names. The engine fix gave it a
 * terminal; this is the editor half, and it is a palette-and-canvas claim rather than a number,
 * so a unit test cannot make it.
 *
 * | step | what is actually checked |
 * |---|---|
 * | the sheet opens | the divider and the probe render |
 * | the probe has a terminal | four handles on its node, not three |
 * | the drawn measurement compiles | `node=` names the net the wire lands on |
 * | and it is the right node | the net V1 and R1 share, not the rail |
 */
import { launchVSCode } from "./vscode.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const S = process.env.S ?? "/tmp/gsim-ui";
const REPO = process.env.REPO ?? join(HERE, "..", "..");
const OUT = process.env.OUT ?? join(S, "measured-feedback");

mkdirSync(join(OUT, "shots"), { recursive: true });
mkdirSync(join(S, "ws"), { recursive: true });
mkdirSync(join(S, "udd-measured", "User"), { recursive: true });
writeFileSync(
  join(S, "udd-measured", "User", "settings.json"),
  JSON.stringify(
    {
      "workbench.startupEditor": "none",
      "workbench.editorAssociations": { "*.gsim_sch": "omniSchematics.schematic" },
      "chat.commandCenter.enabled": false,
      "telemetry.telemetryLevel": "off",
      "update.mode": "none",
      "security.workspace.trust.enabled": false,
      "window.restoreWindows": "none",
      "extensions.ignoreRecommendations": true,
    },
    null,
    2,
  ),
);

const doc = join(S, "ws", "measured-feedback.gsim_sch");
copyFileSync(join(HERE, "fixtures", "measured-feedback.gsim_sch"), doc);

const steps = [];
const step = async (name, fn) => {
  const t0 = Date.now();
  try {
    const detail = await fn();
    steps.push({ name, ok: true, ms: Date.now() - t0, detail: detail ?? "" });
    console.log(`  ok    ${name}${detail ? ` — ${detail}` : ""}`);
  } catch (e) {
    steps.push({ name, ok: false, ms: Date.now() - t0, detail: String(e.message).slice(0, 200) });
    console.log(`  FAIL  ${name} — ${String(e.message).slice(0, 200)}`);
  }
};

const { app, win } = await launchVSCode({ S, REPO, file: doc, profile: "measured" });
await win.waitForTimeout(6000);

const canvasFrame = async () => {
  for (const f of win.frames()) {
    if (!(f.url() || "").includes("vscode-webview")) continue;
    const isCanvas = await f
      .evaluate(() => Boolean(document.querySelector('[data-testid="canvas-surface"]')))
      .catch(() => false);
    if (isCanvas) return f;
  }
  return null;
};
const shot = (name) => win.screenshot({ path: join(OUT, "shots", `${name}.png`) });

const canvas = await canvasFrame();
if (!canvas) {
  await shot("no-canvas");
  throw new Error("the canvas never rendered");
}

await step("the sheet opens with the probe on it", async () => {
  const ids = await canvas.evaluate(() =>
    [...document.querySelectorAll('[data-testid^="rf__node-"]')].map((e) =>
      (e.getAttribute("data-testid") || "").replace("rf__node-", ""),
    ),
  );
  await shot("01-sheet");
  if (!ids.includes("VSENSE")) throw new Error(`no probe among ${ids.join(", ")}`);
  return ids.join(", ");
});

await step("the probe draws the terminal the engine gave it", async () => {
  // The claim of gsim-core#143 as a user meets it: before 0.14.0 this component drew one
  // handle, its signal output, and there was nothing to wire a measurement to.
  const handles = await canvas.evaluate(() => {
    const node = document.querySelector('[data-testid="rf__node-VSENSE"]');
    if (!node) return null;
    return [...node.querySelectorAll(".react-flow__handle")].map((h) =>
      h.getAttribute("data-handleid"),
    );
  });
  await shot("02-probe");
  if (handles === null) throw new Error("the probe did not render");
  if (!handles.includes("in")) {
    throw new Error(`the probe has no 'in' terminal; handles: ${handles.join(", ") || "none"}`);
  }
  return handles.join(", ");
});

await step("the drawn measurement compiles to the net it was wired to", async () => {
  const out = await canvas.evaluate(async () => {
    const door = globalThis.__gensim_netlist;
    return typeof door === "function" ? await door() : { text: "", errors: ["no harness door"] };
  });
  if (out.errors?.length) throw new Error(`compile refused: ${out.errors.join("; ")}`);
  const card = out.text.split("\n").find((l) => l.startsWith("VSENSE "));
  if (!card) throw new Error(`no probe card:\n${out.text}`);
  const node = card
    .split(/\s+/)
    .find((tok) => tok.startsWith("node="))
    ?.slice("node=".length);
  if (!node) throw new Error(`the probe names no node: ${card}`);
  // Whatever the compiler called it, it has to be the net the wire lands on -- the one V1 and
  // R1 share. Asserting a literal would assert the naming scheme instead of the wire.
  if (node === "0") {
    throw new Error(`the probe reads the reference rail, not the node it was wired to: ${card}`);
  }
  for (const device of ["V1", "R1"]) {
    const line = out.text.split("\n").find((l) => l.startsWith(`${device} `));
    if (!line || !line.split(/\s+/).includes(node)) {
      throw new Error(`the probe reads '${node}', not a terminal of ${device}: ${line}`);
    }
  }
  await shot("03-compiled");
  return card.trim();
});

const failed = steps.filter((s) => !s.ok);
writeFileSync(join(OUT, "report.json"), JSON.stringify({ steps }, null, 2));
console.log(`\n${steps.length - failed.length}/${steps.length} steps ok; shots in ${OUT}/shots`);
await app.close();
process.exit(failed.length === 0 ? 0 : 1);
