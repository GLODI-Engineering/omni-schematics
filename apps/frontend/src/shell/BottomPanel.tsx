import { useUiStore } from "../store";
import { type BottomTabRegistration, listBottomTabs } from "./registries/BottomTabRegistry";

/** The tabs the panel offers: every registered one, less a hidden Problems tab (#409). */
export function shownBottomTabs(problemsTabShown: boolean): BottomTabRegistration[] {
  const tabs = listBottomTabs();
  return problemsTabShown ? tabs : tabs.filter((tab) => tab.id !== "core.problems");
}

export function BottomPanel() {
  const visible = useUiStore((state) => state.bottomPanelVisible);
  const activeTabId = useUiStore((state) => state.activeBottomTabId);
  const focusBottomTab = useUiStore((state) => state.focusBottomTab);
  const height = useUiStore((state) => state.bottomPanelHeight);
  const setHeight = useUiStore((state) => state.setBottomPanelHeight);
  const problemsTabShown = useUiStore((state) => state.problemsTabShown);
  const tabs = shownBottomTabs(problemsTabShown);
  // Fall back to the first registered tab rather than rendering nothing. An active id with no
  // registration used to take the whole panel with it — including the tab strip, so there was
  // no way to click across to a tab that does exist, and the panel simply never appeared (#170).
  // The id is now typed and guarded, so this is a safety net rather than the fix; it is here
  // because the failure it prevents is a panel the user cannot open and cannot see.
  const tab = tabs.find((entry) => entry.id === activeTabId) ?? tabs[0];

  if (!visible || !tab) {
    return null;
  }

  const Component = tab.component;

  return (
    <section className="bottom-panel" style={{ height }} aria-label="Bottom panel">
      <div className="bottom-panel__tabs">
        {tabs.map((entry) => {
          const badge = entry.badge?.();
          return (
            <button
              key={entry.id}
              type="button"
              className={
                entry.id === activeTabId ? "bottom-panel__tab is-active" : "bottom-panel__tab"
              }
              onClick={() => {
                focusBottomTab(entry.id);
              }}
            >
              <span>{entry.label}</span>
              {badge !== null && badge !== undefined ? (
                <span className="bottom-panel__badge">{badge}</span>
              ) : null}
            </button>
          );
        })}
      </div>
      <div className="bottom-panel__body">
        <Component />
      </div>
      <input
        className="bottom-panel__resize"
        aria-label="Resize bottom panel"
        type="range"
        min={160}
        max={420}
        value={height}
        onChange={(event) => {
          setHeight(Number(event.currentTarget.value));
        }}
      />
    </section>
  );
}
