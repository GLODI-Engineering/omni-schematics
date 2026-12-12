/**
 * The library offers what the engine declares, and nothing else — #364.
 *
 * This file replaces four palette components that each rendered a block list typed in by hand:
 * `signal_flow_palette.tsx`, `physical_palette.tsx`, `signal_attributes_palette.tsx` and
 * `routing_palette.tsx` (already gone before this change; its test survived as an assertion
 * about the catalogue, which is the precedent followed here).
 *
 * `signal_flow_palette.tsx`'s `GROUPS` constant is why they are gone. It named 32 block types
 * and filtered them against nothing, and **21 of the 32 were not in the catalogue at all** —
 * its entire `Routing` group (`mux`, `demux`, the three bus blocks, `selector`, `merge`,
 * `manual_switch`, `multiport_switch`, `switch` and three `data_store_*`), plus `source.ramp`,
 * `discrete.delay`, `discontinuity.relay`, the three `logic.*`, both `lookup.*` and
 * `sink.to_workspace`. The engine's whole `routing.*` set is three names: `routing.goto` and
 * `routing.from` (the universal pair, gsim-core#54) and `routing.ground`, which is a
 * physical-network reference block. Drift ran the other way too: five components the engine
 * does declare — `continuous.pid`, `.state_space`, `.transfer_function`, `source.pulse`,
 * `source.sine` — were in no group, and the engine's signal-flow paradigm holds 50 components
 * where the literal offered 19.
 *
 * None of those four components was mounted anywhere, so no user ever saw the list. That is an
 * accident and not a design: one `import` was all that stood between the repository and a
 * palette offering thirteen blocks that cannot compile.
 *
 * Why a test rather than a careful deletion: gsim-core decisions 0007 and 0010 put the
 * declaration of what exists in the compiler and the drawing of it here. A hand-written array
 * of block types is a second source of truth, and this repository has deleted two others for
 * drifting exactly this way — `simulator-compat.ts`'s `supported` list of 59 type names, which
 * matched none of the catalogue's, and the 265-file `catalog-manifest.json` that disagreed with
 * the engine about a switch's parameters. Deleting a third without leaving a gate behind would
 * invite a fourth.
 *
 * What the assertions hold, therefore, is not "the right blocks are listed" but "there is no
 * list". The panel that ships is `LibraryActivity`, whose rows are the catalogue in the store,
 * filtered by `supportsBlock`; every expectation below is computed from `engine-catalog.json`,
 * so the day gsim-core#89 lands `routing.bus_creator`, `bus_selector` and `bus_assignment` as
 * structural blocks, the Routing group grows and these tests follow it without an edit.
 */

import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DND_BLOCK_TYPE, decodeBlockPayload } from "../canvas/dnd";
import type { BlockMetadata } from "../model/types";
import { useLibraryStore } from "../store";
import { LibraryActivity } from "./LibraryActivity";
import { loadCatalogFromManifest } from "./catalog";
import { getCatalogEntry } from "./catalog-core";
import engineCatalog from "./engine-catalog.json";
import { createBlockFromMetadata } from "./insert";
import { offeredInPalette } from "./palette-offer";

const LIBRARY_DIR = dirname(fileURLToPath(import.meta.url));

interface CatalogueEntry {
  metadata: {
    name: string;
    type?: string;
    label: string;
    paradigm?: string;
    domain?: string;
    compilable?: boolean;
    tags?: string[];
  };
}

const declared = (engineCatalog as unknown as CatalogueEntry[]).map((entry) => entry.metadata);
const declaredNames = new Set(declared.map((entry) => entry.name));

/** The engine name a row would hand the canvas, read off the row rather than guessed. */
function engineNameOf(row: Element): string | null {
  const setData = vi.fn();
  const dataTransfer = {
    setData,
    setDragImage: vi.fn(),
    effectAllowed: "",
  } as unknown as DataTransfer;
  fireEvent.dragStart(row, { dataTransfer });
  const call = setData.mock.calls.find(([mime]) => mime === DND_BLOCK_TYPE);
  if (!call) return null;
  return decodeBlockPayload(call[1] as string)?.blockName ?? null;
}

function rows(scope: ParentNode = document): Element[] {
  return Array.from(scope.querySelectorAll(".library-item"));
}

/** The collapsible group whose header carries this name, or undefined if it renders none. */
function group(name: string): Element | undefined {
  return (
    Array.from(document.querySelectorAll(".library-tree__toggle"))
      .find((toggle) => toggle.textContent?.includes(name))
      ?.closest("section") ?? undefined
  );
}

describe("the library offers what the engine declares", () => {
  beforeEach(() => {
    act(() => {
      useLibraryStore.setState({
        // Exactly what `library-main.tsx` and `schematic-main.tsx` put there at startup, so
        // this is the shipped panel over the shipped catalogue and not a fixture resembling it.
        catalog: loadCatalogFromManifest(),
        activeSimulator: "general-simulator",
        recentlyUsed: [],
      });
    });
  });

  afterEach(cleanup);

  it("offers no block the engine has not declared", () => {
    // Watched failing before being trusted: with `routing.mux` pushed into the store's
    // catalogue, this reports it. It takes `activeSimulator: "all"` to see that, because
    // `supportsBlock` -> `isCompilable` already refuses a name the engine does not declare —
    // which is the point. The filter is what makes an undeclared row impossible, and this is
    // the assertion that fails if the filter is ever taken out.
    render(<LibraryActivity />);

    const offered = rows();
    // A row the drag payload cannot name is as bad as an undeclared one: it is a row whose
    // identity nothing can check. Both are reported, and the count is asserted first so this
    // cannot pass by rendering an empty tree -- the failure mode four green suites have had.
    expect(offered.length).toBeGreaterThan(50);

    const unnameable = offered.filter((row) => engineNameOf(row) === null);
    expect(unnameable.map((row) => row.textContent)).toEqual([]);

    const undeclared = [
      ...new Set(
        offered
          .map((row) => engineNameOf(row))
          .filter((name): name is string => name !== null)
          .filter((name) => !declaredNames.has(name)),
      ),
    ].sort();
    expect(
      undeclared,
      "these blocks are offered by the library and declared by no engine component",
    ).toEqual([]);
  });

  it("offers every signal-flow component the engine declares", () => {
    render(<LibraryActivity />);

    const offered = new Set(
      rows()
        .map((row) => engineNameOf(row))
        .filter((name): name is string => name !== null),
    );

    // The other half of the drift: a list typed by hand is also a list that forgets. Five
    // signal-flow components were missing from `GROUPS` and the engine compiles all of them.
    // Less the second spellings the display catalogue marks as kept only for old sheets.
    const signalFlow = declared
      .filter(
        (entry) =>
          entry.paradigm === "signal-flow" && entry.compilable !== false && offeredInPalette(entry),
      )
      .map((entry) => entry.name);
    expect(signalFlow.length).toBeGreaterThan(19);
    expect(signalFlow.filter((name) => !offered.has(name))).toEqual([]);
  });

  it("offers one Step and one Scope, not their legacy second spellings", () => {
    render(<LibraryActivity />);

    const offered = rows()
      .map((row) => engineNameOf(row))
      .filter((name): name is string => name !== null);
    // Both spellings are still in the catalogue, so a sheet saved under either opens.
    expect(declaredNames.has("signal_flow.source.step")).toBe(true);
    expect(declaredNames.has("signal_flow.sink.scope")).toBe(true);
    expect(offered.filter((name) => /step|scope/.test(name)).sort()).toEqual([
      "signal.step",
      "sinks.scope",
    ]);
  });

  it("no longer offers converter.sig2phys, which an old sheet still opens with (#518)", () => {
    render(<LibraryActivity />);

    const offered = rows()
      .map((row) => engineNameOf(row))
      .filter((name): name is string => name !== null);
    // Still declared, so a sheet that has one opens, draws and compiles (with the deprecation
    // note); the gate is driven by a signal-controlled voltage source instead (gsim-core#244).
    expect(declaredNames.has("converter.sig2phys")).toBe(true);
    expect(offered).not.toContain("converter.sig2phys");
    expect(offered).toContain("source.voltage.signal");
  });

  it("offers each signal-controlled source as a row of its own (gsim-core#245)", () => {
    render(<LibraryActivity />);

    const offered = rows()
      .map((row) => engineNameOf(row))
      .filter((name): name is string => name !== null);
    expect(offered).toContain("source.voltage.signal");
    expect(offered).toContain("source.current.signal");
    const labels = rows().map((row) => row.textContent ?? "");
    expect(labels.some((text) => text.includes("Signal-controlled voltage source"))).toBe(true);
    expect(labels.some((text) => text.includes("Signal-controlled current source"))).toBe(true);
  });

  it("builds the Routing group from the paradigm, so it is the engine's set exactly", () => {
    render(<LibraryActivity />);

    const routing = group("Routing");
    const expected = declared
      .filter(
        (entry) =>
          entry.paradigm === "routing" &&
          !entry.domain?.startsWith("physical-") &&
          entry.compilable !== false,
      )
      .map((entry) => entry.name)
      .sort();

    // Five today: goto/from and the bus trio of gsim-core decision 0011 (#166).
    // `routing.ground` is deliberately not among them. Since gsim-core#268 it carries the
    // routing paradigm, but its domain is physical-electrical and its category `reference`,
    // so it belongs in that section and not under signal routing.
    expect(expected).toEqual([
      "routing.bus_assignment",
      "routing.bus_creator",
      "routing.bus_selector",
      "routing.from",
      "routing.goto",
    ]);
    expect(
      routing,
      "the Routing group renders while the engine declares routing blocks",
    ).toBeTruthy();
    if (!routing) throw new Error("no Routing group");

    const offered = rows(routing)
      .map((row) => engineNameOf(row))
      .filter((name): name is string => name !== null)
      .sort();
    expect(offered).toEqual(expected);
  });

  it("shows a Signal-attributes group when, and only when, the engine declares one", () => {
    render(<LibraryActivity />);

    // FE-66's deleted palette asserted four attribute blocks -- `IC`, `signal_specification`,
    // `unit_conversion` and `probe` -- and the engine declares none of them under any
    // spelling. The expectation is computed, so this test does not have to be rewritten when
    // it does: the group appears exactly when there is something to put in it.
    const attributes = declared.filter(
      (entry) =>
        entry.name.startsWith("signal_flow.attributes.") ||
        (entry.type ?? "").startsWith("signal-flow.attributes."),
    );

    if (attributes.length === 0) {
      expect(group("Signal-attributes")).toBeUndefined();
      return;
    }

    const shown = group("Signal-attributes");
    expect(shown).toBeTruthy();
    if (!shown) throw new Error("no Signal-attributes group");
    expect(
      rows(shown)
        .map((row) => engineNameOf(row))
        .sort(),
    ).toEqual(attributes.map((entry) => entry.name).sort());
  });

  it("finds a component by searching for what the engine calls it", () => {
    // FE-54's acceptance was "fuzzy search for 'sat' returns the saturation block among the top
    // results". Through the panel that ships, and through the catalogue rather than a literal:
    // the block is `control.saturation`, labelled Saturation, and the engine is what says so.
    const saturation = declared.find((entry) => entry.name === "control.saturation");
    expect(saturation?.label).toBe("Saturation");

    render(<LibraryActivity />);
    fireEvent.change(screen.getByRole("searchbox", { name: /search components/i }), {
      target: { value: "sat" },
    });

    const ranked = rows().map((row) => engineNameOf(row));
    expect(ranked.slice(0, 3)).toContain("control.saturation");
  });

  it("places a gain with the ports and parameter the engine declares", () => {
    // Carried over from the deleted FE-54 test, which is the one assertion in it that was
    // never about the palette: it exercises the catalogue -> `createBlockFromMetadata` route a
    // placed block actually takes.
    const entry = declared.find((metadata) => metadata.type === "signal-flow.math.gain");
    expect(entry, "the engine declares a gain").toBeTruthy();
    if (!entry) throw new Error("no signal-flow.math.gain in the catalogue");

    const block = createBlockFromMetadata(entry as unknown as BlockMetadata, [100, 100]);
    const catalogEntry = getCatalogEntry(entry.name, block.fidelity);
    expect(catalogEntry).not.toBeNull();
    if (!catalogEntry) throw new Error(`no catalogue entry for ${entry.name}`);
    expect(catalogEntry.ports.map((port) => port.id)).toEqual(["in", "out"]);
    expect(catalogEntry.params.map((param) => param.id)).toContain("k");
    expect(block.params).toHaveProperty("k");
  });
});

/**
 * The gate. These two assertions are the reason the deletion is safe to forget about.
 *
 * They are deliberately narrow: they say nothing about *which* identifiers a file may mention
 * — `LibraryActivity`'s family collapse and `QuickInsert`'s aliases both name block types on
 * purpose — only that no file under this directory may **enumerate** them. Enumerating is what
 * makes a second catalogue; mentioning one in a condition does not.
 *
 * If a list of identifiers is ever genuinely needed here, the shape that is allowed already
 * exists: `SPICE_COMPONENTS` in `canvas/SchematicToolbar.tsx` is a curated six-button shortcut
 * row, and its own test asserts that every entry resolves in the catalogue — a subset of what
 * the engine declares, checked against it, rather than a claim about what exists.
 */
describe("no second block list under src/library", () => {
  const BLOCK_IDENTIFIER = /^[a-z][a-z0-9_-]*(?:\.[a-z0-9_-]+)+$/;

  function sources(): string[] {
    const found: string[] = [];
    const walk = (directory: string) => {
      for (const name of readdirSync(directory)) {
        const path = join(directory, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.tsx?$/.test(path) && !/\.test\.tsx?$/.test(path)) found.push(path);
      }
    };
    walk(LIBRARY_DIR);
    return found;
  }

  it("has no file enumerating block types in an array literal", () => {
    const offenders: string[] = [];
    for (const path of sources()) {
      const source = readFileSync(path, "utf-8");
      for (const literal of source.match(/\[[^\][]*\]/gs) ?? []) {
        const identifiers = [...literal.matchAll(/["'`]([^"'`]+)["'`]/g)]
          .map(([, value]) => value)
          .filter((value) => BLOCK_IDENTIFIER.test(value));
        if (identifiers.length > 1) {
          offenders.push(`${path.slice(LIBRARY_DIR.length + 1)}: ${identifiers.join(", ")}`);
        }
      }
    }
    expect(
      offenders,
      "a literal list of block types is a second answer to what exists; ask the catalogue",
    ).toEqual([]);
  });

  it("keeps none of the four hand-written palettes", () => {
    // A weaker check than the one above and kept for one reason: `signal_attributes_palette`'s
    // list was four bare words (`IC`, `probe`) with no dot in them, so no pattern over
    // identifiers would have caught it. All four scaffolds shared this name, and the panel
    // that ships does not have it.
    const scaffolds = readdirSync(LIBRARY_DIR).filter((name) => /_palette\.tsx$/.test(name));
    expect(scaffolds).toEqual([]);
  });
});
