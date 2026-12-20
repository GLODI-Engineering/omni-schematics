import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProblemsView } from "./ProblemsView";
import { runEventProblems } from "./run-events";

/**
 * #357, from the panel's side: a finding that happened at an instant can take
 * the plot there, and one that did not happen at an instant cannot.
 */
afterEach(cleanup);

const EVENT = {
  rule: "overvoltage",
  target: "DSW",
  severity: "warning",
  time: 3.5e-3,
  value: 420,
  limit: 400,
  unit: "V",
  detail: "",
};

describe("a finding takes the plot to its instant (#357)", () => {
  it("carries the event's own crossing time onto the entry", () => {
    // The interpolated crossing, which is where the marker is drawn -- not the
    // step boundary, so a seek lands on the mark rather than near it.
    const [entry] = runEventProblems([EVENT]);
    expect(entry.time).toBe(3.5e-3);
  });

  it("offers no instant for a finding that has none", () => {
    const [entry] = runEventProblems([{ ...EVENT, time: Number.NaN }]);
    expect(entry.time).toBeUndefined();
  });

  it("shows a button that names the finding, and seeks on a click", () => {
    const onSeek = vi.fn();
    const { getByRole } = render(
      <ProblemsView
        problems={[
          { id: "run-event:0", severity: "warning", summary: "overvoltage", time: 3.5e-3 },
        ]}
        onReveal={() => {}}
        onSeek={onSeek}
      />,
    );
    fireEvent.click(getByRole("button", { name: "Show overvoltage on the plot" }));
    expect(onSeek).toHaveBeenCalledWith(3.5e-3, "overvoltage");
  });

  it("offers nothing to seek on a problem that is not about an instant", () => {
    // A compile note is about a document, not a moment; a button there would
    // take the plot to nowhere in particular.
    const { queryByRole } = render(
      <ProblemsView
        problems={[{ id: "compile:0", severity: "error", summary: "cannot derive R" }]}
        onReveal={() => {}}
        onSeek={() => {}}
      />,
    );
    expect(queryByRole("button", { name: /on the plot/ })).toBeNull();
  });

  it("offers nothing where there is no plot to seek", () => {
    // `onSeek` absent is "this shell has no viewer": the button is not offered
    // rather than offered and inert.
    const { queryByRole } = render(
      <ProblemsView
        problems={[{ id: "run-event:0", severity: "warning", summary: "overvoltage", time: 1e-3 }]}
        onReveal={() => {}}
      />,
    );
    expect(queryByRole("button", { name: /on the plot/ })).toBeNull();
  });

  it("says nothing at all about a run that found nothing", () => {
    // #357's last checkbox: no placeholder that reads as a pass. "No problems."
    // is the panel's own empty state and is about problems, not about rules --
    // there is no "all rules passed", because nothing here knows that.
    const { container, queryByText } = render(
      <ProblemsView problems={runEventProblems([])} onReveal={() => {}} onSeek={() => {}} />,
    );
    expect(container.querySelectorAll(".problems-view__item")).toHaveLength(0);
    expect(queryByText(/passed|no violations|all clear|within limits/i)).toBeNull();
  });
});
