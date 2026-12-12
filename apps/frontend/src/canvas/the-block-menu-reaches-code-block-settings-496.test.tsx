/**
 * #496: a code block's parameters, source and build step were reachable only by F8, Ctrl+B and
 * the command palette. The block menu now names them.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ContextMenu } from "./ContextMenu";

const base = { open: true, x: 10, y: 10, currentTier: "", onSelectTier: () => {} };

describe("the block menu (#496)", () => {
  it("opens for a block with a single fidelity tier when it has entries", () => {
    render(
      <ContextMenu
        {...base}
        tiers={[]}
        items={[{ label: "Parameters…", onSelect: () => {} }]}
        onClose={() => {}}
      />,
    );
    expect(screen.getByRole("menuitem", { name: "Parameters…" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: /Change fidelity/ })).toBeNull();
  });

  it("runs the chosen entry and closes", () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();
    render(
      <ContextMenu
        {...base}
        tiers={["ideal", "level1"]}
        items={[{ label: "Build settings…", onSelect }]}
        onClose={onClose}
      />,
    );
    fireEvent.click(screen.getByRole("menuitem", { name: "Build settings…" }));
    expect(onSelect).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
    // The fidelity submenu is still offered beside the new entries.
    expect(screen.getByRole("menuitem", { name: /Change fidelity/ })).toBeTruthy();
  });

  it("still draws nothing with no entries and one tier", () => {
    const { container } = render(<ContextMenu {...base} tiers={["ideal"]} onClose={() => {}} />);
    expect(container.innerHTML).toBe("");
  });
});
