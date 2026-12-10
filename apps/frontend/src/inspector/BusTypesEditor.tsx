/**
 * The sheet's bus types (#367, gsim-core decision 0011).
 *
 * A bus type is declared once per document, as a name and an ordered list of
 * member names, and every bus block refers to it by name. No block may carry a
 * membership of its own, so this panel is the one place a bus is defined.
 * It sits beside the `.PARAM` table and the build plan for the same reason they
 * exist: each is something the sheet declares once and its blocks use.
 *
 * Members are edited as one comma- or line-separated list, because their order
 * is part of the type (it is the creator's pin order) and a list reads in that
 * order. A list with a blank or repeated member is not committed: the engine
 * would refuse it as `invalid-bus-type`, and saying so here is earlier.
 */
import { useEffect, useState } from "react";

export interface BusTypeEntry {
  name: string;
  members: string[];
  doc?: string;
}

export interface BusTypesEditorProps {
  types: BusTypeEntry[];
  /** How many bus blocks on the sheet name each type, for the delete warning. */
  usage: Record<string, number>;
  onChange: (types: BusTypeEntry[], renamed?: { from: string; to: string }) => void;
}

function parseMembers(raw: string): string[] {
  return raw
    .split(/[,\n]/)
    .map((name) => name.trim())
    .filter((name) => name !== "");
}

/** Why a member list cannot be committed, or `null` when it can. */
export function membersProblem(members: string[]): string | null {
  if (members.length === 0) return "A bus type needs at least one member.";
  const seen = new Set<string>();
  for (const member of members) {
    if (seen.has(member)) return `"${member}" is listed twice.`;
    seen.add(member);
  }
  return null;
}

function freshName(types: BusTypeEntry[]): string {
  for (let i = 1; ; i += 1) {
    const name = `bus${i}`;
    if (!types.some((entry) => entry.name === name)) return name;
  }
}

function TypeRow({
  entry,
  index,
  types,
  usage,
  onChange,
}: {
  entry: BusTypeEntry;
  index: number;
  types: BusTypeEntry[];
  usage: Record<string, number>;
  onChange: BusTypesEditorProps["onChange"];
}) {
  const [name, setName] = useState(entry.name);
  const [members, setMembers] = useState(entry.members.join(", "));
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => setName(entry.name), [entry.name]);
  useEffect(() => setMembers(entry.members.join(", ")), [entry.members]);

  const replace = (next: BusTypeEntry, renamed?: { from: string; to: string }) => {
    const all = types.map((other, i) => (i === index ? next : other));
    if (renamed) onChange(all, renamed);
    else onChange(all);
  };

  const commitName = () => {
    const trimmed = name.trim();
    if (trimmed === entry.name) return;
    if (trimmed === "") {
      setProblem("A bus type needs a name.");
      return;
    }
    if (types.some((other, i) => i !== index && other.name === trimmed)) {
      setProblem(`A bus type named "${trimmed}" already exists.`);
      return;
    }
    setProblem(null);
    replace({ ...entry, name: trimmed }, { from: entry.name, to: trimmed });
  };

  const commitMembers = () => {
    const parsed = parseMembers(members);
    const why = membersProblem(parsed);
    setProblem(why);
    if (why) return;
    if (parsed.join("\u0000") !== entry.members.join("\u0000")) {
      replace({ ...entry, members: parsed });
    }
  };

  const used = usage[entry.name] ?? 0;
  return (
    <li className="bus-types__row" data-bus-type={entry.name}>
      <label className="bus-types__field">
        <span>Name</span>
        <input
          className="inspector-input"
          value={name}
          onChange={(event) => setName(event.currentTarget.value)}
          onBlur={commitName}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
          }}
        />
      </label>
      <label className="bus-types__field bus-types__field--members">
        <span>Members, in order</span>
        <input
          className="inspector-input"
          value={members}
          placeholder="v_out, i_l"
          onChange={(event) => setMembers(event.currentTarget.value)}
          onBlur={commitMembers}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
          }}
        />
      </label>
      <button
        type="button"
        className="bus-types__delete"
        aria-label={`Delete bus type ${entry.name}`}
        title={
          used > 0
            ? `${used} bus block${used === 1 ? "" : "s"} name this type and will refer to nothing`
            : "Delete this bus type"
        }
        onClick={() => onChange(types.filter((_, i) => i !== index))}
      >
        Delete
      </button>
      {used > 0 ? (
        <span className="bus-types__usage">
          Used by {used} bus block{used === 1 ? "" : "s"}
        </span>
      ) : null}
      {problem ? (
        <span className="inspector-error" role="alert">
          {problem}
        </span>
      ) : null}
    </li>
  );
}

export function BusTypesEditor({ types, usage, onChange }: BusTypesEditorProps) {
  return (
    <div className="bus-types">
      {types.length === 0 ? (
        <p className="inspector-hint">
          This sheet declares no bus type. A bus creator, selector or assignment names one here.
        </p>
      ) : (
        <ul className="bus-types__list">
          {types.map((entry, index) => (
            <TypeRow
              key={`${index}:${entry.name}`}
              entry={entry}
              index={index}
              types={types}
              usage={usage}
              onChange={onChange}
            />
          ))}
        </ul>
      )}
      <button
        type="button"
        className="bus-types__add"
        onClick={() => onChange([...types, { name: freshName(types), members: ["m1"] }])}
      >
        Add bus type
      </button>
    </div>
  );
}

export default BusTypesEditor;
