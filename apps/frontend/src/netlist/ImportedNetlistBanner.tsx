import { useIpcStore } from "../store";

/**
 * Says, persistently, that Run will send an imported deck instead of this sheet (#340).
 *
 * `File > Import SPICE netlist…` sets an override that `shell/run.ts` honours by sending the
 * imported text verbatim — the sheet is not compiled at all. Until this existed, the only things
 * that said so were a toast, which is gone in seconds, and the Netlist tab's own header, which
 * **VS Code never renders**: `App` pins the hosted surface to `core.schematic`, so the one place
 * that announced the override and offered to clear it was unreachable in the shipped editor.
 *
 * What was left on screen was a schematic that is no longer what Run simulates, and no gesture
 * to undo that short of reloading the editor.
 *
 * It lives above the active surface rather than inside the canvas because the override is a
 * property of the *run*, not of the drawing: it applies whichever surface you are looking at.
 */
export function ImportedNetlistBanner() {
  const importedNetlist = useIpcStore((state) => state.importedNetlist);
  const name = useIpcStore((state) => state.importedNetlistName);
  const setImportedNetlist = useIpcStore((state) => state.setImportedNetlist);

  if (importedNetlist === null) {
    return null;
  }

  const lines = importedNetlist.split("\n").length;

  return (
    // <output> carries an implicit role="status", so the override is announced to a screen
    // reader when it appears without a redundant ARIA role.
    <output className="imported-netlist-banner" data-testid="imported-netlist-banner">
      <span className="imported-netlist-banner__text">
        Run will simulate <strong>{name ?? "an imported netlist"}</strong> ({lines} lines), not this
        sheet.
      </span>
      <button
        type="button"
        className="imported-netlist-banner__clear"
        onClick={() => setImportedNetlist(null)}
      >
        Use the sheet again
      </button>
    </output>
  );
}

export default ImportedNetlistBanner;
