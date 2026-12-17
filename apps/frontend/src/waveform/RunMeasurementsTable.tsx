/**
 * The run's measurement results (#492): every `kind=measure` result from its `.log`, with the
 * unit and window its card gives. Before this the numbers were written to a file in the run
 * directory and shown nowhere. Each row names the signal it measured as the drawing does (#594).
 */
import { useIpcStore } from "../store";

/** Six significant figures, the way a result is read; the full value is in the title. */
function formatValue(value: number | null): string {
  if (value === null) return "not measurable";
  if (value === 0) return "0";
  const magnitude = Math.abs(value);
  return magnitude >= 1e-3 && magnitude < 1e6
    ? String(Number(value.toPrecision(6)))
    : value.toExponential(5);
}

export function RunMeasurementsTable() {
  const rows = useIpcStore((state) => state.runMeasurements);
  if (!rows || rows.length === 0) return null;
  return (
    <section className="run-measurements" aria-label="Measurement results">
      {/* #533: the engine's, over the window its card names, and not the strip under each plot,
          which measures what the plot shows. Said, so the two are not read as one. */}
      <h4 className="run-measurements__title">Sheet measurements (engine, fixed window)</h4>
      <table className="run-measurements__table">
        <thead>
          <tr>
            <th scope="col">Name</th>
            <th scope="col">Signal</th>
            <th scope="col">Value</th>
            <th scope="col">Unit</th>
            <th scope="col">Window</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.name}>
              <td>{row.name}</td>
              {/* #594: the drawn label (`Am1.i`), with the engine's name in the title. */}
              <td title={row.signal ?? ""}>{row.signalLabel ?? row.signal ?? ""}</td>
              <td
                className="run-measurements__value"
                title={row.value === null ? "" : String(row.value)}
              >
                {formatValue(row.value)}
              </td>
              <td>{row.unit}</td>
              <td>{row.window}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

export default RunMeasurementsTable;
