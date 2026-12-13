/**
 * The object `activate()` returns, reachable from an integration test as
 * `vscode.extensions.getExtension(EXTENSION_ID).exports`.
 *
 * It is a thin, read-mostly façade over the *live* `GsimHost` — it does not
 * fake or shortcut anything. `probe()` in particular routes through the real
 * `Webview.postMessage` channel and waits for the real `gsim/test/report`
 * reply to come back through `GsimHost.handleCommonMessage`, so a passing
 * assertion proves the whole chain works end to end.
 */
import * as vscode from "vscode";

import type { GsimHost } from "./host";
import type { WebviewRole } from "./protocol";
import { type SchematicEditorProvider, followRevealLink } from "./schematicEditor";

/**
 * `publisher.name` from package.json. Kept in one place: when the manifest
 * was renamed, three separate copies of this literal silently stopped
 * matching and the whole integration suite failed in its `before all` hook.
 *
 * One place is not the same as one source. This is still a hand-written
 * literal, and for months it read `gensim.omni-schematics` — agreeing with a
 * manifest that named a publisher the Marketplace had never heard of. The
 * manifest is the source now, and `extension-identity.test.ts` fails if this
 * line stops composing from it.
 */
export const EXTENSION_ID = "GLODI-Engineering.omni-schematics";

export interface GsimTestApi {
  /** Roles whose React app has reported `gsim/ready`. */
  readonly readyRoles: () => WebviewRole[];
  /** Resolve once the given role's webview has mounted. */
  waitForWebview(role: WebviewRole, timeoutMs?: number): Promise<void>;
  /** Run a probe inside a live webview and return its result. */
  probe<T = unknown>(
    role: WebviewRole,
    op: string,
    args?: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<T>;
  /** Await the next message of `type` arriving from `role`. */
  nextMessage<T = unknown>(role: WebviewRole, type: string, timeoutMs?: number): Promise<T>;
  /**
   * What the run-output channel has been given (#139).
   *
   * VS Code exposes no way to read an output channel, so in integration mode
   * the host is handed a recording stand-in and this returns its entries. The
   * real channel's *colour* is not observable from here or anywhere else; that
   * remains a visual check.
   */
  runOutput(): { level: string; text: string }[];

  /** Each reveal of the run channel, as its `preserveFocus` (#525). */
  runOutputReveals(): (boolean | undefined)[];

  /** Every figure or table the viewer exported, as the paths written (#535). */
  savedExports(): string[];

  /** Every signal the viewer asked to show on a sheet, as forwarded (#531). */
  locatedSignals(): string[];
  /** #503: the viewer's Measure requests the host forwarded. */
  measureRequests(): { signalName: string; choice: string }[];

  /**
   * Follow a finding's link as the extension's `UriHandler` does when VS Code opens it (#555).
   * The handler itself, called with the link: VS Code's own routing to it is not under test.
   */
  followRevealLink(link: string): Promise<void>;

  /** Every block a followed link asked a sheet to select, in order (#555). */
  revealedBlocks(): string[];

  /** What the status bar's running item says now, or undefined before the first run (#525). */
  runStatusText(): string | undefined;

  /** The last refused run's notification: its text and buttons (#539). */
  refusalNotice(): { text: string; buttons: string[] } | undefined;

  /** Press one of that notification's buttons, as a person would (#539). */
  pressRefusalButton(label: string): Promise<void>;

  /** The local error log's path (#539). */
  errorLogPath(): string | undefined;
}

const DEFAULT_TIMEOUT_MS = 20_000;

function timeout(ms: number, what: string): Promise<never> {
  return new Promise((_resolve, reject) =>
    setTimeout(() => reject(new Error(`timed out after ${ms}ms waiting for ${what}`)), ms),
  );
}

export function createTestApi(host: GsimHost, schematics: SchematicEditorProvider): GsimTestApi {
  let sequence = 0;

  return {
    readyRoles: () => [...host.readyRoles],

    async waitForWebview(role, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<void> {
      if (host.readyRoles.has(role)) {
        return;
      }
      await Promise.race([
        new Promise<void>((resolve) => {
          const subscription = host.onDidWebviewReady((readyRole) => {
            if (readyRole === role) {
              subscription.dispose();
              resolve();
            }
          });
        }),
        timeout(timeoutMs, `${role} webview to report gsim/ready`),
      ]);
    },

    async probe<T>(
      role: WebviewRole,
      op: string,
      args: Record<string, unknown> = {},
      timeoutMs = DEFAULT_TIMEOUT_MS,
    ): Promise<T> {
      const webview = host.webviewFor(role);
      if (!webview) {
        throw new Error(`no live ${role} webview registered`);
      }
      sequence += 1;
      const requestId = `probe-${sequence}`;

      const reply = Promise.race([
        new Promise<T>((resolve, reject) => {
          const subscription = host.onDidReceive(({ role: from, message }) => {
            if (
              from === role &&
              message.type === "gsim/test/report" &&
              message.requestId === requestId
            ) {
              subscription.dispose();
              if (message.ok) {
                resolve(message.result as T);
              } else {
                reject(new Error(`probe "${op}" failed in ${role}: ${String(message.result)}`));
              }
            }
          });
        }),
        timeout(timeoutMs, `probe "${op}" reply from ${role}`),
      ]);

      await webview.postMessage({ type: "gsim/test/exec", requestId, op, args });
      return reply;
    },

    async nextMessage<T>(
      role: WebviewRole,
      type: string,
      timeoutMs = DEFAULT_TIMEOUT_MS,
    ): Promise<T> {
      return Promise.race([
        new Promise<T>((resolve) => {
          const subscription = host.onDidReceive(({ role: from, message }) => {
            if (from === role && message.type === type) {
              subscription.dispose();
              resolve(message as T);
            }
          });
        }),
        timeout(timeoutMs, `a "${type}" message from ${role}`),
      ]);
    },

    runOutput: () => {
      const channel = host.runOutput as { entries?: { level: string; text: string }[] };
      return [...(channel.entries ?? [])];
    },

    runOutputReveals: () => {
      const channel = host.runOutput as { reveals?: (boolean | undefined)[] };
      return [...(channel.reveals ?? [])];
    },

    savedExports: () => [...host.savedExports],

    locatedSignals: () => [...host.locatedSignals],
    measureRequests: () => [...host.measureRequests],

    followRevealLink: (link) => followRevealLink(schematics, vscode.Uri.parse(link, true)),

    revealedBlocks: () => [...schematics.revealedBlocks],

    runStatusText: () => host.runStatusText(),
    refusalNotice: () => host.refusalNotice(),
    pressRefusalButton: (label) => host.pressRefusalButton(label),
    errorLogPath: () => host.errorLog?.fsPath,
  };
}

/** Convenience for tests: fetch the API the extension exported. */
export async function getTestApi(): Promise<GsimTestApi> {
  const extension = vscode.extensions.getExtension(EXTENSION_ID);
  if (!extension) {
    throw new Error(`${EXTENSION_ID} is not installed in this VS Code instance`);
  }
  // Not named `exports`: this file compiles to CommonJS, where a module-level
  // `export const` is emitted as `exports.NAME`. A local binding called
  // `exports` shadows that, and every reference to EXTENSION_ID above then
  // hits the temporal dead zone of this very declaration —
  // "Cannot access 'exports' before initialization", thrown from a line that
  // mentions neither.
  const api = (await extension.activate()) as GsimTestApi | undefined;
  if (!api?.waitForWebview) {
    throw new Error("extension did not export its test API (is GSIM_INTEGRATION_TEST set?)");
  }
  return api;
}
