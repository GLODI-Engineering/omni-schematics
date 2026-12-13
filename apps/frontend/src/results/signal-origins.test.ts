/**
 * A signal name, resolved back to the component the user drew — against the compiler's own map.
 *
 * The map is not a fixture here. `examples/buck_converter.gsim_sch` is compiled by the real
 * engine, in the real bundle, and the names resolved are the ones in
 * `examples/expected-netlists/buck_converter.net` — so what is asserted is the thing #70 is
 * about end to end: that `I(Dsw)` finds the block the user called `sw`.
 *
 * That example is the case the issue says cannot be done any other way. The sheet's switch has
 * the block id `sw` and the compiler emitted the card `Dsw`, because the device letter is
 * prefixed onto an id that does not already start with it. A front end reimplementing that rule
 * cannot tell `Dsw` from a block whose id *is* `Dsw`, so it would have to answer `sw` for both,
 * and one of those answers would be wrong. Only the compiler knows, and only because it says so.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { beforeAll, describe, expect, it } from "vitest";

import type { Engine } from "@gensim/gsim-wasm/compile";
import { compileSchematic, initEngine, resetEngineForTests } from "../engine/engine";
import {
  blocksOfTarget,
  formatBlockPath,
  indexProvenance,
  originFieldsOf,
  originsOfSignal,
} from "./signal-origins";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const WASM = join(REPO_ROOT, "packages", "gsim-wasm", "pkg", "gsim_wasm_bg.wasm");

describe("the compiler's map, as the engine emits it", () => {
  let engine: Engine;
  let index: ReturnType<typeof indexProvenance>;

  beforeAll(async () => {
    resetEngineForTests();
    engine = await initEngine(new Uint8Array(readFileSync(WASM)));
    const document = JSON.parse(
      readFileSync(join(REPO_ROOT, "examples", "buck_converter.gsim_sch"), "utf8"),
    );
    const compiled = compileSchematic(engine, document);
    // The premise of the whole wire: the engine does fill this in. If it ever stops, every
    // assertion below would pass vacuously on an empty index, so it is checked outright.
    expect(compiled.provenance).not.toBeNull();
    index = indexProvenance(compiled.provenance);
    expect(index).not.toBeNull();
  }, 30_000);

  it("resolves a branch current to the block the user drew, not to the card's name", () => {
    // The netlist says `Dsw`. The sheet says `sw`. This is the lookup no front end could derive.
    expect(originsOfSignal(index, "I(Dsw)")).toEqual([{ blocks: ["sw"] }]);
    expect(originFieldsOf(index, "I(Dsw)")).toEqual({
      block: "sw",
      origins: [{ blocks: ["sw"] }],
    });
  });

  it("matches case-insensitively, because general-mna upper-cases element names", () => {
    expect(originsOfSignal(index, "I(DSW)")).toEqual([{ blocks: ["sw"] }]);
    expect(originsOfSignal(index, "i(dsw)")).toEqual([{ blocks: ["sw"] }]);
  });

  it("resolves a node voltage to every drawn port on that node", () => {
    // `n_cout_p` is where the inductor, the output capacitor and the load meet — three ports of
    // three different blocks, which is why a node voltage gets no single `block`.
    // The example is drawn with junction dots (#536), and the dot where the output rail meets
    // the capacitor is a drawn point of this node too: the map lists it by its one port, `node`.
    const origins = originsOfSignal(index, "V(n_cout_p)");
    expect(origins.length).toBeGreaterThan(1);
    const parts = origins.filter((origin) => origin.port !== "node");
    expect(new Set(parts.map((origin) => origin.blocks.join(".")))).toEqual(
      new Set(["l1", "cout", "rload"]),
    );
    for (const origin of origins) {
      expect(origin.port).toBeTruthy();
    }
    // Ambiguous, so no narrowed answer — but the full one is carried.
    expect(originFieldsOf(index, "V(n_cout_p)").block).toBeUndefined();
    expect(originFieldsOf(index, "V(n_cout_p)").origins).toEqual(origins);
  });

  it("resolves a signal-domain block's own output name through the elements", () => {
    // `gate` is a pulse-wave card: its signal is named after the block, not wrapped in `V(...)`.
    expect(originsOfSignal(index, "gate")).toEqual([{ blocks: ["gate"] }]);
  });

  it("resolves an event's target, which is an element name by definition", () => {
    expect(blocksOfTarget(index, "Dsw")).toEqual(["sw"]);
    expect(blocksOfTarget(index, "dsw")).toEqual(["sw"]);
    expect(blocksOfTarget(index, "no-such-card")).toBeNull();
  });

  it("answers nothing — not a placeholder — for a name it cannot resolve", () => {
    // The whole complaint of #70: every signal used to arrive stamped `general_simulator`.
    expect(originsOfSignal(index, "V(n_not_a_net)")).toEqual([]);
    expect(originsOfSignal(index, "I(Rnope)")).toEqual([]);
    expect(originFieldsOf(index, "V(n_not_a_net)")).toEqual({});
  });
});

describe("a map that is not there, or says nothing", () => {
  it("resolves nothing without a map, which is what an imported .cir has", () => {
    expect(indexProvenance(null)).toBeNull();
    expect(indexProvenance(undefined)).toBeNull();
    expect(indexProvenance({})).toBeNull();
    expect(indexProvenance({ elements: [], nets: [] })).toBeNull();
    expect(originsOfSignal(null, "I(Rload)")).toEqual([]);
    expect(originFieldsOf(null, "V(n_out)")).toEqual({});
    expect(blocksOfTarget(null, "Rload")).toBeNull();
  });

  it("drops an entry that names no block, rather than inventing an empty path", () => {
    const index = indexProvenance({
      elements: [{ element: "Rload", blocks: [] }],
      nets: [{ net: "n_out", ports: [{ blocks: [], port: "p1" }] }],
    });
    expect(index).toBeNull();
  });
});

describe("what gets a single block id and what does not", () => {
  const index = indexProvenance({
    elements: [
      { element: "Rload", blocks: ["load"], role: "element" },
      { element: "X2.Rin", blocks: ["X2", "in"], role: "element", def: "LEAF" },
      { element: "FT1_pri", blocks: ["T1"], role: "part", suffix: "pri" },
    ],
    nets: [
      { net: "n_probe", ports: [{ blocks: ["probe1"], port: "p1" }] },
      {
        net: "n_mid",
        ports: [
          { blocks: ["load"], port: "p2" },
          { blocks: ["Rbot"], port: "p1" },
        ],
      },
    ],
  });

  it("names the block for a top-level element", () => {
    expect(originFieldsOf(index, "I(Rload)").block).toBe("load");
  });

  it("names the parent block for one half of a composite", () => {
    expect(originFieldsOf(index, "I(FT1_pri)").block).toBe("T1");
  });

  it("names a port's block, and the port, for a node only one port sits on", () => {
    expect(originFieldsOf(index, "V(n_probe)")).toEqual({
      block: "probe1",
      port: "p1",
      origins: [{ blocks: ["probe1"], port: "p1" }],
    });
  });

  it("leaves `block` blank for a block inside a subcircuit instance", () => {
    // `in` is not a block the top sheet holds: the viewer has to open `X2` first (#357). Saying
    // `in` here would point at nothing, or at the wrong symbol.
    const fields = originFieldsOf(index, "I(X2.Rin)");
    expect(fields.block).toBeUndefined();
    expect(fields.origins).toEqual([{ blocks: ["X2", "in"] }]);
    expect(formatBlockPath(["X2", "in"])).toBe("X2 › in");
  });

  it("leaves `block` blank for a node two ports sit on, and keeps both", () => {
    const fields = originFieldsOf(index, "V(n_mid)");
    expect(fields.block).toBeUndefined();
    expect(fields.origins).toEqual([
      { blocks: ["load"], port: "p2" },
      { blocks: ["Rbot"], port: "p1" },
    ]);
  });

  it("does not split a dotted element name, which is a flattening prefix", () => {
    // `X2.Rin` is one name. Looking up `Rin` instead would find a block of another namespace.
    expect(originsOfSignal(index, "I(X2.Rin)")).toEqual([{ blocks: ["X2", "in"] }]);
    expect(originsOfSignal(index, "I(Rin)")).toEqual([]);
  });

  it("reads a power signal through the elements, like a current", () => {
    expect(originFieldsOf(index, "P(Rload)").block).toBe("load");
  });

  it("does not read a net name as an element, or the other way round", () => {
    expect(originsOfSignal(index, "V(Rload)")).toEqual([]);
    expect(originsOfSignal(index, "I(n_mid)")).toEqual([]);
  });
});
