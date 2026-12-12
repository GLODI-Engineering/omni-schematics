/**
 * The build root the engine checks a sheet's build paths against (#516, gsim-core#256).
 *
 * With a root, a build plan may reach files elsewhere in the workspace folder (one shared library,
 * several experiment folders compiling against it: `-I../../lib/src ../../lib/src/law.c`), and is
 * still refused when a path leaves the folder. The root is the VS Code workspace folder that holds
 * the `.gsim_sch`, named as the user sees it in the Explorer. A sheet outside every workspace
 * folder gets no root, and the engine keeps its old rule: no `..` at all.
 */
import * as path from "node:path";

import type { BuildRoot } from "@gensim/webview-protocol";

export interface WorkspaceFolderLike {
  name: string;
  fsPath: string;
}

export function buildRootFor(
  documentFsPath: string,
  folder: WorkspaceFolderLike | undefined,
): BuildRoot | undefined {
  if (!folder) return undefined;
  const relative = path.relative(folder.fsPath, path.dirname(documentFsPath));
  // `getWorkspaceFolder` already says the sheet is inside; this guards a caller that passes
  // another folder.
  if (relative.startsWith("..") || path.isAbsolute(relative)) return undefined;
  return { root: folder.name, sheetDir: relative.split(path.sep).join("/") };
}
