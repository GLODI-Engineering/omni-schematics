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

export interface CompileResult {
  netlist: string;
  notes: string[];
  provenance: CompileProvenance | null;
  /** The sheet's build, or `null` when it carries no plan. */
  codeBuild: CodeBuild | null;
}

export declare function asDocumentText(input: string | object): string;

export declare function compileDocument(
  engine: Engine,
  input: string | object,
  target?: string,
): CompileResult;
