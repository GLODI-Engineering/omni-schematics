/**
 * Does the compiler agree with itself about a component, and does this editor agree with it?
 *
 * gsim-core decision 0010 split the catalogue: the compiler declares which components it
 * supports and what each one needs, this repository owns how one is drawn and described.
 * Two owners can drift, and **drift between a symbol and a specification is this project's
 * recurring defect** -- the signal-domain port mismatches the owner reported were exactly
 * that, and they happened while a single file was supposedly preventing it. A single file
 * prevented nothing. This does (gsim-core#110).
 *
 * The two sides compared here are not a file and a copy of itself, which is what made this
 * check impossible before the split and worthless if done carelessly. They are the engine's
 * **two independent answers** about the same component:
 *
 *   gsim_py.catalog()       the component library -- a data file: ports, their domains,
 *                           their order, the parameters an inspector offers
 *   gsim_py.capabilities()  the compile registry -- Rust code: the card each type emits,
 *                           the terminals it writes positionally, the parameters it reads
 *
 * A netlist is positional, so `p n cp cn` and `cp cn p n` are different circuits. Nothing
 * compared those two lists until this file, and they disagree for two components.
 *
 * Pure on purpose: `gen-engine-catalog.mjs` runs it against the live engine, and
 * `the-compiler-and-the-editor-agree.test.ts` runs it against the committed answers and
 * mutates them to prove every rule still bites.
 */

/**
 * The six fields decision 0010 moved to this repository: what a component looks like and is
 * called, as opposed to what it compiles to. gsim-core 0.7.1 stopped declaring them (its
 * #115). The generator refuses a submission that declares one again, because two owners of a
 * label is exactly the drift the split was made to end.
 */
export const DISPLAY_FIELDS = Object.freeze([
  "label",
  "category",
  "description",
  "tags",
  "main_param",
  "symbol",
]);

/** Parameters that say what a block's ports *are*, which the editor draws and no card reads. */
const PORT_SHAPING_PARAMS = new Set(["input_names", "output_names", "n_inputs", "n_operands"]);

const domainOf = (port) => port?.kind?.domain ?? "";
const isPhysical = (port) => domainOf(port).startsWith("physical");
const isSignal = (port) => domainOf(port) === "signal";
const portList = (metadata, group) => {
  const list = metadata.ports?.[group];
  return Array.isArray(list) ? list : [];
};

/**
 * Every disagreement between the two answers, as stable `rule|id|detail` keys.
 *
 * Keys rather than prose so a known one can be named exactly in `KNOWN_DISAGREEMENTS`: a
 * ratchet needs an identity it can match, and a sentence that gets reworded is not one.
 */
export function agreementFindings(catalog, capabilities) {
  const types = new Map((capabilities.types ?? []).map((type) => [type.type, type]));
  const findings = [];
  // A rule that checks nothing reports success. These are asserted by the caller before the
  // empty result is believed -- this repository has shipped four gates that were green
  // because their loop never ran.
  const checked = { components: 0, terminals: 0, outputs: 0, params: 0 };

  for (const entry of catalog.components ?? []) {
    const id = entry.id;
    const compilesTo = entry.compiles_to ?? null;
    if (compilesTo === null) continue;

    const registry = types.get(compilesTo);
    if (registry === undefined) {
      findings.push(
        `unknown-type|${id}|compiles_to ${compilesTo}, which the registry does not list`,
      );
      continue;
    }
    checked.components += 1;

    const card = registry.emits?.card ?? "nothing";
    // `card: "nothing"` is a universal component: gsim-core resolves it away before any
    // target is called (decision 0006), so no card is written, no terminal is positional and
    // no parameter is read. There is nothing for the registry to agree with, and that is the
    // right answer rather than an exemption to apologise for.
    if (card === "nothing") continue;

    const terminals = [...portList(entry, "inputs"), ...portList(entry, "outputs")];
    // Ports the engine declares as drawn-but-unstamped: a `converter.phys2sig`'s `in` says
    // which node to read and is carried as `node=<net>`; a `converter.sig2phys`'s `out` says
    // what the block drives and is read back by name. Both are terminals a user wires and
    // neither is a position on a card, so neither belongs in the comparisons below.
    //
    // Read from the manifest rather than listed here: which ports these are is the engine's
    // statement, and a second copy on this side is the thing every rule in this file exists to
    // prevent. Schema 5 is where the field appears (gsim-core#149); against an older manifest
    // the set is empty and the old findings come back, which is the honest answer -- a version 4
    // engine really could not say.
    const unstamped = new Set(registry.unstamped_ports ?? []);
    const physical = terminals
      .filter(isPhysical)
      .filter((port) => !unstamped.has(port.id))
      .map((port) => port.id);
    const nodePorts = registry.node_ports ?? [];

    // A composite emits several cards, so there is no single positional list for the registry
    // to declare -- and gsim-core 0.10.0 declares the terminals *each* emitted card writes
    // instead (`emits.cards`, schema 4; gsim-core's own #282). Those are compared as a **set**,
    // not positionally, and the reason is load-bearing: the ideal transformer's `E` card writes
    // `p2 n2 p1 n1`, because that is what an `E` card means, while the component's pins are
    // primary-then-secondary. Comparing an order here would report a disagreement that is not
    // one.
    //
    // What the set catches is real and silent: a pin the catalogue draws and no card wires is a
    // terminal a user connects to nothing, and a port a card wires and no catalogue draws is a
    // node that appears in the netlist from nowhere. Either one exchanges or floats a winding
    // with a simulation that still runs.
    const composite = Array.isArray(registry.emits?.cards) ? registry.emits.cards.flat() : null;
    if (card === "composite") {
      if (composite === null) {
        // An engine older than schema 4 declared nothing about a composite's terminals. Said
        // out loud rather than skipped: a component the gate cannot check must not be
        // indistinguishable from one that agrees.
        findings.push(
          `terminal-order-unchecked|${id}|a composite card declares no terminal list, so ` +
            `${physical.join(" ")} is checked by nothing`,
        );
      } else {
        checked.terminals += Math.max(physical.length, composite.length);
        const drawn = new Set(physical);
        const wired = new Set(composite);
        const missing = [...drawn].filter((t) => !wired.has(t));
        const extra = [...wired].filter((t) => !drawn.has(t));
        if (missing.length > 0 || extra.length > 0) {
          findings.push(
            `composite-terminals|${id}|the catalogue draws ${physical.join(" ") || "(none)"} ` +
              `and the cards wire ${composite.join(" ") || "(none)"}`,
          );
        }
      }
    } else if (physical.length > 0 || nodePorts.length > 0) {
      checked.terminals += Math.max(physical.length, nodePorts.length);
      if (physical.join(" ") !== nodePorts.join(" ")) {
        findings.push(
          `terminal-order|${id}|the catalogue draws ${physical.join(" ") || "(none)"} and the ` +
            `card writes ${nodePorts.join(" ") || "(none)"}`,
        );
      }
    }

    // A port's *nature*: the catalogue says what domain a terminal carries, the registry says
    // whether it is a node the netlist names or a signal the block drives. One port cannot be
    // both, and a port that is drawn as one and compiled as the other is gsim-core#90's shape.
    const signalOutputs = portList(entry, "outputs")
      .filter(isSignal)
      .map((port) => port.id);
    const outputPorts = registry.output_ports ?? [];
    for (const port of terminals.filter(isPhysical)) {
      // An unstamped output is the declared shape of a named driver, not a confusion of two
      // natures: `sig2phys` is drawn so a user can point it at what it drives and read back by
      // name, and gsim-core#90 is what makes wiring it into a real node a refusal rather than a
      // silent zero. Before that it was a genuine disagreement and sat in the table below.
      if (unstamped.has(port.id)) continue;
      if (outputPorts.includes(port.id)) {
        findings.push(
          `port-nature|${id}|'${port.id}' is drawn as ${domainOf(port)} and compiled as a ` +
            "signal output",
        );
      }
    }
    // Only when the count is fixed. `dynamic_outputs` means the engine derives the ports from
    // the block's own parameters, so the registry's list is a floor and not the answer.
    if (!registry.dynamic_outputs) {
      checked.outputs += Math.max(signalOutputs.length, outputPorts.length);
      // The *drawn* set, unstamped ports included: a port drawn as electrical is not a
      // signal output the catalogue offers, whether or not it stamps. Narrowing this to the
      // filtered set made the gate report sig2phys's `out` as an output the catalogue does not
      // offer -- which it does offer, as a terminal.
      const nature = new Set(terminals.filter(isPhysical).map((port) => port.id));
      const expected = outputPorts.filter((name) => !nature.has(name));
      if (signalOutputs.join(" ") !== expected.join(" ")) {
        findings.push(
          `signal-outputs|${id}|the catalogue offers ${signalOutputs.join(" ") || "(none)"} and ` +
            `the card drives ${expected.join(" ") || "(none)"}`,
        );
      }
    }

    const declared = (entry.params ?? []).map((param) => param.id ?? param.name);
    const read = (registry.params ?? []).map((param) => param.param);
    const required = (registry.params ?? [])
      .filter((param) => param.required)
      .map((param) => param.param);
    checked.params += declared.length;

    // The direction that catches a stale editor: the card needs a value no inspector collects.
    for (const name of required) {
      if (!declared.includes(name)) {
        findings.push(
          `required-param-undeclared|${id}|the card reads '${name}' and no field offers it`,
        );
      }
    }
    // And the direction #110 names: "a symbol offering a field the compiler will not read is
    // a field a user fills in for nothing."
    for (const name of declared) {
      if (read.includes(name)) continue;
      if (registry.dynamic_outputs && PORT_SHAPING_PARAMS.has(name)) continue;
      if (PORT_SHAPING_PARAMS.has(name)) continue;
      findings.push(`param-never-read|${id}|'${name}' is offered and no card reads it`);
    }
  }

  return { findings: findings.sort(), checked };
}

/**
 * The disagreements that exist today, each one a defect with somewhere to go.
 *
 * A ratchet, not an excuse list: `catalogueDisagreements` fails on anything not here *and*
 * on anything here that has stopped disagreeing, so the list can only shrink and shrinking it
 * is a deliberate edit. The alternative was to land this gate red, which teaches people to
 * merge past a red gate -- and this repository already has one of those (#280).
 */
export const KNOWN_DISAGREEMENTS = Object.freeze({
  // Two entries for `converter.sig2phys` were struck here when gsim-core#90 was fixed. They
  // read "drawn as a node, compiled as a signal" and "the same port, counted from the other
  // end", and they were the right description of a real defect: the port was drawn to be wired
  // into a circuit and stamped nothing, so such a net had no driver and KCL solved it to a
  // silently wrong 0. The fix refuses that wiring by name, and gsim-core#149 added the
  // `unstamped_ports` field this file now reads -- so the port is no longer a disagreement to
  // tolerate but a declared shape, and the component is checked for every fault it might
  // actually have instead of being excused twice.
  //
  // Eleven entries were struck here when gsim-core 0.10.0 repaired them -- #281 (a dependent
  // source's terminals declared in the order its card writes them), #282 (a composite declares
  // the terminals each of its cards writes, so the three whose order exchanges a transformer's
  // windings are checked) and #283 (six parameters offered by an inspector and read by no
  // card). The ratchet is what made striking them mandatory rather than optional: the
  // generator fails on a known disagreement that has stopped disagreeing, so the table cannot
  // become a list of things that used to be wrong.
});

/**
 * The gate. `{ unexpected, repaired, checked }`, all three empty-or-counted for the caller.
 *
 * `repaired` is the half that keeps the ratchet honest: a known disagreement that has been
 * fixed must be struck from the table in the same change, or the table becomes a list of
 * things that used to be wrong and nobody can tell which still are.
 */
export function catalogueDisagreements(catalog, capabilities, table = KNOWN_DISAGREEMENTS) {
  const { findings, checked } = agreementFindings(catalog, capabilities);
  // `table` is injectable so the ratchet's *repaired* half can be exercised against a
  // synthetic entry. It used to be provable only against a real tolerated defect, which meant
  // the test had to be re-pointed every time one was fixed -- and once the table emptied, it
  // could not be proved at all.
  const known = new Set(Object.keys(table));
  return {
    unexpected: findings.filter((finding) => !known.has(finding)),
    repaired: [...known].filter((finding) => !findings.includes(finding)).sort(),
    checked,
  };
}
