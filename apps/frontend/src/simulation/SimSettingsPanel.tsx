/**
 * FE-61: SimSettingsPanel — what Ctrl+E ("Open Configuration Parameters") opens.
 *
 * It used to hold only the Solver tab, whose tolerances and method no run read
 * (#493). With that tab gone, the configuration a run does read is the
 * analysis (its `t_end` and `t_step`, which become `--tfinal` and `--dt`) and
 * the initial conditions, which is exactly what the toolbar's "Simulation"
 * button opens. So this opens the same panel, rather than a dialog with nothing
 * in it.
 */
import { AnalysisPanel } from "./AnalysisPanel";

interface Props {
  onClose?: () => void;
}

export function SimSettingsPanel({ onClose }: Props) {
  return <AnalysisPanel onClose={onClose} />;
}

export default SimSettingsPanel;
