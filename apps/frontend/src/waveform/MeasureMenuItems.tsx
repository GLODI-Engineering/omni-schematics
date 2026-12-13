/**
 * The viewer's Measure entries (#503): a heading naming the signal, and one button per choice.
 * Shared by the signal list's menu and a trace's menu in the legend, and styled as they are.
 */
import type { MeasureWindow } from "../simulation/quick-measure-choices";
import { MEASURE_CHOICES, requestMeasure } from "./measure-request";

export function MeasureMenuItems({
  signalName,
  window,
  onDone,
}: {
  signalName: string;
  window?: MeasureWindow;
  onDone: () => void;
}) {
  return (
    <>
      <span className="signal-browser__context-menu-empty" role="presentation">
        Measure {signalName}
      </span>
      {MEASURE_CHOICES.map((choice) => (
        <button
          key={choice.id}
          type="button"
          className="signal-browser__context-menu-item signal-browser__context-menu-item--measure"
          role="menuitem"
          data-measure={choice.id}
          onClick={() => {
            requestMeasure(choice.id, signalName, window);
            onDone();
          }}
        >
          {choice.label}
        </button>
      ))}
    </>
  );
}
