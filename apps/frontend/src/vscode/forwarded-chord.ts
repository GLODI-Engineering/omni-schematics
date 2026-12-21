/**
 * Replay a keyboard shortcut VS Code claimed, as though it had been typed.
 *
 * A webview only receives a keystroke the workbench did not take first, so every chord VS Code
 * binds at the workbench level — `Ctrl+R` is its recent-files list — never reached the canvas.
 * The extension contributes those chords and relays them as `gsim/forwardedChord`.
 *
 * This turns the chord back into a `keydown` on the focused element, which bubbles to `window`
 * where `KeymapProvider` listens. Replaying the event rather than looking the action up
 * directly is the point: the forwarded keystroke then meets the same context resolution, the
 * same chord-sequence state and the same "is the user typing in a field" guard as a physical
 * one. A second dispatch path would be a second set of rules to keep in step.
 *
 * On the focused element and not on `window` itself, which is what this did until #598: an
 * event dispatched on `window` has `window` as its target, and the typing guard reads
 * `event.target`, so it saw no input and stood down for nothing. It did not show while the
 * chords were dead; the moment they fired, a chord typed into the inspector's text box would
 * have run the canvas action instead.
 */

/** Keymap chord spellings for keys whose `KeyboardEvent.key` differs. */
const KEY_NAMES: Readonly<Record<string, string>> = {
  Left: "ArrowLeft",
  Right: "ArrowRight",
  Up: "ArrowUp",
  Down: "ArrowDown",
  Esc: "Escape",
  Space: " ",
  Del: "Delete",
};

export interface SyntheticChord {
  key: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

/**
 * Split a chord into the event it stands for, or `null` if it is not one keystroke.
 *
 * The keymap also documents mouse gestures and key families (`Ctrl+Click`, `Arrow`), which no
 * single event represents. The extension never forwards those — it contributes keybindings
 * only for real chords — so reaching one here means the two sides disagree, and dispatching a
 * guess would fire an arbitrary action.
 */
export function chordToKeyboardEvent(chord: string): SyntheticChord | null {
  if (chord.includes(",")) return null; // a two-stroke sequence, not one keystroke
  if (/Click|Drag/.test(chord)) return null;

  // Split on `+` while keeping a trailing literal `+` (`Ctrl++` is Ctrl and the plus key).
  const parts = chord.split("+");
  if (parts.length > 1 && parts[parts.length - 1] === "") {
    parts.pop();
    parts[parts.length - 1] = "+";
  }

  const event: SyntheticChord = { key: "", ctrlKey: false, altKey: false, shiftKey: false };
  for (const [index, part] of parts.entries()) {
    const last = index === parts.length - 1;
    if (!last && part === "Ctrl") {
      event.ctrlKey = true;
    } else if (!last && part === "Alt") {
      event.altKey = true;
    } else if (!last && part === "Shift") {
      event.shiftKey = true;
    } else if (last) {
      event.key = KEY_NAMES[part] ?? (part.length === 1 ? part.toLowerCase() : part);
    } else {
      return null; // an unknown modifier: better no action than the wrong one
    }
  }
  if (event.key === "" || event.key === "Arrow") return null;
  return event;
}

/** A field the user types in, where a chord means what the field means. */
function isEditable(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null;
  if (!element || typeof element.tagName !== "string") return false;
  const tag = element.tagName.toUpperCase();
  return (
    tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || element.isContentEditable === true
  );
}

/**
 * What a claimed chord has to do itself when the focus is in a text box (#632).
 *
 * A forwarded chord is a synthetic event, and a synthetic event carries no default action: the
 * browser will not select a field's text for it the way a real `Ctrl+A` would. The keymap's
 * typing guard then correctly stands down, and the keystroke does nothing at all -- which is
 * how claiming `Ctrl+A` would have taken select-all out of every parameter field.
 *
 * So the chords claimed over a text box do the field's own job here, and only those: anything
 * not in this table is left to the keymap, which is where a canvas action belongs.
 */
function doFieldsJob(chord: string, target: EventTarget | null): boolean {
  if (chord !== "Ctrl+A" || !isEditable(target)) return false;
  const field = target as HTMLInputElement & { select?: () => void };
  if (typeof field.select === "function") {
    field.select();
    return true;
  }
  // A contenteditable has no `select`; this is what the browser's own Ctrl+A does to one.
  globalThis.document?.execCommand?.("selectAll");
  return true;
}

/**
 * Dispatch the chord on the focused element, whence it bubbles to the canvas.
 *
 * Returns false if the chord is not a single keystroke.
 */
export function replayForwardedChord(chord: string): boolean {
  const synthetic = chordToKeyboardEvent(chord);
  if (!synthetic) return false;
  if (doFieldsJob(chord, globalThis.document?.activeElement ?? null)) return true;
  // The focused element, so a chord typed while the user is in a text box arrives with that
  // box as its target and the keymap's typing guard can see it. With no document or nothing
  // focused, `window` is the only thing to dispatch on and the guard has nothing to protect.
  const focused = globalThis.document?.activeElement as EventTarget | null;
  const target = focused ?? globalThis;
  target.dispatchEvent(
    new KeyboardEvent("keydown", {
      ...synthetic,
      bubbles: true,
      cancelable: true,
    }),
  );
  return true;
}
