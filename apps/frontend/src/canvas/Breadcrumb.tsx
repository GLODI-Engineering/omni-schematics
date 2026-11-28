/**
 * FE-58: Breadcrumb.tsx
 *
 * Breadcrumb navigation bar shown at the top of the canvas when the user
 * has navigated into a subsystem hierarchy.
 *
 * Example render: Root / Controller / PID Inner
 *
 * Clicking any crumb pops the path stack to that level:
 * - Clicking "Root" (index 0) → popTo(0) → empty stack (back at root)
 * - Clicking "Controller" (index 1) → popTo(1) → only "Controller" remains
 */

import type { Block, Model } from "../model/types";
import { defFor } from "../store/model";

export interface BreadcrumbProps {
  /**
   * Ordered stack of subsystem block ids, outermost first.
   * An empty array means we are at root.
   */
  path: string[];
  /** All blocks in the root model document, used to resolve labels. */
  blocks: Block[];
  /**
   * The whole root model, when one is available, so a crumb can say which **definition** a
   * composite step opened and how many instances share it.
   *
   * Optional because the two existing callers differ: the canvas has the model, and
   * `hierarchy-nav.test.ts` drives this component with a block list alone. Without it the
   * crumbs read exactly as they did before.
   */
  model?: Model;
  /** Root label shown as the first crumb. */
  rootLabel?: string;
  /** Called when the user clicks a crumb to navigate back. */
  onNavigate: (index: number) => void;
}

function labelForBlock(block: Block | undefined): string {
  if (!block) return "?";
  return block.label ?? block.id;
}

/**
 * What a crumb says, and what it warns about.
 *
 * Inside a **composite** the crumb names the definition as well as the instance, and when more
 * than one instance shares that definition it says so. That is not decoration: a composite's
 * *values* are per-instance (that is what promotion is for), but its **topology is shared** —
 * open `X1`, delete a resistor, and `X2` loses it too. A user who has just been told "you can
 * choose the value of any one of them independently" would reasonably expect the interior to be
 * private, and it is not. Saying so on the way in is cheaper than discovering it afterwards.
 */
function crumbFor(
  block: Block | undefined,
  model: Model | undefined,
): { label: string; title?: string } {
  const label = labelForBlock(block);
  if (!block || !model) return { label };
  const def = defFor(model, block);
  if (def === null) return { label };
  const instances = countInstances(model, def.id);
  const shared =
    instances > 1
      ? ` Its interior is shared by ${instances} instances: an edit in here changes all of them. Each instance's promoted values stay its own.`
      : "";
  return {
    label: `${label} · ${def.name}`,
    title: `Inside the definition ${def.name}.${shared}`,
  };
}

/** How many blocks anywhere in `model` instantiate `defId`. */
function countInstances(model: Model, defId: string): number {
  let count = 0;
  const walk = (blocks: Block[]) => {
    for (const block of blocks) {
      if (block.subckt_ref === defId) count += 1;
      if (block.subsystem) walk(block.subsystem.blocks);
    }
  };
  walk(model.blocks);
  for (const def of model.subckt_defs ?? []) walk(def.blocks ?? []);
  return count;
}

export function Breadcrumb({
  path,
  blocks,
  model,
  rootLabel = "Root",
  onNavigate,
}: BreadcrumbProps) {
  // If we are at root with no path, no breadcrumb is needed
  if (path.length === 0) {
    return null;
  }

  return (
    <nav className="breadcrumb-nav" aria-label="Subsystem hierarchy">
      {/* Root crumb — clicking returns to root */}
      <button
        type="button"
        className="breadcrumb-nav__crumb breadcrumb-nav__crumb--root"
        onClick={() => onNavigate(0)}
      >
        {rootLabel}
      </button>

      {path.map((blockId, index) => {
        const block = blocks.find((b) => b.id === blockId);
        const isLast = index === path.length - 1;
        const crumb = crumbFor(block, model);
        return (
          <span key={blockId} className="breadcrumb-nav__segment">
            <span className="breadcrumb-nav__separator" aria-hidden="true">
              {" / "}
            </span>
            {isLast ? (
              <span
                className="breadcrumb-nav__crumb breadcrumb-nav__crumb--current"
                aria-current="location"
                title={crumb.title}
              >
                {crumb.label}
              </span>
            ) : (
              <button
                type="button"
                className="breadcrumb-nav__crumb"
                onClick={() => onNavigate(index + 1)}
                title={crumb.title}
              >
                {crumb.label}
              </button>
            )}
          </span>
        );
      })}
    </nav>
  );
}

export default Breadcrumb;
