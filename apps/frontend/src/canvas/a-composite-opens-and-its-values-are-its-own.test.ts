/**
 * Opening a composite: the editor presents the hierarchy, the compiler flattens it (#275).
 *
 * gsim-core decision 0010 gives the compiler the semantics of hierarchy — flattening *is*
 * compilation — and gives this repository its **presentation**: opening a block, drawing its
 * interior, editing inside it. The engine's half arrived in gsim-core 0.10.0, where a
 * definition can **promote** an inner device's value as a parameter of the outer component, so
 * there is now something real to open. The owner's words for what it is for:
 *
 * > *"When you double click on them, they are not one component, but there are many in them,
 * > and you can choose the value of any one of them independently."*
 *
 * Both halves of that sentence are asserted here, because only one of them is obvious:
 *
 *  - **many in them** — the body opens, and an edit inside it lands in the document. A
 *    composite's body is a `SubcktDef` in `model.subckt_defs`, not a `Model` held on the block
 *    the way a grouped subsystem's is, so the navigation had to learn a second kind of step.
 *  - **independently** — each instance's promoted values are its own. That is what the X card's
 *    `name=value` tail is emitted from, and it is why a promoted parameter's field writes to the
 *    *instance* and not to the definition.
 *
 * The one thing that is *not* independent is the topology, and a test pins that too: open one
 * instance, delete a device, and every instance of that definition loses it. The breadcrumb
 * says so on the way in.
 */

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import Ajv from "ajv/dist/2020";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { Engine } from "@gensim/gsim-wasm/compile";
import { compileSchematic, initEngine, resetEngineForTests } from "../engine/engine";

import { deserialize } from "../file/deserializer";
import { serialize } from "../file/serializer";
import type { Block, Model, SubcktDef, Wire } from "../model/types";
import { useGraphStore } from "../store/graph";
import { defBodyAsModel, defFor, isOpenable, resolveModelAtPath } from "../store/model";
import {
  SUBCKT_BOUNDARY_TYPE,
  resolveBlockMetadata,
  synthesizeSubcktMetadata,
} from "./subckt-metadata";

const device = (id: string, type: string, params: Record<string, unknown>): Block => ({
  id,
  type,
  paradigm: "physical-network",
  domain: "physical-electrical",
  fidelity: "ideal",
  position: [0, 0],
  rotation: 0,
  mirror: "none",
  params: params as Block["params"],
  ic: {},
});

const wire = (id: string, from: [string, string], to: [string, string]): Wire => ({
  id,
  from: { block: from[0], port: from[1] },
  to: { block: to[0], port: to[1] },
  waypoints: [],
  pinned: false,
  net: null,
  kind: "physical-electrical",
});

/** The real resistor: R in series with L, C across the pair, all three promoted. */
function realResistorDef(): SubcktDef {
  return {
    id: "rreal",
    name: "RREAL",
    body: "",
    ports: [
      { id: "p", kind: "physical-electrical" },
      { id: "n", kind: "physical-electrical" },
    ],
    promoted: [
      { name: "R", block: "R1", param: "R" },
      { name: "L", block: "L1", param: "L" },
      { name: "C", block: "C1", param: "C" },
    ],
    blocks: [
      device("R1", "passive.resistor", { R: 1000 }),
      device("L1", "passive.inductor", { L: 1e-6 }),
      device("C1", "passive.capacitor", { C: 1e-12 }),
    ],
    wires: [wire("w1", ["R1", "n"], ["L1", "p"])],
  };
}

const instance = (id: string, params: Record<string, unknown>): Block => ({
  id,
  type: "spice-subckt.instance",
  paradigm: "spice-subckt",
  domain: "physical-electrical",
  fidelity: "n_a",
  position: [0, 0],
  rotation: 0,
  mirror: "none",
  params: params as Block["params"],
  ic: {},
  subckt_ref: "rreal",
});

/** Two instances of one composite, with different values. */
function sheet(): Model {
  return {
    id: "root",
    name: "Root",
    grid: 10,
    params: [],
    blocks: [instance("X1", { R: 100, L: 0.002 }), instance("X2", { R: 220 })],
    wires: [],
    lines: [],
    nets: [],
    simulation: {},
    metadata: {},
    subckt_defs: [realResistorDef()],
  };
}

// ---------------------------------------------------------------------------------------------
// It opens
// ---------------------------------------------------------------------------------------------

describe("a composite opens", () => {
  it("is openable, and says so before anything tries", () => {
    const model = sheet();
    expect(isOpenable(model, model.blocks[0] as Block)).toBe(true);
  });

  it("resolves to its definition's body, not to the sheet", () => {
    const model = sheet();
    const body = resolveModelAtPath(model, ["X1"]);
    expect(body?.blocks.map((b) => b.id)).toEqual(["R1", "L1", "C1"]);
    expect(body?.wires.map((w) => w.id)).toEqual(["w1"]);
    expect(body?.name).toBe("RREAL");
  });

  it("resolves the same body from either instance, because there is one definition", () => {
    const model = sheet();
    expect(resolveModelAtPath(model, ["X1"])?.blocks).toEqual(
      resolveModelAtPath(model, ["X2"])?.blocks,
    );
  });

  it("is not openable when the definition carries only raw SPICE text", () => {
    // A legitimate state, not an error: an external subcircuit has no blocks to draw and no
    // wires to edit. Offering to open an empty sheet would be worse than not offering.
    const model = sheet();
    const def = model.subckt_defs?.[0] as SubcktDef;
    def.blocks = [];
    def.body = "R1 p n 1k";
    expect(isOpenable(model, model.blocks[0] as Block)).toBe(false);
    expect(resolveModelAtPath(model, ["X1"])).toBeNull();
  });

  it("is not openable when subckt_ref names no definition at all", () => {
    const model = sheet();
    model.subckt_defs = [];
    expect(isOpenable(model, model.blocks[0] as Block)).toBe(false);
  });

  it("borrows nothing from the sheet it was opened from", () => {
    // A definition has no analysis of its own, and showing the sheet's would say it did: the
    // run button would offer to simulate a definition with the enclosing sheet's settings.
    //
    // Asserted through `resolveModelAtPath`, the path the canvas actually opens with, rather
    // than against `defBodyAsModel` alone -- a property asserted only of the pure function
    // cannot fail if the resolver starts copying the sheet's fields in on its way past.
    const model = sheet();
    model.simulation = { analyses: [{ kind: "transient", tstop: 1 }] } as Model["simulation"];
    const body = resolveModelAtPath(model, ["X1"]) as Model;
    expect(body.simulation).toEqual({});
    expect(body.nets).toEqual([]);
    expect(body.lines).toEqual([]);
    expect(body.grid).toBe(model.grid);
    // And the adapter alone agrees, so the two cannot drift.
    const direct = defBodyAsModel(defFor(model, model.blocks[0] as Block) as SubcktDef, model.grid);
    expect(direct.simulation).toEqual({});
  });
});

// ---------------------------------------------------------------------------------------------
// Its interior is editable, and the edit survives
// ---------------------------------------------------------------------------------------------

describe("the interior is editable", () => {
  beforeEach(() => {
    useGraphStore.getState().loadDocument({ schema_version: 2, model: sheet() });
  });

  it("an edit inside a composite lands on the definition", () => {
    const store = useGraphStore.getState();
    store.transact("edit inside", () => {
      store.mutateModelAtPath(["X1"], (model) => {
        model.blocks = model.blocks.map((block) =>
          block.id === "R1" ? { ...block, params: { ...block.params, R: 47 } } : block,
        );
      });
    });
    const def = useGraphStore.getState().document.model.subckt_defs?.[0];
    expect(def?.blocks?.find((b) => b.id === "R1")?.params.R).toBe(47);
  });

  it("a device added inside a composite is in the definition, not on the sheet", () => {
    const store = useGraphStore.getState();
    store.transact("add inside", () => {
      store.mutateModelAtPath(["X1"], (model) => {
        model.blocks.push(device("R2", "passive.resistor", { R: 10 }));
      });
    });
    const document = useGraphStore.getState().document;
    expect(document.model.blocks.map((b) => b.id)).toEqual(["X1", "X2"]);
    expect(document.model.subckt_defs?.[0]?.blocks?.map((b) => b.id)).toEqual([
      "R1",
      "L1",
      "C1",
      "R2",
    ]);
  });

  it("a reassignment of the body's blocks is not lost, which a copy would make it", () => {
    // The failure this guards is specific and would have been invisible in a screenshot: every
    // mutation in this repository is written as `model.blocks = model.blocks.map(...)`, and a
    // composite's body is an adapter over the definition rather than the object the document
    // holds. Without the write-back in `resolveModelTargetAtPath`, the edit would render once
    // and be gone on the next read.
    const store = useGraphStore.getState();
    store.transact("delete inside", () => {
      store.mutateModelAtPath(["X1"], (model) => {
        model.blocks = model.blocks.filter((block) => block.id !== "C1");
        model.wires = [];
      });
    });
    const def = useGraphStore.getState().document.model.subckt_defs?.[0];
    expect(def?.blocks?.map((b) => b.id)).toEqual(["R1", "L1"]);
    expect(def?.wires).toEqual([]);
  });

  it("the topology is shared by every instance, and that is the hazard worth knowing", () => {
    // The owner asked for each instance's *values* to be independent, and they are. The
    // interior is not: it is one definition. Open X1, delete a device, and X2 loses it too.
    const store = useGraphStore.getState();
    store.transact("delete inside", () => {
      store.mutateModelAtPath(["X1"], (model) => {
        model.blocks = model.blocks.filter((block) => block.id !== "L1");
      });
    });
    const model = useGraphStore.getState().document.model;
    expect(resolveModelAtPath(model, ["X2"])?.blocks.map((b) => b.id)).toEqual(["R1", "C1"]);
  });
});

// ---------------------------------------------------------------------------------------------
// Each instance's promoted values are its own
// ---------------------------------------------------------------------------------------------

describe("the promoted values are the instance's own", () => {
  it("offers one inspector field per promoted value, naming the device it drives", () => {
    const metadata = synthesizeSubcktMetadata(realResistorDef());
    expect(metadata.params?.map((p) => p.name)).toEqual(["R", "L", "C"]);
    expect(metadata.params?.map((p) => p.label)).toEqual(["R (R1.R)", "L (L1.L)", "C (C1.C)"]);
  });

  it("defaults each field to the inner device's own value", () => {
    // Not to a default stored on the promotion: that is the engine's rule too, and a second
    // copy would disagree with what a user sees when they open the composite.
    const metadata = synthesizeSubcktMetadata(realResistorDef());
    expect(metadata.params?.map((p) => p.default)).toEqual([1000, 1e-6, 1e-12]);
  });

  it("follows the inner value when it changes, rather than serving a cached number", () => {
    // The metadata is cached on a signature of the definition. The signature did not include
    // parameter values, so without the promotion entries in it this would go on offering 1000
    // after the resistance inside was changed -- stale by exactly one edit.
    const before = synthesizeSubcktMetadata(realResistorDef());
    expect(before.params?.[0]?.default).toBe(1000);
    const edited = realResistorDef();
    (edited.blocks as Block[])[0].params.R = 47;
    expect(synthesizeSubcktMetadata(edited).params?.[0]?.default).toBe(47);
  });

  it("still offers a field whose promotion the compiler would refuse", () => {
    // A promotion naming a parameter the device does not have is refused by name
    // (`bad-promotion`). The field stays, with no default: one that vanished from the inspector
    // would tell a user nothing about why their composite will not compile.
    const def = realResistorDef();
    def.promoted = [{ name: "Rser", block: "R1", param: "resistance" }];
    const metadata = synthesizeSubcktMetadata(def);
    expect(metadata.params?.map((p) => p.name)).toEqual(["Rser"]);
    expect(metadata.params?.[0]?.default).toBeUndefined();
  });

  it("offers nothing when a definition promotes nothing", () => {
    const def = realResistorDef();
    def.promoted = [];
    expect(synthesizeSubcktMetadata(def).params).toEqual([]);
  });

  it("reaches the inspector through the metadata the instance resolves to", () => {
    const model = sheet();
    const metadata = resolveBlockMetadata(model.blocks[0] as Block, {}, model.subckt_defs);
    expect(metadata?.params?.map((p) => p.name)).toEqual(["R", "L", "C"]);
  });

  it("keeps the two instances' values apart", () => {
    // The whole point, and the thing that used to be impossible: one definition, two sets of
    // numbers. Each value lives on its own instance block, which is what the X card's
    // `name=value` tail is emitted from.
    const model = sheet();
    expect(model.blocks[0]?.params).toEqual({ R: 100, L: 0.002 });
    expect(model.blocks[1]?.params).toEqual({ R: 220 });
    const def = model.subckt_defs?.[0];
    expect(def?.params ?? []).toEqual([]);
  });

  it("writes a promoted value to the instance and not to the definition", () => {
    const store = useGraphStore.getState();
    store.loadDocument({ schema_version: 2, model: sheet() });
    store.transact("set a promoted value", () => {
      store.mutateModelAtPath([], (model) => {
        model.blocks = model.blocks.map((block) =>
          block.id === "X2" ? { ...block, params: { ...block.params, R: 330 } } : block,
        );
      });
    });
    const model = useGraphStore.getState().document.model;
    expect(model.blocks.find((b) => b.id === "X2")?.params.R).toBe(330);
    expect(model.blocks.find((b) => b.id === "X1")?.params.R).toBe(100);
    expect(model.subckt_defs?.[0]?.blocks?.find((b) => b.id === "R1")?.params.R).toBe(1000);
  });
});

// ---------------------------------------------------------------------------------------------
// The definition's own boundary is drawn as its edge, not as a broken reference
// ---------------------------------------------------------------------------------------------

describe("the boundary inside a definition", () => {
  const boundary = (): Block => ({
    id: "rreal",
    type: SUBCKT_BOUNDARY_TYPE,
    paradigm: "spice-subckt",
    domain: "mixed",
    fidelity: "n_a",
    position: [0, 0],
    rotation: 0,
    mirror: "none",
    params: {},
    ic: {},
  });

  it("is not drawn as a broken subcircuit reference", () => {
    // It carries `paradigm: "spice-subckt"` and no `subckt_ref`, so it used to take the
    // instance path and fall through to the broken-reference fallback: opening a composite
    // showed a red "subcircuit: missing subcircuit" box sitting in the user's own circuit.
    const model = sheet();
    const def = model.subckt_defs?.[0] as SubcktDef;
    def.blocks = [boundary(), ...(def.blocks ?? [])];
    const metadata = resolveBlockMetadata(def.blocks[0] as Block, {}, model.subckt_defs);
    expect(metadata).not.toBeNull();
    expect(metadata?.type).toBe(SUBCKT_BOUNDARY_TYPE);
    expect(metadata?.label).toBe("RREAL");
  });

  it("carries one port per terminal the definition declares, so a wire lands on it", () => {
    const model = sheet();
    const def = model.subckt_defs?.[0] as SubcktDef;
    def.blocks = [boundary(), ...(def.blocks ?? [])];
    const metadata = resolveBlockMetadata(def.blocks[0] as Block, {}, model.subckt_defs);
    const ids = [...(metadata?.ports?.inputs ?? []), ...(metadata?.ports?.outputs ?? [])].map(
      (port) => port.id,
    );
    expect(ids.sort()).toEqual(["n", "p"]);
  });

  it("still draws when it belongs to no definition this model holds", () => {
    // A body opened from a document whose definition has gone missing is a broken document,
    // and it should read as an empty boundary rather than crash the canvas.
    const metadata = resolveBlockMetadata(boundary(), {}, []);
    expect(metadata?.type).toBe(SUBCKT_BOUNDARY_TYPE);
    expect(metadata?.ports?.inputs ?? []).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// And it survives a save and a reopen
// ---------------------------------------------------------------------------------------------

describe("a composite survives a save and a reopen", () => {
  it("round-trips the promotion table through the writer and the loader", () => {
    // #275's "done when" includes this, and it is not free: `promoted` is a new field, and the
    // document schema sets `additionalProperties: false`, so a definition carrying one would
    // have been rejected by the loader's own validator until the schema declared it.
    const document = { schema_version: 2 as const, model: sheet() };
    const reopened = deserialize(serialize(document));
    const def = reopened.model.subckt_defs?.[0];
    expect(def?.promoted).toEqual([
      { name: "R", block: "R1", param: "R" },
      { name: "L", block: "L1", param: "L" },
      { name: "C", block: "C1", param: "C" },
    ]);
    // And the instances' own values, which are what makes the two distinguishable.
    expect(reopened.model.blocks.map((b) => b.params)).toEqual([{ R: 100, L: 0.002 }, { R: 220 }]);
    // Reopened, it is still openable and still resolves to the same body.
    expect(resolveModelAtPath(reopened.model, ["X1"])?.blocks.map((b) => b.id)).toEqual([
      "R1",
      "L1",
      "C1",
    ]);
  });

  it("validates against the document schema, and a malformed promotion does not", () => {
    // The second half is what proves the schema is doing work rather than accepting anything:
    // a promotion that names no inner parameter cannot be written, so it cannot be loaded
    // either.
    const schemaPath = resolve(
      dirname(fileURLToPath(import.meta.url)),
      "../../../../packages/schemas/definitions/model/gsim_sch.schema.json",
    );
    const validate = new Ajv({ strict: false }).compile(
      JSON.parse(readFileSync(schemaPath, "utf-8")),
    );
    const document = JSON.parse(serialize({ schema_version: 2, model: sheet() }));
    expect(validate(document)).toBe(true);

    document.model.subckt_defs[0].promoted = [{ name: "R", block: "R1" }];
    expect(validate(document)).toBe(false);

    document.model.subckt_defs[0].promoted = [{ name: "2R", block: "R1", param: "R" }];
    expect(validate(document)).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------
// And the engine in this editor compiles what the editor writes
// ---------------------------------------------------------------------------------------------

describe("a composite the editor holds reaches a netlist", () => {
  const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
  let engine: Engine;

  beforeAll(async () => {
    resetEngineForTests();
    const bytes = readFileSync(
      join(REPO_ROOT, "packages", "gsim-wasm", "pkg", "gsim_wasm_bg.wasm"),
    );
    engine = await initEngine(new Uint8Array(bytes));
  }, 30_000);

  it("emits a .subckt with the promoted formals and two instances that differ", () => {
    // The whole loop, through the **committed bundle** rather than a crate built beside it: a
    // document this editor writes, compiled by the engine this extension ships, into the
    // netlist the solver binds. Opening and editing a composite would be of no use if what it
    // produced did not compile, and nothing else here would notice.
    const document = JSON.parse(
      readFileSync(join(REPO_ROOT, "tests", "vscode-ui", "fixtures", "composite.gsim_sch"), "utf8"),
    );
    const { netlist, notes } = compileSchematic(engine, document);
    expect(notes).toEqual([]);

    // The definition's formals come from the promotions, defaulting to the inner devices' own
    // values, and each inner device reads its formal.
    expect(netlist).toContain(".subckt RREAL p n R=1000 L=1e-6 C=1e-12");
    const body = netlist.split(".subckt RREAL")[1]?.split(".ends RREAL")[0] ?? "";
    expect(body).toMatch(/^R1 p \S+ \{R\}$/m);
    expect(body).toMatch(/^L1 \S+ n \{L\}$/m);
    expect(body).toMatch(/^C1 p n \{C\}$/m);

    // And the two instances carry their own values -- the property that makes one definition
    // two components.
    expect(netlist).toMatch(/^X1 \S+ \S+ RREAL R=100 L=0.001$/m);
    expect(netlist).toMatch(/^X2 \S+ \S+ RREAL R=220$/m);
  });
});
