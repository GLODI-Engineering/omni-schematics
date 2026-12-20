import { registerActivity } from "../shell/registries/ActivityRegistry";
import { registerBottomTab } from "../shell/registries/BottomTabRegistry";
import { useIpcStore } from "../store";
import { requestSeekToEvent } from "../waveform/seek-to-event";
import { ProblemsView } from "./ProblemsView";
import { revealBlock } from "./reveal-block";

let registered = false;

function SharedProblemsPanel() {
  const problems = useIpcStore((state) =>
    state.problems.map((problem) => ({
      id: problem.id,
      severity: problem.severity,
      summary: problem.message,
      // #555: the block the finding is about. It was the problem's id, which is never a block's.
      blockId: problem.blockId,
      // #357: the instant, for the findings that have one.
      time: problem.time,
    })),
  );

  return (
    <ProblemsView
      problems={problems}
      onReveal={(blockId) => revealBlock(blockId)}
      onSeek={(time) => requestSeekToEvent(time)}
    />
  );
}

export function registerProblemsSurface(): void {
  if (registered) {
    return;
  }
  registerActivity({
    id: "core.problems",
    label: "Problems",
    icon: "⚠",
    component: SharedProblemsPanel,
    order: 40,
  });
  registerBottomTab({
    id: "core.problems",
    label: "Problems",
    component: SharedProblemsPanel,
    order: 40,
    badge: () => useIpcStore.getState().problems.length,
  });
  registered = true;
}

export default registerProblemsSurface;
