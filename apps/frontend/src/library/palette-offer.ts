/**
 * Which catalogue entries a palette offers, and how they group.
 *
 * Shared by the library panel and Quick Insert, which each kept their own copy
 * of these rules and so could disagree about what the editor offers.
 */
import type { BlockMetadata } from "../model/types";

/**
 * The display-catalogue tag that marks a second spelling of a component.
 *
 * The engine still declares `signal-flow.source.step` and
 * `signal-flow.sink.scope`, the GSF v2 spellings of Step and Scope. They compile
 * exactly as `signal.step` and `sinks.scope` do, and they stay in the catalogue
 * so a sheet saved under either name still opens and draws. What they must not
 * do is sit in a palette as a second "Step" and a second "Scope": a person has
 * no reason to choose one, and the list read as a bug (#213 qualified the rows;
 * this removes the extra rows).
 *
 * The mark is a tag in `display-catalog.json` rather than a list here, because
 * which rows the editor shows is the display catalogue's business (gsim-core
 * decision 0010), and a list in code is a second place to forget to update.
 */
export const LEGACY_SPELLING_TAG = "legacy-spelling";

/**
 * The display-catalogue tag that marks a component kept only until the engine refuses it.
 *
 * `converter.sig2phys` is the first (#518, gsim-core#244): a switch gate is now an electrical
 * pin driven by a `source.voltage.signal`, and the raw converter compiles for one more release
 * with a deprecation note. A sheet that has one still opens, draws and runs; nobody is offered
 * a new one.
 */
export const DEPRECATED_TAG = "deprecated";

/** False for an entry kept only so old sheets open; true for anything to place. */
export function offeredInPalette(entry: Pick<BlockMetadata, "tags">): boolean {
  const tags = entry.tags ?? [];
  return !tags.includes(LEGACY_SPELLING_TAG) && !tags.includes(DEPRECATED_TAG);
}

/**
 * True for the signal-controlled sources (gsim-core#245).
 *
 * They are named `source.voltage.*` / `source.current.*`, so the palettes'
 * family grouping folded them into "Voltage Source" / "Current Source" beside
 * DC, SIN and PULSE. They are not another waveform of an independent source:
 * the value comes in on a signal port, the symbol has a third lead, and a
 * person looking for one looks for it by that name. So each keeps a row.
 */
export function isSignalControlledSource(name: string): boolean {
  return name === "source.voltage.signal" || name === "source.current.signal";
}
