import { useMemo, useState } from "react";
import type { BlockMetadata } from "../model/types";
import { useLibraryStore, useUiStore } from "../store";
import { SidebarItem } from "./SidebarItem";
import { SimulatorSelect } from "./SimulatorSelect";
import { qualifiersForCollidingLabels } from "./duplicate-labels";
import { insertCatalogBlock } from "./insert";
import { isSignalControlledSource, offeredInPalette } from "./palette-offer";
import { searchCatalog } from "./search";
import { supportsBlock } from "./simulator-compat";

// Every category the shipped catalogue uses has to be in here, because the tree below is
// rendered by mapping this array -- a category that is missing renders in no section at all,
// while staying searchable and drawable, which is as close to invisible as a bug gets.
// `a-category-needs-a-section.test.ts` is what holds the two in step; see #120.
export const CATEGORY_ORDER = [
  "signal",
  "control",
  "power",
  "passive",
  "sources",
  "dependent",
  "sensor",
  "semiconductor",
  // general-simulator's piecewise-linear ideal devices: a group rather than a leaf, so an
  // ideal diode can never read as a parameter variant of a SPICE `semi.diode`
  // (gsim-core decision 0001, as amended by GLODI-Engineering/gsim-core#60).
  "ideal",
  "reference",
  "tline",
  "sinks",
  "subsystems",
  "user",
] as const;

const CATEGORY_LABELS: Record<(typeof CATEGORY_ORDER)[number], string> = {
  signal: "Signal",
  control: "Control",
  power: "Physical Network",
  passive: "Passive",
  sources: "Sources",
  dependent: "Dependent Sources",
  sensor: "Sensors",
  semiconductor: "Semiconductor",
  ideal: "Ideal Devices",
  reference: "Reference",
  tline: "Transmission Lines",
  sinks: "Sinks",
  subsystems: "Subsystems",
  user: "User",
};

type FamilyKey = "resistor" | "capacitor" | "inductor" | "voltage-source" | "current-source";

interface DisplayEntry {
  entry: BlockMetadata;
  variants: BlockMetadata[];
}

function familyKey(name: string): FamilyKey | null {
  if (isSignalControlledSource(name)) return null;
  if (
    name.startsWith("source.voltage.") ||
    name.startsWith("physical_electrical.source.voltage_")
  ) {
    return "voltage-source";
  }
  if (
    name.startsWith("source.current.") ||
    name.startsWith("physical_electrical.source.current_")
  ) {
    return "current-source";
  }
  if (name.startsWith("passive.resistor.") || name === "physical_electrical.passive.resistor") {
    return "resistor";
  }
  if (name.startsWith("passive.capacitor.") || name === "physical_electrical.passive.capacitor") {
    return "capacitor";
  }
  if (name.startsWith("passive.inductor.") || name === "physical_electrical.passive.inductor") {
    return "inductor";
  }
  return null;
}

function familyLabel(key: FamilyKey): string {
  switch (key) {
    case "voltage-source":
      return "Voltage Source";
    case "current-source":
      return "Current Source";
    case "resistor":
      return "Resistor";
    case "capacitor":
      return "Capacitor";
    case "inductor":
      return "Inductor";
  }
}

function preferredForFamily(key: FamilyKey, variants: BlockMetadata[]): BlockMetadata {
  const first = variants[0];
  if (!first) {
    throw new Error(`Missing variants for family ${key}`);
  }
  const pick = (predicate: (v: BlockMetadata) => boolean) => variants.find(predicate);
  if (key === "voltage-source") {
    return (
      pick((v) => v.name === "source.voltage.dc") ??
      pick((v) => v.name === "physical_electrical.source.voltage_dc") ??
      first
    );
  }
  if (key === "current-source") {
    return (
      pick((v) => v.name === "source.current.dc") ??
      pick((v) => v.name === "physical_electrical.source.current_dc") ??
      first
    );
  }
  if (key === "resistor") {
    return (
      pick((v) => v.name === "physical_electrical.passive.resistor") ??
      pick((v) => v.name === "passive.resistor.behavioral") ??
      first
    );
  }
  if (key === "capacitor") {
    return (
      pick((v) => v.name === "physical_electrical.passive.capacitor") ??
      pick((v) => v.name === "passive.capacitor.behavioral") ??
      first
    );
  }
  return (
    pick((v) => v.name === "physical_electrical.passive.inductor") ??
    pick((v) => v.name === "passive.inductor.behavioral") ??
    first
  );
}

function dedupeAndCollapse(catalog: BlockMetadata[]): DisplayEntry[] {
  const byName = new Map<string, BlockMetadata>();
  for (const entry of catalog) {
    if (!byName.has(entry.name)) {
      byName.set(entry.name, entry);
    }
  }

  const grouped = new Map<string, BlockMetadata[]>();
  for (const entry of byName.values()) {
    const key = familyKey(entry.name);
    const groupKey = key ? `family:${key}` : `single:${entry.name}`;
    const list = grouped.get(groupKey);
    if (list) {
      list.push(entry);
    } else {
      grouped.set(groupKey, [entry]);
    }
  }

  const display: DisplayEntry[] = [];
  for (const [groupKey, variants] of grouped) {
    variants.sort((a, b) => a.label.localeCompare(b.label) || a.name.localeCompare(b.name));
    if (groupKey.startsWith("single:")) {
      const entry = variants[0];
      if (entry) {
        display.push({ entry, variants: [entry] });
      }
      continue;
    }

    // A family of one has nothing to collapse, and renaming it to the family's
    // generic name loses what it is: `passive.inductor.coupled` is the only
    // `passive.inductor.*` the engine ships, and the collapse relabelled a
    // four-terminal coupled pair "Inductor" — which then read as a duplicate
    // of the real `passive.inductor` two rows down (#213).
    const only = variants.length === 1 ? variants[0] : undefined;
    if (only) {
      display.push({ entry: only, variants });
      continue;
    }

    const key = groupKey.replace("family:", "") as FamilyKey;
    const representative = preferredForFamily(key, variants);
    const merged: BlockMetadata = {
      ...representative,
      label: familyLabel(key),
      description:
        variants.length > 1
          ? `${familyLabel(key)} (double-click to choose variant).`
          : representative.description,
    };
    display.push({ entry: merged, variants });
  }

  return display.sort((a, b) => a.entry.label.localeCompare(b.entry.label));
}

export function LibraryActivity() {
  const catalog = useLibraryStore((state) => Object.values(state.catalog));
  const activeSimulator = useLibraryStore((state) => state.activeSimulator);
  const expanded = useUiStore((state) => state.libraryTreeExpanded);
  const setExpanded = useUiStore((state) => state.setLibraryTreeExpanded);
  const recentlyUsed = useLibraryStore((state) => state.recentlyUsed);
  const [variantPicker, setVariantPicker] = useState<DisplayEntry | null>(null);
  const [query, setQuery] = useState("");

  // `supportsBlock` asks the engine's own library, which says per component whether this engine
  // can compile it. This used to read a hand-written list of supported type names that had
  // drifted out of all recognition — it matched none of the catalogue's types, so the palette's
  // filter was deciding what to show from an answer that was wrong about everything.
  // A second spelling kept only so old sheets open is never offered (see `palette-offer.ts`),
  // and is not counted below as hidden by the simulator, which is a different statement.
  const offeredCatalog = useMemo(() => catalog.filter(offeredInPalette), [catalog]);
  const rawVisibleCatalog = useMemo(
    () => offeredCatalog.filter((entry) => supportsBlock(activeSimulator, entry.name)),
    [offeredCatalog, activeSimulator],
  );

  const visibleCatalog = useMemo(() => dedupeAndCollapse(rawVisibleCatalog), [rawVisibleCatalog]);

  // Two rows that share a label must say which is which rather than show the same word
  // twice (#213). The case that prompted it, a second "Step" and "Scope" under their GSF v2
  // spellings, is no longer offered at all; this stays for any later collision.
  const qualifiers = useMemo(
    () => qualifiersForCollidingLabels(visibleCatalog.map((item) => item.entry)),
    [visibleCatalog],
  );

  // Searching ranks the components by name, label, alias and tag, with recently used ones
  // favoured — the same ranking Quick Insert uses, so the two agree about what "best match"
  // means. An empty query leaves the category tree alone.
  const matches = useMemo(() => {
    if (query.trim() === "") return null;
    const ranked = searchCatalog(
      visibleCatalog.map((item) => item.entry),
      query,
      recentlyUsed,
    );
    const byName = new Map(visibleCatalog.map((item) => [item.entry.name, item]));
    return ranked
      .map((result) => byName.get(result.entry.name))
      .filter((item): item is DisplayEntry => item !== undefined);
  }, [query, visibleCatalog, recentlyUsed]);

  return (
    <section className="library-activity">
      {/* No heading of our own: the view's `contextualTitle` already renders
          "Omni Schematics: Block Library" in VS Code's own sidebar chrome
          above this webview, and a second copy inside cost a row and a half
          of the list (#213). The entry count moves into the search box. */}
      <header className="library-activity__header">
        <div className="library-activity__header-row">
          <SimulatorSelect />
        </div>
        <div className="library-activity__header-row">
          <input
            type="search"
            className="library-activity__search"
            placeholder={`Search ${visibleCatalog.length} components…`}
            aria-label="Search components"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              // Escape clears rather than bubbling to the canvas, where it would cancel a
              // selection the user has not touched.
              if (event.key === "Escape" && query !== "") {
                event.stopPropagation();
                setQuery("");
              }
            }}
          />
        </div>
      </header>

      {recentlyUsed.length > 0 ? (
        <section className="library-activity__recent">
          <h3>Recently used</h3>
          <div className="library-activity__chips">
            {recentlyUsed.map((name) => {
              const item = visibleCatalog.find((candidate) =>
                candidate.variants.some((variant) => variant.name === name),
              );
              if (!item) {
                return null;
              }
              return (
                <button
                  key={`${name}:${item.entry.name}`}
                  type="button"
                  className="library-chip"
                  onClick={() => {
                    insertCatalogBlock(item.entry);
                  }}
                >
                  {item.entry.label}
                </button>
              );
            })}
          </div>
        </section>
      ) : null}

      {matches ? (
        <div className="library-tree" role="group" aria-label={`Search results for ${query}`}>
          {matches.length === 0 ? (
            <p className="library-activity__empty">
              Nothing matches “{query}”.{" "}
              {rawVisibleCatalog.length < offeredCatalog.length
                ? `${offeredCatalog.length - rawVisibleCatalog.length} components are hidden because the selected simulator cannot compile them.`
                : null}
            </p>
          ) : (
            <div className="library-tree__items">
              {matches.map((item) => (
                <SidebarItem
                  key={item.entry.name}
                  entry={item.entry}
                  qualifier={qualifiers.get(item.entry.name)}
                  onInsert={insertCatalogBlock}
                  onOpenVariants={
                    item.variants.length > 1 ? () => setVariantPicker(item) : undefined
                  }
                />
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="library-tree" role="tree" aria-label="Block categories">
          {CATEGORY_ORDER.map((category) => {
            const entries = visibleCatalog
              .filter((item) => item.entry.category === category)
              .sort((left, right) => left.entry.label.localeCompare(right.entry.label));

            if (entries.length === 0) {
              return null;
            }

            const sectionId = `library.${category}`;
            const isExpanded = expanded[sectionId] ?? true;

            return (
              <section key={category} className="library-tree__section">
                <button
                  type="button"
                  className="library-tree__toggle"
                  onClick={() => {
                    setExpanded(sectionId, !isExpanded);
                  }}
                  aria-expanded={isExpanded}
                >
                  <span>{isExpanded ? "▾" : "▸"}</span>
                  <span>{CATEGORY_LABELS[category]}</span>
                  <span className="library-tree__count">{entries.length}</span>
                </button>
                {isExpanded ? (
                  <div className="library-tree__items" role="group">
                    {entries.map((item) => (
                      <SidebarItem
                        key={item.entry.name}
                        entry={item.entry}
                        qualifier={qualifiers.get(item.entry.name)}
                        onInsert={insertCatalogBlock}
                        onOpenVariants={
                          item.variants.length > 1 ? () => setVariantPicker(item) : undefined
                        }
                      />
                    ))}
                  </div>
                ) : null}
              </section>
            );
          })}

          <SignalFlowSection
            catalog={visibleCatalog}
            qualifiers={qualifiers}
            expanded={expanded}
            setExpanded={setExpanded}
          />
        </div>
      )}

      {variantPicker ? (
        <div className="params-backdrop" role="presentation">
          <div
            className="params-modal"
            role="dialog"
            aria-modal="true"
            aria-label={`${variantPicker.entry.label} variants`}
          >
            <header className="params-modal__header">
              <strong>{variantPicker.entry.label} variants</strong>
              <button
                type="button"
                className="params-modal__close"
                onClick={() => setVariantPicker(null)}
              >
                Close
              </button>
            </header>
            <div className="params-modal__body" style={{ display: "grid", gap: 8 }}>
              {variantPicker.variants.map((variant) => (
                <button
                  key={variant.name}
                  type="button"
                  className="library-item"
                  onClick={() => {
                    insertCatalogBlock(variant);
                    setVariantPicker(null);
                  }}
                >
                  <span className="library-item__label">
                    {variant.label}
                    <small style={{ marginLeft: 6, opacity: 0.7 }}>{variant.name}</small>
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}

// ---------------------------------------------------------------------------
// SignalFlowSection — nested Signal-flow groups (FE-64, FE-66)
// ---------------------------------------------------------------------------

interface SignalFlowSectionProps {
  catalog: DisplayEntry[];
  qualifiers: Map<string, string>;
  expanded: Record<string, boolean>;
  setExpanded: (id: string, value: boolean) => void;
}

function SignalFlowSection({ catalog, qualifiers, expanded, setExpanded }: SignalFlowSectionProps) {
  const routingEntries = catalog
    .filter((item) => {
      const meta = item.entry as BlockMetadata & { paradigm?: string; domain?: string };
      // Signal routing only. Since gsim-core#268 `routing.ground` carries the routing paradigm
      // too, as the format requires of every `routing.*` type, but it is a circuit's reference
      // node: it stays in the Reference section, where its `reference` category puts it.
      return meta.paradigm === "routing" && !meta.domain?.startsWith("physical-");
    })
    .sort((left, right) => left.entry.label.localeCompare(right.entry.label));

  const signalAttributeEntries = catalog
    .filter((item) => {
      const entry = item.entry;
      const maybeType = (entry as { type?: string }).type;
      return (
        entry.name.startsWith("signal_flow.attributes.") ||
        (typeof maybeType === "string" && maybeType.startsWith("signal-flow.attributes."))
      );
    })
    .sort((left, right) => left.entry.label.localeCompare(right.entry.label));

  const total = routingEntries.length + signalAttributeEntries.length;
  if (total === 0) return null;

  const parentId = "library.signal-flow";
  const routingId = "library.signal-flow.routing";
  const attrsId = "library.signal-flow.attributes";
  const parentExpanded = expanded[parentId] ?? true;
  const routingExpanded = expanded[routingId] ?? true;
  const attrsExpanded = expanded[attrsId] ?? true;

  return (
    <section className="library-tree__section">
      <button
        type="button"
        className="library-tree__toggle"
        onClick={() => setExpanded(parentId, !parentExpanded)}
        aria-expanded={parentExpanded}
      >
        <span>{parentExpanded ? "▾" : "▸"}</span>
        <span>Signal-flow</span>
        <span className="library-tree__count">{total}</span>
      </button>
      {parentExpanded ? (
        <div className="library-tree__items" role="group">
          {routingEntries.length > 0 ? (
            <section className="library-tree__section library-tree__section--nested">
              <button
                type="button"
                className="library-tree__toggle library-tree__toggle--sub"
                onClick={() => setExpanded(routingId, !routingExpanded)}
                aria-expanded={routingExpanded}
              >
                <span>{routingExpanded ? "▾" : "▸"}</span>
                <span>Routing</span>
                <span className="library-tree__count">{routingEntries.length}</span>
              </button>
              {routingExpanded ? (
                <div className="library-tree__items" role="group">
                  {routingEntries.map((item) => (
                    <SidebarItem
                      key={item.entry.name}
                      entry={item.entry}
                      qualifier={qualifiers.get(item.entry.name)}
                      onInsert={insertCatalogBlock}
                    />
                  ))}
                </div>
              ) : null}
            </section>
          ) : null}

          {signalAttributeEntries.length > 0 ? (
            <section className="library-tree__section library-tree__section--nested">
              <button
                type="button"
                className="library-tree__toggle library-tree__toggle--sub"
                onClick={() => setExpanded(attrsId, !attrsExpanded)}
                aria-expanded={attrsExpanded}
              >
                <span>{attrsExpanded ? "▾" : "▸"}</span>
                <span>Signal-attributes</span>
                <span className="library-tree__count">{signalAttributeEntries.length}</span>
              </button>
              {attrsExpanded ? (
                <div className="library-tree__items" role="group">
                  {signalAttributeEntries.map((item) => (
                    <SidebarItem
                      key={item.entry.name}
                      entry={item.entry}
                      qualifier={qualifiers.get(item.entry.name)}
                      onInsert={insertCatalogBlock}
                    />
                  ))}
                </div>
              ) : null}
            </section>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
