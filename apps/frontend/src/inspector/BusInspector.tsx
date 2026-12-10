/**
 * The inspector for the three bus blocks (#367).
 *
 * What a bus *is* was settled by gsim-core's decision record 0011: a bus type
 * is declared once per document in `model.bus_types`, as an ordered list of
 * member names, and each of the three blocks refers to it by name in its
 * `bus_type` parameter. The selector picks members by name in `select` (one
 * output pin each); the assignment replaces the members it names in `assign`
 * (one input pin each). No block carries a membership of its own: that would
 * be inference from wiring, which the record rules out.
 *
 * So this panel edits exactly those three parameters, and offers the declared
 * type's members as choices rather than free text. A name the document does
 * not declare is still shown, marked, so a sheet that the engine will refuse
 * says why here before a compile does.
 *
 * It replaced a panel that edited one `elements` parameter nothing reads, and
 * three panels for `routing.data_store_*` blocks the same record discards.
 */

import type { ParamValue } from "../model/types";

/** The three bus blocks, by their catalogue type. */
export const BUS_BLOCK_TYPES = [
  "routing.bus_creator",
  "routing.bus_selector",
  "routing.bus_assignment",
] as const;

export function isBusBlockType(type: string): boolean {
  return (BUS_BLOCK_TYPES as readonly string[]).includes(type);
}

/** The parameter holding a block's member list, if it has one. */
function memberParam(type: string): "select" | "assign" | null {
  if (type === "routing.bus_selector") return "select";
  if (type === "routing.bus_assignment") return "assign";
  return null;
}

export interface BusTypeDeclaration {
  name: string;
  members: string[];
}

export interface BusInspectorProps {
  block: { id: string; type: string; params: Record<string, unknown> };
  /** The document's `model.bus_types`. */
  busTypes: BusTypeDeclaration[];
  onChange: (param: string, value: ParamValue) => void;
}

function asNames(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map(String).filter((name) => name !== "");
  if (typeof raw === "string" && raw.trim() !== "") {
    return raw
      .split(",")
      .map((name) => name.trim())
      .filter(Boolean);
  }
  return [];
}

export function BusInspector({ block, busTypes, onChange }: BusInspectorProps) {
  const typeName = typeof block.params.bus_type === "string" ? block.params.bus_type : "";
  const declared = busTypes.find((entry) => entry.name === typeName);
  const listParam = memberParam(block.type);
  const chosen = listParam ? asNames(block.params[listParam]) : [];
  const typeId = `bus-type-${block.id}`;

  return (
    <div className="bus-inspector" data-testid="bus-inspector">
      <div className="inspector-field" data-param-name="bus_type">
        {/* The label text sits in a <span>, as in every other inspector field: that is
            how the panel's fields are read by label (the e2e parameter sweep among them). */}
        <label className="inspector-label" htmlFor={typeId}>
          <span>Bus type</span>
        </label>
        <select
          id={typeId}
          className="inspector-input"
          value={typeName}
          onChange={(event) => onChange("bus_type", event.currentTarget.value)}
        >
          <option value="">(none)</option>
          {busTypes.map((entry) => (
            <option key={entry.name} value={entry.name}>
              {entry.name}
            </option>
          ))}
          {typeName !== "" && !declared ? (
            <option value={typeName}>{typeName} (not declared)</option>
          ) : null}
        </select>
        {busTypes.length === 0 ? (
          <span className="inspector-hint">This sheet declares no bus type yet.</span>
        ) : null}
        <button
          type="button"
          className="bus-inspector__edit-types"
          onClick={() => globalThis.dispatchEvent(new CustomEvent("gensim:open-bus-types"))}
        >
          Edit bus types…
        </button>
        {typeName !== "" && !declared ? (
          <span className="inspector-error" role="alert">
            No bus type named &ldquo;{typeName}&rdquo; is declared on this sheet.
          </span>
        ) : null}
      </div>

      {block.type === "routing.bus_creator" && declared ? (
        <div className="inspector-field">
          <span className="inspector-label">Members</span>
          <ul className="bus-inspector__chips" aria-label="Bus members">
            {declared.members.map((member) => (
              <li key={member} className="bus-inspector__chip">
                {member}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {listParam ? (
        <fieldset className="inspector-field" data-param-name={listParam}>
          <legend className="inspector-label">
            <span>{listParam === "select" ? "Select" : "Assign"}</span>
          </legend>
          {declared ? (
            declared.members.map((member) => {
              const on = chosen.includes(member);
              return (
                <label key={member} className="bus-inspector__member">
                  <input
                    type="checkbox"
                    checked={on}
                    onChange={() =>
                      onChange(
                        listParam,
                        on ? chosen.filter((name) => name !== member) : [...chosen, member],
                      )
                    }
                  />
                  {member}
                </label>
              );
            })
          ) : (
            <span className="inspector-hint">Pick a bus type to choose its members.</span>
          )}
          {chosen
            .filter((name) => !declared?.members.includes(name))
            .map((name) => (
              <span key={name} className="inspector-error" role="alert">
                &ldquo;{name}&rdquo; is not a member of {typeName || "any bus type"}.{" "}
                <button
                  type="button"
                  onClick={() =>
                    onChange(
                      listParam,
                      chosen.filter((other) => other !== name),
                    )
                  }
                >
                  Remove
                </button>
              </span>
            ))}
        </fieldset>
      ) : null}
    </div>
  );
}

export default BusInspector;
