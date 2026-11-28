import { expect, test } from "./fixtures/build";

/**
 * FE-65's signal-dimension overlay, in the browser harness (#259).
 *
 * This spec was the repository's one permanently failing test, and it failed for two different
 * reasons in succession. The first was real: the overlay did not mount, because no signal port
 * declared a width and `CanvasOverlay` returns null when the propagation pass yields nothing.
 * That is fixed — gsim-core gave every signal port a signature — and **measured** rather than
 * assumed: the overlay mounts here, and on `main` with the previous engine bundle too.
 *
 * The second is this spec's own expectation, and it is why the test went on failing after the
 * cause was gone. It set `value: [1, 2, 3]` on a `signal-flow.source.constant` and expected the
 * wires to read `[3]`. **That document cannot exist**: the catalogue declares `source.const`
 * with a `value` of type `number` and `{"out": "[1]"}` — this engine has no vector constant —
 * so an array typed into that field is a value no editor would write and no compiler would
 * read. The overlay saying `[1]` was the overlay being right, and the spec was asserting the
 * width of a circuit nobody can build.
 *
 * A width that depends on a parameter is gsim-core#96. Until that exists there is no vector
 * source to build a genuine mismatch from, so what this asserts is what the engine declares:
 * every wire in this chain carries one scalar, the overlay says so, and the shortcut toggles it
 * off again.
 */

type GensimWindow = typeof globalThis & {
  __gensim_insertBlock?: (type: string) => void;
  __gensim_wire?: (fromType: string, toType: string) => void;
  __gensim_setParamOnFirst?: (type: string, key: string, value: unknown) => void;
};

test.describe("FE-65: signal dimension overlay", () => {
  test("e2e dim: constant → math.gain(k=2) → scope, and every wire reads the width the engine declares", async ({
    appPage,
  }) => {
    await appPage.evaluate(() => {
      const win = window as unknown as GensimWindow;
      win.__gensim_insertBlock?.("signal-flow.source.constant");
      win.__gensim_insertBlock?.("signal-flow.math.gain");
      win.__gensim_insertBlock?.("signal-flow.sink.scope");

      // A scalar, which is the only thing this component can be. The array this spec used to
      // write is not a document the catalogue allows.
      win.__gensim_setParamOnFirst?.("signal-flow.source.constant", "value", 1);
      win.__gensim_setParamOnFirst?.("signal-flow.math.gain", "k", 2);

      win.__gensim_wire?.("signal-flow.source.constant", "signal-flow.math.gain");
      win.__gensim_wire?.("signal-flow.math.gain", "signal-flow.sink.scope");
    });

    // The overlay has no menu. The affordance the application has is the `Ctrl+Alt+D` shortcut
    // in `shell/ShellDialogs.tsx`, which is what `dim-annotation.test.tsx` drives too.
    await appPage.keyboard.press("Control+Alt+KeyD");

    await expect(appPage.getByTestId("canvas-dim-overlay")).toBeVisible();

    // One label per wire, and both read `[1]`. The count is asserted because "every label says
    // [1]" is trivially true of no labels at all -- which is the state this spec spent its
    // whole life in.
    const labels = appPage.locator('[data-testid^="dim-label-"]');
    await expect(labels).toHaveCount(2);
    await expect(labels.first()).toHaveText("[1]");
    await expect(labels.last()).toHaveText("[1]");

    // And it is a toggle: the same shortcut puts it away.
    await appPage.keyboard.press("Control+Alt+KeyD");
    await expect(appPage.getByTestId("canvas-dim-overlay")).toBeHidden();
  });
});
