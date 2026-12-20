/**
 * One editor per parameter type, shared by the Property Inspector and the
 * double-click parameter dialog.
 *
 * The dialog used to have its own single-line text box for every parameter,
 * whatever the catalogue declared, so a list parameter showed its default
 * instead of the sheet's names and saved what was typed as one string, and an
 * enum took free text (#486). Both views now ask this one function, so a
 * parameter type gets its editor in one place.
 */
import { isVsCodeHost, requestFilePick } from "../ipc/vscode-host";
import type { BlockMetadata, ParamValue } from "../model/types";
import { useGraphStore } from "../store";
import { BranchPicker } from "./BranchPicker";
import { ParamExpressionInput } from "./ParamExpressionInput";
import { Dropdown } from "./editors/Dropdown";
import { ListInput } from "./editors/ListInput";
import { MatrixInput } from "./editors/MatrixInput";
import { PathInput } from "./editors/PathInput";
import { StringInput } from "./editors/StringInput";
import { VectorInput } from "./editors/VectorInput";

export function commitParam(blockIds: string[], key: string, value: ParamValue) {
  const graph = useGraphStore.getState();
  graph.transact(`set ${key}`, () => {
    for (const blockId of blockIds) {
      graph.setParam(blockId, key, value);
    }
  });
}

export function renderParamEditor(
  blockIds: string[],
  metadata: BlockMetadata,
  name: string,
  value: ParamValue | undefined,
  resolvedParams: Record<string, number>,
) {
  const param = metadata.params.find((entry) => entry.name === name);
  if (!param) {
    return null;
  }

  /**
   * Keyed by the selected block, not only by the parameter name.
   *
   * Without the block in the key, React reuses one editor instance as the
   * selection moves from block to block — same component type, same position
   * in the tree — so its draft state straddles two different blocks. Select
   * A, edit, select B, and B's field opens holding A's text; whatever is
   * committed next writes that text to B.
   *
   * This is not hypothetical. Four identical `den = 1, 0` writes across four
   * transfer functions left one of them at the default `1/(s+1)`, which is a
   * low-pass rather than an integrator — the loop silently stops being the
   * system that was drawn. Remounting per block gives each one a draft that
   * starts from its own value.
   */
  const key = `${blockIds.join(",")}:${param.name}`;

  // A current is read through `branch`, which holds a netlist element name: offered as the
  // sheet's parts by drawn name rather than typed (#497).
  if (metadata.name === "converter.phys2sig" && param.name === "branch") {
    return (
      <div key={key} data-param-name={param.name}>
        <BranchPicker
          label={param.label}
          value={typeof value === "string" ? value : undefined}
          onCommit={(next) => commitParam(blockIds, param.name, next)}
        />
      </div>
    );
  }

  switch (param.type) {
    case "number":
    case "integer": {
      const exprValue =
        typeof value === "number" || typeof value === "string"
          ? (value as string | number)
          : undefined;
      return (
        <div key={key} className="inspector-field" data-param-name={param.name}>
          <span>{param.label}</span>
          <ParamExpressionInput
            value={exprValue}
            params={resolvedParams}
            // What the block gets when it sets nothing (#291). For a composite's promoted
            // parameter this is the inner device's own value, which `promotedParams` already
            // put in `default` — and which was invisible until now, so a user had to open the
            // composite to read it.
            {...(exprValue === undefined &&
            (typeof param.default === "number" || typeof param.default === "string")
              ? { inherited: param.default }
              : {})}
            onChange={(next) => {
              const committed: ParamValue =
                typeof next === "number" && param.type === "integer" ? Math.round(next) : next;
              commitParam(blockIds, param.name, committed);
            }}
          />
        </div>
      );
    }
    case "list":
      return (
        <div key={key} data-param-name={param.name}>
          <ListInput
            label={param.label}
            value={
              Array.isArray(value)
                ? (value as string[])
                : typeof value === "string"
                  ? value
                      .split(",")
                      .map((part) => part.trim())
                      .filter(Boolean)
                  : undefined
            }
            onCommit={(next) => commitParam(blockIds, param.name, next)}
          />
        </div>
      );
    case "matrix":
      return (
        <div key={key} data-param-name={param.name}>
          <MatrixInput
            label={param.label}
            value={Array.isArray(value) ? (value as number[][]) : undefined}
            onCommit={(next) => commitParam(blockIds, param.name, next)}
          />
        </div>
      );
    case "vector":
      return (
        <div key={key} data-param-name={param.name}>
          <VectorInput
            label={param.label}
            value={Array.isArray(value) ? (value as number[]) : undefined}
            onCommit={(next) => commitParam(blockIds, param.name, next)}
          />
        </div>
      );
    // A file, so it can be chosen rather than spelled out (#107). The text box
    // is still the editor -- `PathInput` says why -- and the button appears only
    // where a host can open a dialog, which is why `browse` is a prop and not a
    // thing the editor reaches for itself.
    case "path":
      return (
        <div key={key} data-param-name={param.name}>
          <PathInput
            label={param.label}
            value={typeof value === "string" ? value : undefined}
            browse={isVsCodeHost() ? () => requestFilePick(param.label) : null}
            onCommit={(next) => commitParam(blockIds, param.name, next)}
          />
        </div>
      );
    case "enum":
      return (
        <div key={key} data-param-name={param.name}>
          <Dropdown
            label={param.label}
            value={typeof value === "string" ? value : undefined}
            choices={param.choices ?? []}
            onCommit={(next) => commitParam(blockIds, param.name, next)}
          />
        </div>
      );
    case "bool":
      return (
        <div key={key} data-param-name={param.name}>
          <Dropdown
            label={param.label}
            value={typeof value === "boolean" ? String(value) : undefined}
            choices={["true", "false"]}
            onCommit={(next) => commitParam(blockIds, param.name, next === "true")}
          />
        </div>
      );
    default:
      return (
        <div key={key} data-param-name={param.name}>
          <StringInput
            label={param.label}
            value={typeof value === "string" ? value : undefined}
            onCommit={(next) => commitParam(blockIds, param.name, next)}
          />
        </div>
      );
  }
}
