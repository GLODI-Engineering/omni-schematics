import { useState } from "react";

import type { Engine } from "@gensim/gsim-wasm/compile";
import { resolveParams } from "@gensim/gsim-wasm/compile";
import type { ParamEntry } from "../model/types";
import { resolveSheetParams, sheetParamRefusals, useParamEngine } from "../params/readout";
import { ParamRowEditor } from "./ParamRowEditor";

export interface ParamTableEntry {
  name: string;
  value: string | number;
  unit?: string;
  doc?: string;
}

interface Props {
  params?: ParamTableEntry[];
  onChange?: (params: ParamTableEntry[]) => void;
}

// ── helpers ──────────────────────────────────────────────────────────────────

/**
 * Why this edit cannot stand, in the compiler's own words — or `null` if it can.
 *
 * This used to be `checkCycle`: a dependency map built with
 * `/^[A-Za-z_][A-Za-z0-9_]*$/` and a walk over it. An expression is not an identifier, so
 * `{a + 1}` contributed no edge, and a cycle written that way was **committed to the sheet with
 * no error shown** — measured in omni#330, which also recorded that the engine refuses the same
 * table. The user was told at Run, by the compiler, about an edit this panel had accepted
 * without comment.
 *
 * Following `{...}` dependencies means parsing §5.2, and since omni#329 the editor does not do
 * that. `resolveParams` answers over the table as it *would be* after this edit, which makes
 * this neither cycle-specific nor a second opinion: `{3 + }`, a reference to nothing, and a
 * value §5.1 gives no meaning to are all refused here, with the message the compile would give.
 *
 * `null` while the engine is still loading. The alternative is a hand-written guard for that
 * window, which is the thing being deleted — and an edit that slips through is still refused at
 * Run, which is where it was refused before this function existed at all.
 */
function refusalFor(
  engine: Engine | null,
  rows: ParamTableEntry[],
  name: string,
  value: string | number,
): string | null {
  if (engine === null) return null;
  const simulated = rows.map((row) => (row.name === name ? { ...row, value } : row));
  const readout = resolveParams(
    engine,
    simulated.map((row) => ({ name: row.name, value: row.value })),
    {},
  );
  return readout.params[name]?.refused ?? null;
}

// ── row state ─────────────────────────────────────────────────────────────────

interface CommittedRow {
  kind: "committed";
  entry: ParamTableEntry;
  nameError: string | null;
}

interface PendingRow {
  kind: "pending";
  draftName: string;
  nameError: string | null;
}

type RowState = CommittedRow | PendingRow;

// ── component ─────────────────────────────────────────────────────────────────

export function ParamTable({ params = [], onChange }: Props) {
  const engine = useParamEngine();
  const [rows, setRows] = useState<RowState[]>(() =>
    params.map(
      (p): CommittedRow => ({
        kind: "committed",
        entry: { ...p },
        nameError: null,
      }),
    ),
  );

  const committedRows = rows.filter((r): r is CommittedRow => r.kind === "committed");
  // The engine resolves the table these rows show beside each other, so a row written
  // `{Rload / 2}` reads as a number here exactly as it will on a card. The local version of
  // this kept only the rows that were already numbers, so every expression in the table read
  // as nothing beside every other.
  const resolvedParams = resolveSheetParams(
    engine,
    committedRows.map((r) => r.entry),
  );
  // Derived every render, never stored. #338: the refusal used to be computed only inside
  // `commitValue`, so a declaration that was *already* unresolvable when the sheet opened was
  // shown as an ordinary row — no marker, no message, and no value either, just the empty
  // space every resolving row fills with a number. The engine had the sentence the whole time
  // and this component threw it away.
  //
  // Deriving it also fixes it for the lazy engine: `useParamEngine` returns null until the
  // module lands, and a refusal computed into state on mount would never arrive. This one
  // appears on the render that follows the engine.
  const refusals = sheetParamRefusals(
    engine,
    committedRows.map((r) => r.entry),
  );

  function emitChange(committed: CommittedRow[]) {
    onChange?.(committed.map((r) => ({ ...r.entry })));
  }

  // ── add ────────────────────────────────────────────────────────────────────

  function addRow() {
    // Only one pending row at a time
    if (rows.some((r) => r.kind === "pending")) return;
    setRows((prev) => [...prev, { kind: "pending", draftName: "", nameError: null }]);
  }

  // ── commit pending name ────────────────────────────────────────────────────

  function commitPendingName(name: string) {
    if (name.trim().length === 0) {
      // discard empty
      setRows((prev) => prev.filter((r) => r.kind !== "pending"));
      return;
    }

    const committed = rows.filter((r): r is CommittedRow => r.kind === "committed");

    if (committed.some((r) => r.entry.name === name)) {
      setRows((prev) =>
        prev.map((r) =>
          r.kind === "pending" ? { ...r, draftName: name, nameError: "Name already in use" } : r,
        ),
      );
      return;
    }

    const newEntry: ParamTableEntry = { name, value: 0, unit: "", doc: "" };
    const newRow: CommittedRow = {
      kind: "committed",
      entry: newEntry,
      nameError: null,
    };
    const next: RowState[] = [...rows.filter((r) => r.kind !== "pending"), newRow];
    setRows(next);
    emitChange(next.filter((r): r is CommittedRow => r.kind === "committed"));
  }

  function cancelPending() {
    setRows((prev) => prev.filter((r) => r.kind !== "pending"));
  }

  // ── delete ────────────────────────────────────────────────────────────────

  function deleteRow(index: number) {
    const committed = rows.filter((r): r is CommittedRow => r.kind === "committed");
    const next = committed.filter((_, i) => i !== index);
    const nextFull: RowState[] = [...next, ...rows.filter((r) => r.kind === "pending")];
    setRows(nextFull);
    emitChange(next);
  }

  // ── edit committed fields ─────────────────────────────────────────────────

  function commitValue(index: number, value: string | number) {
    const committed = rows.filter((r): r is CommittedRow => r.kind === "committed");
    const row = committed[index];
    if (!row) return;

    const refusal = refusalFor(
      engine,
      committed.map((r) => r.entry),
      row.entry.name,
      value,
    );
    if (refusal) {
      setRows((prev) => {
        const cIdx = prev.findIndex(
          (r): r is CommittedRow => r.kind === "committed" && r.entry.name === row.entry.name,
        );
        if (cIdx === -1) return prev;
        const next = [...prev];
        next[cIdx] = {
          ...(next[cIdx] as CommittedRow),
          entry: { ...(next[cIdx] as CommittedRow).entry, value },
        };
        return next;
      });
      return;
    }

    setRows((prev) => {
      let committedCount = 0;
      return prev.map((r) => {
        if (r.kind !== "committed") return r;
        const current = committedCount;
        committedCount++;
        if (current !== index) return r;
        return { ...r, entry: { ...r.entry, value } };
      });
    });

    const nextCommitted = committed.map((r, i) =>
      i === index ? { ...r, entry: { ...r.entry, value } } : r,
    );
    emitChange(nextCommitted);
  }

  function commitUnit(index: number, unit: string) {
    const committed = rows.filter((r): r is CommittedRow => r.kind === "committed");
    const nextCommitted = committed.map((r, i) =>
      i === index ? { ...r, entry: { ...r.entry, unit } } : r,
    );
    setRows((prev) => {
      let committedCount = 0;
      return prev.map((r) => {
        if (r.kind !== "committed") return r;
        const current = committedCount;
        committedCount++;
        if (current !== index) return r;
        return { ...r, entry: { ...r.entry, unit } };
      });
    });
    emitChange(nextCommitted);
  }

  function commitDoc(index: number, doc: string) {
    const committed = rows.filter((r): r is CommittedRow => r.kind === "committed");
    const nextCommitted = committed.map((r, i) =>
      i === index ? { ...r, entry: { ...r.entry, doc } } : r,
    );
    setRows((prev) => {
      let committedCount = 0;
      return prev.map((r) => {
        if (r.kind !== "committed") return r;
        const current = committedCount;
        committedCount++;
        if (current !== index) return r;
        return { ...r, entry: { ...r.entry, doc } };
      });
    });
    emitChange(nextCommitted);
  }

  // ── render ────────────────────────────────────────────────────────────────

  let committedIndex = -1;

  return (
    <div className="param-table" data-testid="param-table">
      <table>
        <thead>
          <tr>
            <th>Name</th>
            <th>Value</th>
            <th>Unit</th>
            <th>Description</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.map((row, rowIdx) => {
            if (row.kind === "committed") {
              committedIndex++;
              const ci = committedIndex;
              return (
                <ParamRowEditor
                  // biome-ignore lint/suspicious/noArrayIndexKey: row order stable
                  key={rowIdx}
                  entry={row.entry as ParamEntry}
                  resolvedParams={resolvedParams}
                  nameError={row.nameError}
                  valueError={refusals[row.entry.name] ?? null}
                  onCommitName={() => {
                    /* committed rows: name editing not supported inline */
                  }}
                  onCommitValue={(v) => commitValue(ci, v)}
                  onCommitUnit={(u) => commitUnit(ci, u)}
                  onCommitDoc={(d) => commitDoc(ci, d)}
                  onDelete={() => deleteRow(ci)}
                />
              );
            }

            // pending row: only a name input
            return (
              <tr key="pending" className="param-row param-row--pending">
                <td colSpan={4}>
                  <input
                    type="text"
                    className="param-row__pending-name"
                    placeholder="param name"
                    value={row.draftName}
                    onChange={(e) => {
                      const val = e.currentTarget.value;
                      setRows((prev) =>
                        prev.map((r) =>
                          r.kind === "pending" ? { ...r, draftName: val, nameError: null } : r,
                        ),
                      );
                    }}
                    onBlur={(e) => commitPendingName(e.currentTarget.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter")
                        commitPendingName((e.currentTarget as HTMLInputElement).value);
                      if (e.key === "Escape") cancelPending();
                    }}
                  />
                  {row.nameError ? <span className="param-row__error">{row.nameError}</span> : null}
                </td>
                <td>
                  <button type="button" aria-label="Cancel add param" onClick={cancelPending}>
                    ×
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <button type="button" className="param-table__add-btn" aria-label="Add row" onClick={addRow}>
        + Add row
      </button>
    </div>
  );
}

export default ParamTable;
