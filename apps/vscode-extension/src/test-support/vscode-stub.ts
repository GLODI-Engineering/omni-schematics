/**
 * The slice of the `vscode` module that `kernel.ts` touches, so it can be unit
 * tested at all.
 *
 * Why this exists: `kernel-core.ts` is the pure half, and it is well covered.
 * `kernel.ts` — the half that owns the child process and decides whether to
 * tell the webview anything — imports `vscode` and so had no unit test of any
 * kind. That is precisely where #130 lived: three `return null` paths that
 * never fired `onDidChange`, which no test could have caught because no test
 * could import the file.
 *
 * `vitest.config.ts` aliases `vscode` here. Only the members `kernel.ts`
 * actually uses are implemented; anything else is deliberately absent so a new
 * dependency on the real API fails loudly rather than silently doing nothing.
 */

export class Disposable {
  constructor(private readonly onDispose: () => void) {}
  dispose(): void {
    this.onDispose();
  }
}

/** Mirrors `vscode.EventEmitter`'s listener semantics closely enough to test with. */
export class EventEmitter<T> {
  private readonly listeners = new Set<(value: T) => void>();

  readonly event = (listener: (value: T) => void): Disposable => {
    this.listeners.add(listener);
    return new Disposable(() => this.listeners.delete(listener));
  };

  fire(value: T): void {
    for (const listener of [...this.listeners]) {
      listener(value);
    }
  }

  dispose(): void {
    this.listeners.clear();
  }
}

export interface OutputChannel {
  append(value: string): void;
  appendLine(value: string): void;
  show(preserveFocus?: boolean): void;
  dispose(): void;
}

/** Collects what was written, so a test can assert the reason was logged. */
export function createRecordingChannel(): OutputChannel & { readonly lines: string[] } {
  const lines: string[] = [];
  return {
    lines,
    append: (value: string) => lines.push(value),
    appendLine: (value: string) => lines.push(value),
    show: () => {},
    dispose: () => {},
  };
}

/**
 * A `LogOutputChannel` that records level and text.
 *
 * VS Code offers no way to read an output channel's contents, so the mapping
 * from a labelled line to a channel call can only be checked against a stand-in
 * (#139). Colour cannot be checked at all, from here or from the integration
 * suite -- it is a visual property of the level, and stays a visual check.
 */
export function createRecordingLogChannel(): {
  readonly entries: { level: "info" | "warn" | "error"; text: string }[];
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
} {
  const entries: { level: "info" | "warn" | "error"; text: string }[] = [];
  return {
    entries,
    info: (text: string) => entries.push({ level: "info", text }),
    warn: (text: string) => entries.push({ level: "warn", text }),
    error: (text: string) => entries.push({ level: "error", text }),
  };
}

// --- diagnostics ------------------------------------------------------------
//
// Added for #237. VS Code offers no way to read a `DiagnosticCollection` back, so the placement
// decision is asserted against `code-diagnostics.ts` directly; these exist only so
// `code-problems.ts` -- the half that imports `vscode` -- can be imported and constructed at
// all. Only the members it touches are here, so a new dependency on the real API fails loudly.

export class Position {
  constructor(
    readonly line: number,
    readonly character: number,
  ) {}
}

export class Range {
  constructor(
    readonly start: Position,
    readonly end: Position,
  ) {}
}

export const DiagnosticSeverity = { Error: 0, Warning: 1, Information: 2, Hint: 3 } as const;

export class Diagnostic {
  source?: string;
  /**
   * The L4 diagnostic code (#356), which the Problems panel renders beside the message and
   * filters on. The real API types it wider (`string | number | {value, target}`); this is the
   * half the extension sets.
   */
  code?: string | number;
  constructor(
    readonly range: Range,
    readonly message: string,
    readonly severity: number = DiagnosticSeverity.Error,
  ) {}
}

export const Uri = {
  file(fsPath: string) {
    return { fsPath, scheme: "file", toString: () => `file://${fsPath}` };
  },
};

/** A `DiagnosticCollection` whose contents a test can read, which the real one cannot. */
export function createRecordingDiagnosticCollection(name: string): {
  readonly name: string;
  readonly entries: Map<string, Diagnostic[]>;
  readonly calls: string[];
  set(uri: { toString(): string }, diagnostics: Diagnostic[]): void;
  delete(uri: { toString(): string }): void;
  clear(): void;
  dispose(): void;
} {
  const entries = new Map<string, Diagnostic[]>();
  const calls: string[] = [];
  return {
    name,
    entries,
    calls,
    set(uri, diagnostics) {
      calls.push(`set ${uri.toString()}`);
      entries.set(uri.toString(), diagnostics);
    },
    delete(uri) {
      calls.push(`delete ${uri.toString()}`);
      entries.delete(uri.toString());
    },
    clear() {
      calls.push("clear");
      entries.clear();
    },
    dispose() {
      calls.push("dispose");
    },
  };
}

// --- mutable test state -----------------------------------------------------

type ConfigValues = Record<string, unknown>;

const state: {
  config: ConfigValues;
  workspaceFolders: { uri: { fsPath: string } }[] | undefined;
  errorMessages: string[];
} = { config: {}, workspaceFolders: undefined, errorMessages: [] };

/** Reset between tests, and set the settings/folders a test wants. */
export function __setTestState(next: {
  config?: ConfigValues;
  workspaceFolders?: { uri: { fsPath: string } }[];
}): void {
  state.config = next.config ?? {};
  state.workspaceFolders = next.workspaceFolders;
  state.errorMessages = [];
}

/** Every `showErrorMessage` string shown since the last `__setTestState`. */
export function __shownErrors(): readonly string[] {
  return state.errorMessages;
}

export const workspace = {
  getConfiguration(_section: string) {
    return {
      get<T>(key: string): T | undefined {
        return state.config[key] as T | undefined;
      },
    };
  },
  get workspaceFolders() {
    return state.workspaceFolders;
  },
};

export const window = {
  showErrorMessage(message: string, ..._items: string[]): Promise<string | undefined> {
    state.errorMessages.push(message);
    return Promise.resolve(undefined);
  },
  createOutputChannel(_name: string): OutputChannel {
    return createRecordingChannel();
  },
};
