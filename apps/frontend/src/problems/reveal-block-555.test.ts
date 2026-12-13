/** #555: a finding followed from either Problems list selects its block on the sheet. */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it } from "vitest";

import { useGraphStore, useUiStore } from "../store";
import { useToastStore } from "../store/toast";
import { revealBlock } from "./reveal-block";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");

describe("revealBlock (#555)", () => {
  beforeEach(() => {
    useGraphStore
      .getState()
      .loadDocument(
        JSON.parse(readFileSync(join(REPO_ROOT, "examples", "buck_converter.gsim_sch"), "utf8")),
      );
    useUiStore.setState({ locateRequest: null });
    useToastStore.setState({ toasts: [] } as never);
  });

  it("asks the canvas to select the block and frame it", () => {
    expect(revealBlock("l1")).toBe(true);
    const request = useUiStore.getState().locateRequest;
    expect(request).toMatchObject({ blocks: ["l1"], wires: [], frame: ["l1"] });
  });

  it("says so when the sheet no longer has the block, and asks for nothing", () => {
    expect(revealBlock("gone")).toBe(false);
    expect(useUiStore.getState().locateRequest).toBeNull();
    const toasts = useToastStore.getState().toasts as Array<{ message?: string } | string>;
    expect(JSON.stringify(toasts)).toContain("gone is not on this sheet");
  });
});
