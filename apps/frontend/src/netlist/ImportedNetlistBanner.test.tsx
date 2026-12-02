import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { useIpcStore } from "../store";
import { ImportedNetlistBanner } from "./ImportedNetlistBanner";

/**
 * #340: an imported deck replaces the sheet for the next Run, and nothing on screen said so.
 *
 * The Netlist tab said it and offered to clear it, but `App` pins the hosted surface to
 * `core.schematic`, so in VS Code that tab is never rendered — the announcement and the undo
 * were both unreachable in the shipped editor.
 */

const DECK = "* two lines\nV1 in 0 DC 5\n";

describe("the imported-netlist banner", () => {
  beforeEach(() => {
    useIpcStore.getState().setImportedNetlist(null);
  });

  it("says nothing when the sheet is what Run will simulate", () => {
    const { container } = render(<ImportedNetlistBanner />);
    expect(container.firstChild).toBeNull();
  });

  it("names the deck that superseded the sheet", () => {
    useIpcStore.getState().setImportedNetlist(DECK, "buck.cir");
    render(<ImportedNetlistBanner />);
    const banner = screen.getByTestId("imported-netlist-banner");
    expect(banner.textContent).toContain("buck.cir");
    // "not this sheet" is the part a user has to see: the canvas is still showing the schematic.
    expect(banner.textContent).toContain("not this sheet");
  });

  it("still says so when the deck arrived without a name", () => {
    useIpcStore.getState().setImportedNetlist(DECK);
    render(<ImportedNetlistBanner />);
    expect(screen.getByTestId("imported-netlist-banner").textContent).toContain(
      "an imported netlist",
    );
  });

  it("clears the override, so Run uses the sheet again", () => {
    useIpcStore.getState().setImportedNetlist(DECK, "buck.cir");
    render(<ImportedNetlistBanner />);
    fireEvent.click(screen.getByText("Use the sheet again"));
    expect(useIpcStore.getState().importedNetlist).toBeNull();
    expect(screen.queryByTestId("imported-netlist-banner")).toBeNull();
  });

  it("never keeps the name after the text is gone, even if one is passed", () => {
    // A stale name would make the banner announce a deck that is no longer overriding
    // anything — the same class of lie this issue is about. The name is passed explicitly
    // here on purpose: with a bare `setImportedNetlist(null)` the parameter default clears
    // it anyway, so the assertion would pass whether or not the invariant were enforced.
    useIpcStore.getState().setImportedNetlist(DECK, "buck.cir");
    useIpcStore.getState().setImportedNetlist(null, "stale.cir");
    expect(useIpcStore.getState().importedNetlistName).toBeNull();
  });
});
