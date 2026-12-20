import { useState } from "react";

/**
 * A parameter the catalogue types `path`: a text box, and a Browse... button
 * where there is a host to open a dialog (#107).
 *
 * The text box is the primary editor and is never taken away. A path may name
 * a file that does not exist yet, a capture on a mounted share, or a file the
 * person has written down but not produced -- all of which a dialog refuses
 * and a text box accepts. The button is a convenience over the top of it, not
 * the way in.
 *
 * `browse` is `null` wherever no dialog can be opened: the browser harness,
 * vitest, a webview with no extension host. The button is then absent rather
 * than present and inert, which is the same decision `BuildPlanEditor` makes
 * about `readSource`.
 */
interface PathInputProps {
  label: string;
  value: string | undefined;
  onCommit: (value: string) => void;
  /** Ask for a file and resolve to an absolute path, or `null` if nothing was chosen. */
  browse: (() => Promise<string | null>) | null;
}

export function PathInput({ label, value, onCommit, browse }: PathInputProps) {
  const [draft, setDraft] = useState(value ?? "");
  const [busy, setBusy] = useState(false);

  async function pick() {
    if (browse === null || busy) return;
    // Guards a second dialog while the first is open: the button stays
    // clickable under a modal in some window managers, and two dialogs
    // answering into one field is a race whose loser silently wins.
    setBusy(true);
    try {
      const picked = await browse();
      if (picked === null) return; // Cancelled: the field keeps what it had.
      setDraft(picked);
      onCommit(picked);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="inspector-field inspector-field--path">
      <label className="inspector-field__path">
        <span>{label}</span>
        <input
          className="inspector-field__input"
          value={draft}
          onChange={(event) => {
            setDraft(event.currentTarget.value);
          }}
          onBlur={() => {
            onCommit(draft);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              onCommit(draft);
              (event.currentTarget as HTMLInputElement).blur();
            }
          }}
        />
      </label>
      {browse !== null ? (
        <button
          type="button"
          className="inspector-field__browse"
          disabled={busy}
          // Named for the field it fills, not just "Browse": an inspector can
          // show several paths at once, and a screen reader reading three
          // identical buttons says nothing about which is which. The #498
          // lesson, where a menu entry announced itself without naming the
          // analysis it would continue.
          aria-label={`Choose a file for ${label}`}
          onClick={() => {
            void pick();
          }}
        >
          Browse...
        </button>
      ) : null}
      {/* True of the type, not of one component, so it is said here rather
          than left to each catalogue entry's description: the schema defines
          `path` as resolved from the directory the simulation runs in. That
          directory is not the sheet's, which is the part that surprises
          people -- and the dialog sidesteps it by returning an absolute path,
          so this is really about the text box. */}
      <span className="inspector-field__hint">
        A relative path is resolved from the directory the simulation runs in, not the folder the
        sheet is in.
      </span>
    </div>
  );
}

export default PathInput;
