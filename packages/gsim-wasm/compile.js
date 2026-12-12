/**
 * The one route from a `.gsim_sch` document to a netlist.
 *
 * Plain JavaScript on purpose. Three callers have to take *the same* route
 * through the engine, and they do not share a build:
 *
 *   - the webview (`apps/frontend/src/engine/engine.ts`), bundled by Vite;
 *   - `scripts/check-examples.mjs`, a bare Node script with no transpiler;
 *   - the extension host, and the release gate, which are also bare Node.
 *
 * TypeScript would exclude the second and third; a copy in each would
 * reintroduce #143 — a gate and a product reaching the compiler by two
 * different routes, so that a transform on one of them is invisible to the
 * other by construction. That bug cost every example its ability to compile
 * while the gate reported five examples OK. There is one route and this is it.
 *
 * It is also the whole of what `simulator.compiler.gsim_py_netlist` and
 * `simulator.compiler.compile_input` used to be: wrap a bare model into a
 * document, let the engine validate and canonicalise it, compile the model
 * inside. Everything else those modules did — expression evaluation,
 * Goto/From resolution, subcircuit flattening, loading, writing — the engine
 * does, and did already.
 */

/** The document schema version `loadDocument` accepts. */
export const SCHEMA_VERSION = 2;

/** The only compile target the engine has. */
export const DEFAULT_TARGET = "general-simulator";

/**
 * A document, in the shape the engine is given.
 *
 * `input` may be any of the three things a caller actually holds:
 *
 *   - the text of a `.gsim_sch` file (`scripts/check-examples.mjs`);
 *   - a parsed `{schema_version, model}` document;
 *   - a bare model — what the editor's own store holds, and what the IPC
 *     `simulate` payload used to carry.
 *
 * A bare model is wrapped rather than compiled directly, so that every caller
 * goes through `loadDocument` and gets the engine's own schema check. The
 * input is never modified.
 */
export function asDocumentText(input) {
  const parsed = typeof input === "string" ? JSON.parse(input) : input;
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new TypeError("a .gsim_sch document is a JSON object");
  }
  if ("schema_version" in parsed && "model" in parsed) {
    return JSON.stringify(parsed);
  }
  return JSON.stringify({ schema_version: SCHEMA_VERSION, model: parsed });
}

/**
 * Compile a document to netlist text, with the compiler's own notes.
 *
 * `engine` is the initialised `@gensim/gsim-wasm` module namespace — see
 * `./node.js` for Node and `apps/frontend/src/engine/engine.ts` for the
 * webview. Passed in rather than imported here because initialising the
 * WebAssembly module is the one thing that differs between the two, and a
 * module that fetches its own `.wasm` cannot serve both.
 *
 * Returns `{netlist, notes, provenance, codeBuild, params, blockParams}` — the
 * engine's own shape, unaltered.
 * `notes` are decisions the compiler made *for* the user rather than errors:
 * the reference net it picked, and the DC references it added for nodes
 * nothing else ties down. That second kind has to reach the user, because the
 * alternative is silent — an unreferenced node does not fail the solve, it
 * returns a different answer.
 *
 * Throws the engine's own `Error`, message and all, on a document that does
 * not compile (`floating-port`, `unknown-type`, a missing parameter).
 *
 * `options.buildRoot` (`{root, sheetDir}`, #516) is what the host knows that the document does
 * not: the workspace folder the sheet sits in, and its directory relative to it. With one, the
 * engine's `compileIn` lets a build plan reach files anywhere under that root and refuses a path
 * that leaves it, naming the root (gsim-core#256). Without one, `compile`'s old rule holds: no
 * `..` in a build path at all. Every caller that has a root passes it here, so the webview's
 * compile, the example checker and the release gate give one verdict (decision 0003).
 */
export function compileDocument(engine, input, target = DEFAULT_TARGET, options = {}) {
  const document = JSON.parse(engine.loadDocument(asDocumentText(input)));
  const model = "model" in document ? document.model : document;
  const modelJson = JSON.stringify(model);
  const root = options.buildRoot;
  const result = JSON.parse(
    root
      ? engine.compileIn(
          modelJson,
          target,
          JSON.stringify({ build_root: { root: root.root, sheet_dir: root.sheetDir } }),
        )
      : engine.compile(modelJson, target),
  );
  return {
    netlist: result.netlist,
    notes: result.notes ?? [],
    provenance: result.provenance ?? null,
    // The sheet's build, resolved by the same `compile()` call that produced the
    // netlist and from the same read of the parameters -- which is the whole
    // claim of `gsim-core`'s decision 0009: a `-D` and a netlist card carry the
    // *same* number because one pass produced both. Dropping it here left the
    // host with no way to build anything, so a C block's library was whatever
    // happened to be on disk. `null` for every sheet that carries no plan,
    // which is every document written before 0009.
    codeBuild: result.code_build ?? null,
    // What the parameters resolved to, which until #309 this route dropped -- so
    // `gsim-core`'s answer to "what did `rload.R` become" existed in the reply and
    // nowhere a caller could read it, and the editor went on evaluating §5.2 itself
    // (gsim-core#106). Carried as the engine sends them, including the shape of the
    // values: a *number* when the engine resolved one, and a *string* either when the
    // parameter is an enum (`{"domain": "voltage"}`) or when the text was carried
    // through unresolved -- a half-typed `"{3 +"` comes back verbatim rather than
    // refused. A caller wanting a resolved number must therefore check that it got
    // one; it cannot assume.
    params: result.params ?? {},
    blockParams: result.block_params ?? {},
  };
}

/**
 * What a draft's parameters resolve to, without compiling anything.
 *
 * `declarations` is a model's `params` array and `values` an object of written
 * values — one block's parameters, a simulation directive's numeric fields —
 * resolved against it. The reply is `{params, values}`, each entry exactly one
 * of `{resolved}`, `{asWritten: true}` or `{refused: "<message>"}`.
 *
 * ## Why this is not `compileDocument(...).blockParams`
 *
 * `blockParams` answers for a document that compiled **whole**. The caller here
 * is the inspector's resolved-value readout, which answers while the user is
 * typing on a sheet that is usually half-drawn: served from a compile, one
 * undrawn wire anywhere — a floating port on an unrelated block — blanked every
 * readout on the panel, and a half-typed `{3 +` came back as itself rather than
 * refused. So the editor kept its own §5.2 evaluator for the one case it
 * actually displayed, which is the drift `gsim-core#106` exists to end.
 *
 * This asks a question that cannot be incomplete: no circuit, no ports, no
 * analyses. It lives on this route rather than in the frontend for the same
 * reason the compile does — the webview, the gates and the extension host do
 * not share a build, and a copy in each is how #143 happened.
 */
export function resolveParams(engine, declarations = [], values = {}) {
  const reply = JSON.parse(
    engine.resolveParams(JSON.stringify(declarations ?? []), JSON.stringify(values ?? {})),
  );
  return { params: reply.params ?? {}, values: reply.values ?? {} };
}

/**
 * The entries of one half of a readout that resolved to a real number, as a
 * `name → number` map.
 *
 * Everything else is dropped rather than represented: a refusal, an as-written
 * value, and a resolution that is a string or a matrix are all "no number to
 * show" to a caller that wants to print one. A caller that needs to tell those
 * apart reads the readout itself.
 */
export function resolvedNumbers(entries) {
  const out = {};
  for (const [name, entry] of Object.entries(entries ?? {})) {
    const value = entry?.resolved;
    if (typeof value === "number" && Number.isFinite(value)) out[name] = value;
  }
  return out;
}
