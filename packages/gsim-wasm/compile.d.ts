import type * as engine from "./pkg/gsim_wasm.js";

export declare const SCHEMA_VERSION: 2;
export declare const DEFAULT_TARGET: "general-simulator";

/** The initialised engine module namespace, as both loaders hand it back. */
export type Engine = typeof engine;

/** Which drawn block each netlist name came from — the engine's own shape. */
export interface CompileProvenance {
  elements?: unknown[];
  nets?: unknown[];
}

/**
 * One product of the sheet's build, as `gsim-core` resolved it — the engine's own shape, which
 * a consumer uses and does not re-derive (`compile::code_build::ResolvedStep`).
 *
 * Every path is relative to the schematic's own directory, as the document wrote it: the engine
 * does not know where a build will run. `defines` are flagless `NAME=VALUE` tokens in decision
 * 0009 §7's canonical order, and the builder prefixes its own compiler's define flag.
 */
export interface CodeBuildStep {
  id: string;
  kind: string;
  lang: string;
  sources: string[];
  includes: string[];
  defines: string[];
  /** `optional` defines whose parameter was absent — "left out on purpose", recorded as such. */
  omitted_defines: string[];
  flags: string[];
  libs: string[];
  needs: string[];
  /** Taken from the block's own `lib`: the one place a sheet names its artifact. */
  artifact: string;
  /** The drawn blocks this step builds for. More than one means they share a library. */
  blocks: string[];
  /** Present exactly when a bound define resolved to a structured value `-D` carries badly. */
  header?: { path: string; defines: string[] };
}

/** The sheet's build, in dependency order: a step appears after everything it `needs`. */
export interface CodeBuild {
  steps: CodeBuildStep[];
}

/**
 * One parameter, as `gsim-core` resolved it.
 *
 * A `number` is a resolution: the engine evaluated the §5.2 form the document carried --
 * `7` for `"{3 + 4}"`, `2000` for `"{Rload * 2}"`, `1000` for the bare identifier `"Rload"`.
 *
 * A `string` is **not** a resolution, and is two different things. It is the value itself when
 * the parameter is an enum (`sig2phys`'s `domain` is `"voltage"`). It is the text carried
 * through untouched when the engine did not recognise an expression at all: a half-typed
 * `"{3 +"` compiles and comes back verbatim rather than being refused, where `"{obj.attr}"`
 * is refused outright. So a caller that needs a number must test for one.
 */
export type ResolvedParamValue = number | string;

export interface CompileResult {
  netlist: string;
  notes: string[];
  provenance: CompileProvenance | null;
  /** The sheet's build, or `null` when it carries no plan. */
  codeBuild: CodeBuild | null;
  /** The sheet's resolved parameter table — `model.params`, each entry evaluated. */
  params: Record<string, ResolvedParamValue>;
  /**
   * What each drawn block's parameters resolved to, by block id then parameter name, with
   * defaults filled in — so a block that sets nothing still appears with the catalogue's
   * values. The engine's answer to "what did `rload.R` become", which no front end could read
   * before #309 (gsim-core#106).
   *
   * It answers for a document that **compiled**. It is therefore not a substitute for
   * resolving a value the user is still typing: one undrawn wire, or one bad parameter on
   * another block, and there is no reply at all.
   */
  blockParams: Record<string, Record<string, ResolvedParamValue>>;
}

export declare function asDocumentText(input: string | object): string;

export declare function compileDocument(
  engine: Engine,
  input: string | object,
  target?: string,
): CompileResult;

/**
 * What one declaration or written value resolved to — exactly one key is present.
 *
 * `resolved` is the value a netlist would carry: a number for `{3 + 4}`, a string for an enum,
 * an array for a structured constant. `asWritten` means §5.1 gives the text no meaning and the
 * deck carries it verbatim — `variable`, `./ctrl.so`, a half-typed `{3 +`. `refused` is the
 * message the compiler would refuse the same value with.
 */
export interface Resolution {
  resolved?: number | string | unknown[];
  asWritten?: true;
  refused?: string;
}

/** A reading of a draft: one entry per declaration, and one per written value handed in. */
export interface ParamReadout {
  params: Record<string, Resolution>;
  values: Record<string, Resolution>;
}

export declare function resolveParams(
  engine: Engine,
  declarations?: { name: string; value: unknown }[],
  values?: Record<string, unknown>,
): ParamReadout;

export declare function resolvedNumbers(
  entries: Record<string, Resolution>,
): Record<string, number>;
