/**
 * FE-61: AnalysisRow — one row in the analyses list, with a type selector and
 * type-specific parameter fields.  Uses ParamExpressionInput for all numeric
 * values so identifiers and `{…}` expressions are accepted.
 *
 * Only the analyses the engine runs are offered: TRAN and OP (#494). AC and DC
 * sweep used to be offered and filled in, then refused at Run, and TRAN had a
 * `uic` checkbox that nothing read -- general-simulator always starts from the
 * deck's initial conditions. A sheet that already holds an AC or DC analysis
 * still shows it, with a note that it does not run, so opening the file loses
 * nothing.
 */
import { ParamExpressionInput } from "../inspector/ParamExpressionInput";

export interface AnalysisData {
  id: string;
  type: string;
  [k: string]: unknown;
}

interface Props {
  analysis: AnalysisData;
  onChange?: (patch: Record<string, unknown>) => void;
  onDelete?: () => void;
  params?: Record<string, number>;
  /** Accepted for callers that pass it; no field offered here names a block. */
  blockIds?: string[];
}

const ANALYSIS_TYPES = ["TRAN", "OP"] as const;

export function AnalysisRow({ analysis, onChange, onDelete, params = {} }: Props) {
  const type = analysis.type;

  const fieldId = (name: string) => `analysis-${analysis.id}-${name}`;

  return (
    <li className="analysis-row">
      <div className="analysis-row__header">
        <fieldset className="analysis-row__type">
          <legend>Type</legend>
          {ANALYSIS_TYPES.map((t) => (
            <label key={t}>
              <input
                type="radio"
                name={`analysis-type-${analysis.id}`}
                value={t}
                checked={type === t}
                onChange={() => onChange?.({ type: t })}
              />
              {t}
            </label>
          ))}
        </fieldset>
        {onDelete && (
          <button type="button" aria-label="Delete analysis" onClick={onDelete}>
            ✕
          </button>
        )}
      </div>

      <div className="analysis-row__fields">
        {type === "TRAN" && (
          <>
            <div className="analysis-row__field">
              <label htmlFor={fieldId("t_end")}>t_end</label>
              <ParamExpressionInput
                id={fieldId("t_end")}
                ariaLabel="t_end"
                value={analysis.t_end as string | number | undefined}
                params={params}
                onChange={(v) => onChange?.({ t_end: v })}
              />
            </div>

            <div className="analysis-row__field">
              <label htmlFor={fieldId("t_step")}>t_step</label>
              <ParamExpressionInput
                id={fieldId("t_step")}
                ariaLabel="t_step"
                value={analysis.t_step as string | number | undefined}
                params={params}
                onChange={(v) => onChange?.({ t_step: v })}
              />
            </div>
          </>
        )}

        {!(ANALYSIS_TYPES as readonly string[]).includes(type) && (
          <p className="analysis-row__error" role="note">
            {type} analysis is kept in the file, but this engine does not run it. Choose TRAN or OP.
          </p>
        )}
        {/* OP has no fields */}
      </div>
    </li>
  );
}

export default AnalysisRow;
