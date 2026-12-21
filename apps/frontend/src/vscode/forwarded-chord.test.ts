import { describe, expect, it, vi } from "vitest";

import { chordToKeyboardEvent, replayForwardedChord } from "./forwarded-chord";

describe("a forwarded chord becomes the keystroke it stands for", () => {
  it("reads modifiers and the key", () => {
    // Ctrl+R is the one that prompted this: VS Code's recent-files list was eating it, so
    // rotation never happened.
    expect(chordToKeyboardEvent("Ctrl+R")).toEqual({
      key: "r",
      ctrlKey: true,
      altKey: false,
      shiftKey: false,
    });
    expect(chordToKeyboardEvent("Ctrl+Shift+R")).toMatchObject({
      key: "r",
      ctrlKey: true,
      shiftKey: true,
    });
    expect(chordToKeyboardEvent("F5")).toMatchObject({ key: "F5", ctrlKey: false });
    expect(chordToKeyboardEvent("Ctrl+Shift+Tab")).toMatchObject({
      key: "Tab",
      ctrlKey: true,
      shiftKey: true,
    });
  });

  it("keeps a trailing plus as the key, not a separator", () => {
    // `Ctrl++` is Ctrl and the plus key. Splitting on "+" naively leaves an empty key and
    // dispatches a keystroke with no key at all.
    expect(chordToKeyboardEvent("Ctrl++")).toMatchObject({ key: "+", ctrlKey: true });
    expect(chordToKeyboardEvent("Ctrl+-")).toMatchObject({ key: "-", ctrlKey: true });
  });

  it("spells the keys whose event name differs", () => {
    expect(chordToKeyboardEvent("Ctrl+Alt+Left")).toMatchObject({
      key: "ArrowLeft",
      ctrlKey: true,
      altKey: true,
    });
    expect(chordToKeyboardEvent("Esc")).toMatchObject({ key: "Escape" });
  });

  it("refuses anything that is not a single keystroke", () => {
    // The keymap documents the whole input surface. None of these is one event, and
    // dispatching a guess would fire an arbitrary action.
    for (const chord of [
      "Ctrl+Click",
      "Shift+Drag",
      "Arrow",
      "Ctrl+Shift+Arrow",
      "Ctrl+.,Ctrl+.",
      "",
    ]) {
      expect(chordToKeyboardEvent(chord), chord).toBeNull();
    }
  });

  it("dispatches on window, where the canvas listens", () => {
    const seen: KeyboardEvent[] = [];
    const listener = (event: Event) => seen.push(event as KeyboardEvent);
    globalThis.addEventListener("keydown", listener);
    try {
      expect(replayForwardedChord("Ctrl+R")).toBe(true);
      expect(seen).toHaveLength(1);
      expect(seen[0].key).toBe("r");
      expect(seen[0].ctrlKey).toBe(true);
      expect(seen[0].cancelable).toBe(true);
    } finally {
      globalThis.removeEventListener("keydown", listener);
    }
  });

  it("arrives at the focused field, so the keymap's typing guard can see it", () => {
    // #598 made the chords fire for the first time. Dispatched on `window`, as this did, the
    // event's target is `window` and the "is the user typing" guard in `KeymapProvider` reads
    // an input it cannot see -- so a chord typed into a text box would have run the canvas
    // action instead of being left alone.
    const input = document.createElement("input");
    document.body.append(input);
    input.focus();
    const seen: EventTarget[] = [];
    const listener = (event: Event) => seen.push(event.target as EventTarget);
    globalThis.addEventListener("keydown", listener);
    try {
      expect(replayForwardedChord("Ctrl+G")).toBe(true);
      expect(seen).toHaveLength(1);
      // It still reaches the window listener -- it bubbles -- but as the input's event.
      expect(seen[0]).toBe(input);
    } finally {
      globalThis.removeEventListener("keydown", listener);
      input.remove();
    }
  });

  it("selects the field's own text when Ctrl+A is typed into one", () => {
    // #632: claiming Ctrl+A gives the canvas its select-all, and would have taken select-all
    // out of every parameter field -- a synthetic event has no default action, so the keymap
    // standing down (rightly) would leave the keystroke doing nothing at all.
    const input = document.createElement("input");
    input.value = "100k";
    document.body.append(input);
    input.focus();
    const listener = vi.fn();
    globalThis.addEventListener("keydown", listener);
    try {
      expect(replayForwardedChord("Ctrl+A")).toBe(true);
      expect(input.selectionStart).toBe(0);
      expect(input.selectionEnd).toBe(4);
      // And the canvas never hears it: selecting every block is not what the user asked for.
      expect(listener).not.toHaveBeenCalled();
    } finally {
      globalThis.removeEventListener("keydown", listener);
      input.remove();
    }
  });

  it("sends Ctrl+A to the canvas when the focus is not in a field", () => {
    (document.activeElement as HTMLElement | null)?.blur?.();
    const seen: KeyboardEvent[] = [];
    const listener = (event: Event) => seen.push(event as KeyboardEvent);
    globalThis.addEventListener("keydown", listener);
    try {
      expect(replayForwardedChord("Ctrl+A")).toBe(true);
      expect(seen).toHaveLength(1);
      expect(seen[0].key).toBe("a");
    } finally {
      globalThis.removeEventListener("keydown", listener);
    }
  });

  it("dispatches nothing for a chord it cannot represent", () => {
    const listener = vi.fn();
    globalThis.addEventListener("keydown", listener);
    try {
      expect(replayForwardedChord("Ctrl+Click")).toBe(false);
      expect(listener).not.toHaveBeenCalled();
    } finally {
      globalThis.removeEventListener("keydown", listener);
    }
  });
});
