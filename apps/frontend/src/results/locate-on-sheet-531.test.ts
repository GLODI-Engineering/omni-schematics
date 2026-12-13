/**
 * #531: a signal shown on the sheet in this editor: the request the canvas acts on, or a sentence
 * when the sheet has nothing by that name.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import { initEngine, resetEngineForTests } from "../engine/engine";
import { useGraphStore, useUiStore } from "../store";
import { useToastStore } from "../store/toast";
import { requestLocate } from "../waveform/locate-request";
import { locateSignalOnSheet } from "./locate-on-sheet";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const WASM = join(REPO_ROOT, "packages", "gsim-wasm", "pkg", "gsim_wasm_bg.wasm");

beforeAll(async () => {
  resetEngineForTests();
  await initEngine(new Uint8Array(readFileSync(WASM)));
});

beforeEach(() => {
  const document = JSON.parse(
    readFileSync(join(REPO_ROOT, "examples", "buck_converter.gsim_sch"), "utf8"),
  );
  useGraphStore.getState().loadDocument(document);
  useUiStore.setState({ locateRequest: null });
  useToastStore.setState({ toasts: [] } as never);
});

describe("locateSignalOnSheet (#531)", () => {
  it("asks the canvas to show the part a current flows through", async () => {
    expect(await locateSignalOnSheet("I(l1)")).toBe(true);
    const request = useUiStore.getState().locateRequest;
    expect(request?.blocks).toEqual(["l1"]);
    expect(request?.frame).toEqual(["l1"]);
  });

  it("counts each request, so the same signal twice is two requests", async () => {
    await locateSignalOnSheet("I(l1)");
    const first = useUiStore.getState().locateRequest?.seq ?? 0;
    await locateSignalOnSheet("I(l1)");
    expect(useUiStore.getState().locateRequest?.seq).toBe(first + 1);
  });

  it("says so when the sheet has nothing by that name", async () => {
    expect(await locateSignalOnSheet("V(gone)")).toBe(false);
    expect(useUiStore.getState().locateRequest).toBeNull();
    const toasts = (useToastStore.getState() as unknown as { toasts: Array<{ message?: string }> })
      .toasts;
    expect(JSON.stringify(toasts)).toContain("V(gone) is not on this sheet");
  });

  it("is what the viewer's click reaches outside VS Code", async () => {
    requestLocate("I(l1)");
    const deadline = Date.now() + 5_000;
    while (!useUiStore.getState().locateRequest && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(useUiStore.getState().locateRequest?.blocks).toEqual(["l1"]);
  });
});
