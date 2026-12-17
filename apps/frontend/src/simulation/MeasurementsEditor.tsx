/**
 * The Measurements panel of the Simulation editor (#492): one row per `simulation.measurements`
 * entry, and the same list as text, kept in step both ways.
 *
 * - A row has the name, the type (gsim-core's measurement table), a picker for the signal it
 *   reads (gsim-core's `producedSignals` for this sheet), the window, the type's other fields,
 *   and the last run's result.
 * - The text view is the engine's own syntax, one measurement a line, written and read by
 *   gsim-core. A line that does not read shows the engine's message and column; the rows of
 *   every line that does are kept, and so is the row a bad line was editing.
 */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { type NetOfPorts, staleReferenceFix } from "../canvas/edges/rename-references";
import { compileSchematic } from "../engine/engine";
import type { Measurement, MeasurementType, Simulation } from "../model/types";
import { parseSpiceNumber } from "../netlist/spice-number";
import { useParamEngine } from "../params/readout";
import { internalSignalsOf, labelOf, signalLabelsFor } from "../results/signal-labels";
import type { RunProvenance } from "../shell/run-host";
import { useGraphStore, useIpcStore, useUiStore } from "../store";
import {
  MEASUREMENT_TYPES,
  type MeasurementField,
  type MeasurementTextError,
  WINDOW_FIELDS,
  freshMeasurementName,
  measurementSpec,
  measurementsToText,
  parseMeasurementsText,
  producedSignalsOf,
} from "./measurements-text";

function writeMeasurements(entries: Measurement[]): void {
  const graph = useGraphStore.getState();
  const current: Simulation = graph.document.model.simulation;
  graph.transact("edit measurements", () => {
    graph.setSimulation({ ...current, measurements: entries });
  });
}

/** What a typed field value is stored as: a number when it reads as one, else the text. */
/**
 * What a typed field value is stored as. A measurement's values are plain numbers (format spec
 * section 13.7), so `4m` is stored as 0.004, read with the netlist's own number grammar; text
 * that is not a number is kept as typed, for the compile to name what is wrong with it.
 */
function fieldValue(field: MeasurementField, text: string): number | string {
  const trimmed = text.trim();
  if (field.form === "signal" || field.form === "choice") return trimmed;
  return parseSpiceNumber(trimmed)?.value ?? trimmed;
}

function withField(entry: Measurement, name: string, value: number | string | null): Measurement {
  const next: Measurement = { ...entry };
  if (value === null || value === "") delete next[name];
  else next[name] = value;
  return next;
}

function formatResult(value: number | null, unit: string): string {
  if (value === null) return "—";
  const text =
    Math.abs(value) >= 1e-3 && Math.abs(value) < 1e6
      ? value.toPrecision(6)
      : value.toExponential(4);
  return unit ? `${Number(text)} ${unit}` : String(Number(text));
}

/** Where the signal list sits, in viewport pixels: under the field, or above it. */
export interface ListPlace {
  left: number;
  width: number;
  maxHeight: number;
  top?: number;
  bottom?: number;
}

const LIST_MAX_HEIGHT = 220;
const LIST_GAP = 2;
const VIEWPORT_MARGIN = 8;

/** Under the field when the list fits there or there is more room below, else above it. */
export function placeList(
  rect: { left: number; top: number; bottom: number; width: number },
  viewportHeight: number,
): ListPlace {
  const below = viewportHeight - rect.bottom - LIST_GAP - VIEWPORT_MARGIN;
  const above = rect.top - LIST_GAP - VIEWPORT_MARGIN;
  const base = { left: rect.left, width: rect.width };
  if (below >= LIST_MAX_HEIGHT || below >= above) {
    return { ...base, top: rect.bottom + LIST_GAP, maxHeight: Math.min(LIST_MAX_HEIGHT, below) };
  }
  return {
    ...base,
    bottom: viewportHeight - rect.top + LIST_GAP,
    maxHeight: Math.min(LIST_MAX_HEIGHT, above),
  };
}

/** The drawn label of each signal (`Am1.i` for `am_i`), keyed by the engine name in lower case. */
type SignalLabels = Readonly<Record<string, string>>;

/**
 * The engine name a typed text stands for: a drawn label resolves to the signal it labels, so a
 * user who types `Am1.i` stores `am_i`, the spelling the compile reads (#594). Anything else is
 * kept as typed.
 */
export function signalOfText(
  text: string,
  signals: readonly string[] | null,
  labels: SignalLabels,
): string {
  const needle = text.trim().toLowerCase();
  if (needle === "") return "";
  for (const signal of signals ?? []) {
    if (signal.toLowerCase() === needle) return signal;
  }
  for (const signal of signals ?? []) {
    if (labelOf(labels, signal).toLowerCase() === needle) return signal;
  }
  return text.trim();
}

interface RowProps {
  entry: Measurement;
  signals: readonly string[] | null;
  /** The signals the picker lists: `signals` less the parts' internal cards (#595). */
  offered: readonly string[] | null;
  labels: SignalLabels;
  /** The compile's net map, for the stale-reference fix (#538). */
  nets?: readonly NetOfPorts[] | null;
  result: string | null;
  onChange: (entry: Measurement) => void;
  onDelete: () => void;
}

/**
 * The signal a measurement reads: free text, with the sheet's produced signals (gsim-core's
 * `producedSignals`) offered as a list under the field that narrows as you type. Each signal is
 * offered and shown by its drawn label, `Am1.i` rather than `sensor-current-3f2a…_i` (#594);
 * the document keeps the engine's name, which is what the compile reads. Drawn in the
 * page rather than as a `<datalist>`, whose popup is the browser's own and differs between
 * VS Code builds.
 *
 * The list is portalled to `document.body` and placed with `position: fixed` from the field's
 * rectangle, so the dialog's scrolling content does not clip it (#522); it opens above the
 * field when there is more room there.
 */
function SignalPicker({
  label,
  title,
  placeholder,
  value,
  signals,
  offered: listed,
  labels,
  onChange,
}: {
  label: string;
  title: string;
  placeholder: string;
  value: string;
  signals: readonly string[] | null;
  offered: readonly string[] | null;
  labels: SignalLabels;
  onChange: (signal: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  // What is being typed, shown as typed: a typed engine name must not turn into its label under
  // the cursor. Out of focus the field shows the stored signal's label.
  const [typing, setTyping] = useState<string | null>(null);
  const listId = useId();
  const shownText = typing ?? labelOf(labels, value);
  const needle = shownText.trim().toLowerCase();
  const all = listed ?? [];
  const matches = all.filter(
    (signal) =>
      signal.toLowerCase().includes(needle) ||
      labelOf(labels, signal).toLowerCase().includes(needle),
  );
  // An exact match still shows the rest, so the list is a picker and not only a completion.
  const offered = matches.length === 1 && matches[0] === value ? all : matches;
  const shown = open && offered.length > 0;
  const anchorRef = useRef<HTMLSpanElement>(null);
  const [place, setPlace] = useState<ListPlace | null>(null);
  useLayoutEffect(() => {
    if (!shown) return;
    const update = () => {
      const rect = anchorRef.current?.getBoundingClientRect();
      if (rect) setPlace(placeList(rect, window.innerHeight));
    };
    update();
    // Capture, so a scroll of the dialog's own content moves the list with its field.
    window.addEventListener("scroll", update, true);
    window.addEventListener("resize", update);
    return () => {
      window.removeEventListener("scroll", update, true);
      window.removeEventListener("resize", update);
    };
  }, [shown]);
  const choose = (signal: string) => {
    onChange(signal);
    setTyping(null);
    setOpen(false);
  };
  return (
    <span className="signal-picker" ref={anchorRef}>
      <input
        aria-label={label}
        title={title}
        className="measurements-row__field measurements-row__field--signal"
        placeholder={placeholder}
        value={shownText}
        onFocus={() => setOpen(true)}
        onBlur={() => {
          setOpen(false);
          setTyping(null);
        }}
        onChange={(event) => {
          setTyping(event.target.value);
          onChange(signalOfText(event.target.value, signals, labels));
          setActive(0);
          setOpen(true);
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            setOpen(true);
            setActive((i) => Math.min(i + 1, offered.length - 1));
          } else if (event.key === "ArrowUp") {
            event.preventDefault();
            setActive((i) => Math.max(i - 1, 0));
          } else if (event.key === "Enter" && shown) {
            event.preventDefault();
            const pick = offered[active];
            if (pick) choose(pick);
          } else if (event.key === "Escape") {
            setOpen(false);
          }
        }}
      />
      <button
        type="button"
        tabIndex={-1}
        aria-label={`${label}: show signals`}
        className="signal-picker__toggle"
        onMouseDown={(event) => {
          event.preventDefault();
          setOpen((o) => !o);
        }}
      >
        ▾
      </button>
      {shown
        ? createPortal(
            <ul
              id={listId}
              aria-label={`${label} signals`}
              className="signal-picker__list"
              style={
                place
                  ? {
                      left: `${place.left}px`,
                      minWidth: `${place.width}px`,
                      maxHeight: `${place.maxHeight}px`,
                      ...(place.top === undefined
                        ? { bottom: `${place.bottom}px` }
                        : { top: `${place.top}px` }),
                    }
                  : { visibility: "hidden" }
              }
            >
              {offered.map((signal, index) => (
                <li key={signal}>
                  <button
                    type="button"
                    tabIndex={-1}
                    aria-selected={index === active}
                    className={
                      index === active ? "signal-picker__option is-active" : "signal-picker__option"
                    }
                    onMouseDown={(event) => {
                      // Before the input's blur closes the list.
                      event.preventDefault();
                      choose(signal);
                    }}
                  >
                    {labelOf(labels, signal)}
                    {labelOf(labels, signal) === signal ? null : (
                      <span className="signal-picker__engine-name"> {signal}</span>
                    )}
                  </button>
                </li>
              ))}
            </ul>,
            document.body,
          )
        : null}
    </span>
  );
}

function FieldInput({
  entry,
  field,
  signals,
  offered,
  labels,
  onChange,
}: {
  entry: Measurement;
  field: MeasurementField;
  signals: readonly string[] | null;
  offered: readonly string[] | null;
  labels: SignalLabels;
  onChange: (entry: Measurement) => void;
}) {
  // What is being typed, shown as typed while the field has focus: `4m` is stored as 0.004,
  // and the field must not turn into "0.004" under the cursor.
  const [typing, setTyping] = useState<string | null>(null);
  const value = entry[field.name];
  const label = `${entry.name} ${field.name}`;
  if (field.form === "choice") {
    return (
      <select
        aria-label={label}
        title={field.doc}
        value={value === undefined ? "" : String(value)}
        onChange={(event) => onChange(withField(entry, field.name, event.target.value || null))}
      >
        <option value="">—</option>
        {(field.choices ?? []).map((choice) => (
          <option key={choice} value={choice}>
            {choice}
          </option>
        ))}
      </select>
    );
  }
  if (field.form === "signal") {
    return (
      <SignalPicker
        label={label}
        title={field.doc}
        placeholder={field.required ? `${field.name} (required)` : field.name}
        value={value === undefined ? "" : String(value)}
        signals={signals}
        offered={offered}
        labels={labels}
        onChange={(signal) => onChange(withField(entry, field.name, signal))}
      />
    );
  }
  return (
    <input
      aria-label={label}
      title={field.doc}
      className={`measurements-row__field measurements-row__field--${field.form}`}
      placeholder={field.required ? `${field.name} (required)` : field.name}
      value={typing ?? (value === undefined ? "" : String(value))}
      onChange={(event) => {
        setTyping(event.target.value);
        onChange(withField(entry, field.name, fieldValue(field, event.target.value)));
      }}
      onBlur={() => setTyping(null)}
    />
  );
}

function MeasurementRow({
  entry,
  signals,
  offered,
  labels,
  nets,
  result,
  onChange,
  onDelete,
}: RowProps) {
  const spec = measurementSpec(entry.type);
  const fields = spec?.fields ?? [];
  const out = fields.find((field) => field.name === "out");
  const windowFields = fields.filter((field) =>
    (WINDOW_FIELDS as readonly string[]).includes(field.name),
  );
  const others = fields.filter(
    (field) => field !== out && !(WINDOW_FIELDS as readonly string[]).includes(field.name),
  );
  const signalMissing =
    typeof entry.out === "string" &&
    signals !== null &&
    entry.out !== "" &&
    !signals.includes(entry.out);
  // #539: the measurement a refused run named, drawn flagged until the dialog closes.
  const flag = useUiStore((state) =>
    state.simulationDialog?.flag?.measurement === entry.name ? state.simulationDialog.flag : null,
  );
  const flagged = flag !== null;
  // #538: the one-click repair of a reference the sheet no longer produces.
  const fix =
    signalMissing && signals !== null
      ? staleReferenceFix(String(entry.out), signals, nets ?? undefined)
      : null;

  return (
    <tr
      className={`measurements-row${
        flag?.added ? " measurements-row--added" : flagged ? " measurements-row--flagged" : ""
      }`}
      data-measurement={entry.name}
      ref={(row) => {
        if (!flagged || !row) return;
        row.scrollIntoView?.({ block: "nearest" });
        // #503: a row added from the drawing puts the cursor where only the user can answer.
        if (flag?.added && flag.field && !row.contains(globalThis.document.activeElement)) {
          row.querySelector<HTMLElement>(`[aria-label="${entry.name} ${flag.field}"]`)?.focus();
        }
      }}
    >
      <td>
        <input
          aria-label="Measurement name"
          className="measurements-row__name"
          value={entry.name}
          onChange={(event) => onChange({ ...entry, name: event.target.value })}
        />
      </td>
      <td>
        <select
          aria-label={`${entry.name} type`}
          title={spec?.doc}
          value={entry.type}
          onChange={(event) => {
            // Keep only the fields the new type also takes.
            const nextSpec = measurementSpec(event.target.value);
            const keep = new Set(nextSpec?.fields.map((field) => field.name) ?? []);
            const next: Measurement = {
              name: entry.name,
              type: event.target.value as MeasurementType,
            };
            for (const [key, value] of Object.entries(entry)) {
              if (key !== "name" && key !== "type" && keep.has(key)) next[key] = value;
            }
            onChange(next);
          }}
        >
          {MEASUREMENT_TYPES.map((type) => (
            <option key={type.type} value={type.type} title={type.doc}>
              {type.type}
            </option>
          ))}
        </select>
      </td>
      <td>
        {out ? (
          <FieldInput
            entry={entry}
            field={out}
            signals={signals}
            offered={offered}
            labels={labels}
            onChange={onChange}
          />
        ) : null}
        {signalMissing ? (
          <span className="measurements-row__warning" role="note">
            not a signal this sheet produces
            {fix ? (
              <>
                {" "}
                <button
                  type="button"
                  className="measurements-row__fix"
                  onClick={() => onChange({ ...entry, out: fix })}
                >
                  Use {labelOf(labels, fix)}
                </button>
              </>
            ) : null}
          </span>
        ) : null}
      </td>
      <td className="measurements-row__window">
        {windowFields.map((field) => (
          <FieldInput
            key={field.name}
            entry={entry}
            field={field}
            signals={signals}
            offered={offered}
            labels={labels}
            onChange={onChange}
          />
        ))}
      </td>
      <td className="measurements-row__others">
        {others.map((field) => (
          <span key={field.name} className="measurements-row__other">
            <span>{field.name}</span>
            <FieldInput
              entry={entry}
              field={field}
              signals={signals}
              offered={offered}
              labels={labels}
              onChange={onChange}
            />
          </span>
        ))}
      </td>
      <td className="measurements-row__result" aria-label={`${entry.name} result`}>
        {result ?? ""}
      </td>
      <td>
        <button type="button" aria-label={`Delete ${entry.name}`} onClick={onDelete}>
          ✕
        </button>
      </td>
    </tr>
  );
}

/** Rows a bad line was editing stay: the line's first word names the row it was. */
function keepEditedRows(
  parsed: Measurement[],
  errors: MeasurementTextError[],
  text: string,
  before: readonly Measurement[],
): Measurement[] {
  if (errors.length === 0) return parsed;
  const lines = text.split("\n");
  const out = [...parsed];
  for (const error of errors) {
    const name = lines[error.line - 1]?.trim().split(/\s+/)[0];
    const previous = before.find((entry) => entry.name === name);
    if (previous && !out.some((entry) => entry.name === previous.name)) out.push(previous);
  }
  // In the order the text has them, which is the order the engine runs them.
  const order = (entry: Measurement) =>
    lines.findIndex((line) => line.trim().split(/\s+/)[0] === entry.name);
  return out.sort((a, b) => order(a) - order(b));
}

export function MeasurementsEditor() {
  const engine = useParamEngine();
  const model = useGraphStore((state) => state.document.model);
  const entries: Measurement[] = useMemo(
    () => model.simulation.measurements ?? [],
    [model.simulation.measurements],
  );
  const runResults = useIpcStore((state) => state.runMeasurements);
  const textId = useId();

  // The sheet's own measurements are left out of `producedSignals`' compile, so editing a row
  // does not change the picker; key it on the model without them.
  const modelKey = useMemo(
    () =>
      JSON.stringify({
        ...model,
        simulation: { ...model.simulation, measurements: undefined },
      }),
    [model],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: keyed on modelKey on purpose.
  const signals = useMemo(
    () => (engine ? producedSignalsOf(engine, model) : null),
    [engine, modelKey],
  );

  // The compile's provenance: its net map, for the stale-reference fix (#538), and the drawn
  // label of each signal, for the picker (#594).
  // biome-ignore lint/correctness/useExhaustiveDependencies: keyed on modelKey on purpose.
  const provenance = useMemo((): RunProvenance | null => {
    if (!engine) return null;
    try {
      const bare = { ...model, simulation: { ...model.simulation, measurements: [], rules: [] } };
      return (compileSchematic(engine, bare).provenance as RunProvenance | null) ?? null;
    } catch {
      return null;
    }
  }, [engine, modelKey]);
  const nets = (provenance as { nets?: NetOfPorts[] } | null)?.nets ?? null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: keyed on modelKey on purpose.
  const labels = useMemo(() => signalLabelsFor(model, provenance), [provenance, modelKey]);
  // #595: the picker does not offer a part's internal cards (`vm_p`, `is_u`); one typed by hand
  // is still a signal the sheet produces, so the full list stays the check.
  const offered = useMemo(() => {
    if (signals === null) return null;
    const internal = internalSignalsOf(provenance);
    return signals.filter((signal) => !internal.has(signal.toLowerCase()));
  }, [signals, provenance]);

  // The text view: the document's list as text, unless the person is mid-edit in it.
  const [draft, setDraft] = useState<string | null>(null);
  const committed = useRef(JSON.stringify(entries));
  useEffect(() => {
    const now = JSON.stringify(entries);
    if (now !== committed.current) {
      committed.current = now;
      setDraft(null);
    }
  }, [entries]);

  const text = draft ?? (engine ? measurementsToText(engine, entries) : "");
  const errors = useMemo(
    () => (engine && draft !== null ? parseMeasurementsText(engine, draft, signals).errors : []),
    [engine, draft, signals],
  );

  const commit = (next: Measurement[]) => {
    committed.current = JSON.stringify(next);
    writeMeasurements(next);
  };

  const onText = (value: string) => {
    setDraft(value);
    if (!engine) return;
    const parsed = parseMeasurementsText(engine, value, signals);
    const next = keepEditedRows(parsed.entries, parsed.errors, value, entries);
    if (JSON.stringify(next) !== committed.current) commit(next);
  };

  const onRow = (index: number, entry: Measurement) => {
    setDraft(null);
    commit(entries.map((current, i) => (i === index ? entry : current)));
  };

  const resultOf = (name: string): string | null => {
    if (!runResults) return null;
    const own = runResults.filter((r) => r.name === name || r.name.startsWith(`${name}_`));
    if (own.length === 0) return null;
    return own
      .map(
        (r) =>
          (r.name === name ? "" : `${r.name.slice(name.length + 1)}: `) +
          formatResult(r.value, r.unit),
      )
      .join(", ");
  };

  return (
    <div className="measurements-editor">
      <table className="measurements-editor__table">
        <thead>
          <tr>
            <th>Name</th>
            <th>Type</th>
            <th>Signal</th>
            <th>Window (s)</th>
            <th>Fields</th>
            <th>Result</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {entries.map((entry, index) => (
            <MeasurementRow
              // biome-ignore lint/suspicious/noArrayIndexKey: a row's name is what is being edited.
              key={index}
              entry={entry}
              signals={signals}
              offered={offered}
              labels={labels}
              nets={nets}
              result={resultOf(entry.name)}
              onChange={(next) => onRow(index, next)}
              onDelete={() => {
                setDraft(null);
                commit(entries.filter((_, i) => i !== index));
              }}
            />
          ))}
        </tbody>
      </table>
      {entries.length === 0 ? (
        <p className="measurements-editor__empty">
          No measurements. Add one here or type one in the text below.
        </p>
      ) : null}
      <button
        type="button"
        aria-label="Add measurement"
        onClick={() => {
          setDraft(null);
          const out = signals?.find((signal) => signal.startsWith("V(")) ?? "";
          const entry: Measurement = { name: freshMeasurementName(entries), type: "avg" };
          if (out) entry.out = out;
          commit([...entries, entry]);
        }}
      >
        Add measurement
      </button>
      {signals === null && engine ? (
        <p className="measurements-editor__note" role="note">
          The sheet does not compile yet, so the signal picker has no list; any name is taken and
          checked at Run.
        </p>
      ) : null}

      <label className="measurements-editor__text-label" htmlFor={textId}>
        As text, one measurement a line
      </label>
      <textarea
        id={textId}
        aria-label="Measurements as text"
        className="measurements-editor__text"
        spellCheck={false}
        rows={Math.max(4, text.split("\n").length + 1)}
        value={text}
        onChange={(event) => onText(event.target.value)}
        onBlur={() => {
          // Leaving the text with every line valid shows the engine's own spelling of it.
          if (errors.length === 0) setDraft(null);
        }}
      />
      {errors.length > 0 ? (
        <ul className="measurements-editor__errors" role="alert">
          {errors.map((error) => (
            <li key={`${error.line}:${error.column}`}>
              Line {error.line}
              {error.column === null ? "" : `, column ${error.column}`}: {error.message}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
