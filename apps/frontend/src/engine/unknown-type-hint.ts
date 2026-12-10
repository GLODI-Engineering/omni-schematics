/**
 * What the engine suggests for a block type it does not know (#126).
 *
 * A saved sheet can name a type the library no longer has. The owner's
 * decision is that such a block stays unsupported -- no alias carries an old
 * spelling forward -- and is drawn as a placeholder. Where the engine can name
 * a close compilable type, the placeholder says so.
 *
 * The suggestion is the engine's own `unknown-type` hint (gsim-core#221), read
 * by compiling a one-block document holding just that type. The editor keeps
 * no table of its own: a second list of "what this used to be called" is the
 * kind of copy that drifts from the library it describes.
 */
import { readDiagnostic } from "@gensim/webview-protocol";

import { compileSchematic, engineIfLoaded } from "./engine";

const cache = new Map<string, string | null>();

/** A document whose only problem can be its one block's type. */
function probeDocument(type: string): object {
  return {
    schema_version: 2,
    model: {
      id: "unknown-type-probe",
      name: "unknown-type-probe",
      grid: 10,
      params: [],
      // Every field the document format requires, with neutral values: the
      // compile reads the type before it reads any of them.
      blocks: [
        {
          id: "probe",
          type,
          paradigm: "physical-network",
          domain: "physical-electrical",
          fidelity: "ideal",
          position: [0, 0],
          rotation: 0,
          mirror: "none",
          params: {},
          ic: {},
        },
      ],
      wires: [],
    },
  };
}

/**
 * The engine's hint for `type`, or `null` when the engine is not loaded yet,
 * knows the type after all, or refuses it for another reason.
 */
export function unknownTypeHint(type: string): string | null {
  const known = cache.get(type);
  if (known !== undefined) return known;
  const engine = engineIfLoaded();
  if (!engine) return null; // not cached: ask again once the engine is up
  let hint: string | null = null;
  try {
    compileSchematic(engine, probeDocument(type));
  } catch (thrown) {
    const record = readDiagnostic(thrown);
    if (record?.code === "unknown-type" && typeof record.hint === "string") {
      hint = record.hint;
    }
  }
  cache.set(type, hint);
  return hint;
}

/** For tests. */
export function clearUnknownTypeHints(): void {
  cache.clear();
}
