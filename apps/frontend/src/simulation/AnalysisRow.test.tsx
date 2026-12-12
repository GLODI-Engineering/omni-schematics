import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { AnalysisRow } from "./AnalysisRow";

afterEach(cleanup);

function AnalysisRowHarness({ initialType }: { initialType: string }) {
  const [analysis, setAnalysis] = useState<{ id: string; type: string; [k: string]: unknown }>({
    id: "a1",
    type: initialType,
  });

  return (
    <AnalysisRow
      analysis={analysis}
      blockIds={["V1", "I1", "src1"]}
      onChange={(patch) => setAnalysis((prev) => ({ ...prev, ...patch }))}
    />
  );
}

describe("FE-61: AnalysisRow", () => {
  it("selecting TRAN shows t_end and t_step, and no uic (#494)", () => {
    render(<AnalysisRowHarness initialType="OP" />);
    fireEvent.click(screen.getByRole("radio", { name: "TRAN" }));
    expect(screen.getByText("t_end")).toBeTruthy();
    expect(screen.getByText("t_step")).toBeTruthy();
    expect(screen.queryByText("uic")).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("offers only the analyses the engine runs: TRAN and OP (#494)", () => {
    render(<AnalysisRowHarness initialType="TRAN" />);
    const offered = screen.getAllByRole("radio").map((radio) => radio.getAttribute("value"));
    expect(offered).toEqual(["TRAN", "OP"]);
  });

  it("keeps an AC analysis read from a file, and says it does not run", () => {
    render(<AnalysisRowHarness initialType="AC" />);
    expect(screen.getByRole("note").textContent).toMatch(/AC analysis .* does not run/);
    expect(screen.queryByText("f_start")).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "TRAN" }));
    expect(screen.queryByRole("note")).toBeNull();
  });
});
