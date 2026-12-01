/**
 * Reading a netlist the user brought with them.
 *
 * This is the half of the old `netlist/generate.ts` that was never the compiler's job done
 * twice. That file also emitted netlists -- 400 lines of union-find net resolution and SPICE
 * card formatting, in TypeScript, for a document `gsim-core` compiles -- and omni#111 deleted
 * it. What is left is here because **reading is not compiling**: this parses text that arrived
 * from outside the editor, which no compiler of ours produced and none of ours has to.
 */

/**
 * Best-effort detection of the top-level analysis card in an imported raw
 * netlist (.tran/.ac/.dc/.noise/.op), so signals get tagged with the
 * analysis that actually ran instead of whatever the UI's analysis-type
 * dropdown happened to be set to. ngspice/Xyce execute the netlist's own
 * cards regardless of what we detect here — this only affects manifest
 * metadata (axis labels, Bode-mode detection, unit display), not the
 * simulation itself. Scans for the first top-level card in file order; a
 * netlist declaring multiple analysis cards (rare — most declare exactly
 * one) only gets tagged with the first one found.
 */
export function detectAnalysisTypeFromNetlist(
  netlist: string,
): "TRAN" | "AC" | "DC" | "OP" | "NOISE" {
  for (const rawLine of netlist.split("\n")) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("*")) continue;
    const match = /^\.(tran|ac|dc|noise|op)\b/i.exec(trimmed);
    if (!match) continue;
    const card = (match[1] ?? "").toLowerCase();
    if (card === "tran") return "TRAN";
    if (card === "ac") return "AC";
    if (card === "dc") return "DC";
    if (card === "noise") return "NOISE";
    if (card === "op") return "OP";
  }
  return "TRAN";
}
