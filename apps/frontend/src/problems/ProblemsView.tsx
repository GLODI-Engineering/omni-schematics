import type { ProblemItem } from "./problems-store";

export interface ProblemsViewProps {
  problems: ProblemItem[];
  onReveal: (blockId: string) => void;
  /**
   * Take the plot to an instant (#357). Absent where there is no plot to take
   * anywhere, and the button is then not offered -- the same decision the
   * Browse... button makes about a host that cannot open a dialog.
   */
  onSeek?: (time: number, label: string) => void;
}

export function ProblemsView({ problems, onReveal, onSeek }: ProblemsViewProps) {
  if (problems.length === 0) {
    return <div className="problems-view__empty">No problems.</div>;
  }

  return (
    <div className="problems-view">
      {problems.map((problem) => (
        <div
          key={problem.id}
          className={`problems-view__item severity-${problem.severity}`}
          data-severity={problem.severity}
        >
          <div className="problems-view__summary">{problem.summary}</div>
          <button type="button" onClick={() => problem.blockId && onReveal(problem.blockId)}>
            Reveal
          </button>
          {/* #357: a finding that happened at an instant can be shown on the
              plot. Named for the finding, not just "Show": a panel of these
              reads as a row of identical buttons otherwise, and a screen
              reader hears nothing that tells them apart. */}
          {onSeek && problem.time !== undefined ? (
            <button
              type="button"
              aria-label={`Show ${problem.summary} on the plot`}
              onClick={() => onSeek(problem.time as number, problem.summary)}
            >
              Show on plot
            </button>
          ) : null}
        </div>
      ))}
    </div>
  );
}

export default ProblemsView;
