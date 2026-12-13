import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

/**
 * One entry of the block menu: a label and what choosing it does (#496). An entry with
 * `children` opens them as a submenu instead (#503's Measure). A `disabled` entry is shown, with
 * its `title` saying why, rather than left out, so the menu explains what it cannot do.
 */
export interface ContextMenuItem {
  label: string;
  onSelect?: () => void;
  children?: ContextMenuItem[];
  disabled?: boolean;
  title?: string;
}

export interface ContextMenuProps {
  open: boolean;
  /**
   * The entries above "Change fidelity". Before #496 the menu held only that submenu, so a
   * block with one fidelity tier had no menu at all and a code block's parameters, source and
   * build step were reachable only through F8, Ctrl+B or the command palette.
   */
  items?: ContextMenuItem[];
  x: number;
  y: number;
  tiers: string[];
  currentTier: string;
  onSelectTier: (tier: string) => void;
  onClose: () => void;
}

export function ContextMenu({
  open,
  items = [],
  x,
  y,
  tiers,
  currentTier,
  onSelectTier,
  onClose,
}: ContextMenuProps) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [submenuOpen, setSubmenuOpen] = useState(false);
  const [openChild, setOpenChild] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      return;
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };

    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (target && ref.current && ref.current.contains(target)) {
        return;
      }
      onClose();
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("mousedown", onPointerDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("mousedown", onPointerDown);
    };
  }, [open, onClose]);

  const fidelity = useMemo(() => tiers.length >= 2, [tiers.length]);
  if (!open || (!fidelity && items.length === 0)) {
    return null;
  }

  // #503: in the page's own coordinates, kept inside the window. Drawn inside the canvas, a
  // transformed ancestor made `fixed` relative to it, and the menu opened tens of pixels away
  // from the click; near the right edge it was cut off.
  const viewportWidth = globalThis.innerWidth || 1200;
  const viewportHeight = globalThis.innerHeight || 800;
  const left = Math.max(4, Math.min(x, viewportWidth - MENU_WIDTH - 8));
  const top = Math.max(4, Math.min(y, viewportHeight - 40 * (items.length + 1) - 8));
  // A submenu opens to the left when there is no room for it on the right.
  const sideways = left + MENU_WIDTH + SUBMENU_WIDTH + 12 > viewportWidth ? "left" : "right";

  return createPortal(
    <div
      ref={ref}
      style={{
        position: "fixed",
        left,
        top,
        zIndex: 1000,
        background: "var(--panel-bg, #1e1e1e)",
        border: "1px solid rgba(255,255,255,0.1)",
        borderRadius: 6,
        padding: 6,
        minWidth: MENU_WIDTH,
        color: "var(--text, #fff)",
      }}
      role="menu"
      aria-label="Context menu"
      onMouseLeave={() => {
        setSubmenuOpen(false);
        setOpenChild(null);
      }}
    >
      {items.map((item) =>
        item.children ? (
          <div key={item.label} style={{ position: "relative" }}>
            <button
              type="button"
              role="menuitem"
              aria-haspopup="menu"
              aria-expanded={openChild === item.label}
              disabled={item.disabled}
              title={item.title}
              style={{ ...SUBMENU_STYLE, opacity: item.disabled ? 0.55 : 1 }}
              onMouseEnter={() => {
                setSubmenuOpen(false);
                setOpenChild(item.label);
              }}
              onClick={() => setOpenChild((open) => (open === item.label ? null : item.label))}
            >
              <span>{item.label}</span>
              <span aria-hidden>{"▶"}</span>
            </button>
            {openChild === item.label ? (
              <div
                style={{
                  ...PANEL_STYLE,
                  top: -6,
                  ...(sideways === "left"
                    ? { right: "100%", marginRight: 6 }
                    : { left: "100%", marginLeft: 6 }),
                }}
                role="menu"
                aria-label={item.label}
              >
                {item.children.map((child) => (
                  <button
                    key={child.label}
                    type="button"
                    role="menuitem"
                    disabled={child.disabled}
                    title={child.title}
                    style={{
                      ...ITEM_STYLE,
                      opacity: child.disabled ? 0.65 : 1,
                      cursor: child.disabled ? "default" : "pointer",
                    }}
                    onClick={() => {
                      if (child.disabled) return;
                      onClose();
                      child.onSelect?.();
                    }}
                  >
                    {child.label}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        ) : (
          <button
            key={item.label}
            type="button"
            role="menuitem"
            disabled={item.disabled}
            title={item.title}
            style={{ ...ITEM_STYLE, opacity: item.disabled ? 0.55 : 1 }}
            onMouseEnter={() => {
              setSubmenuOpen(false);
              setOpenChild(null);
            }}
            onClick={() => {
              if (item.disabled) return;
              onClose();
              item.onSelect?.();
            }}
          >
            {item.label}
          </button>
        ),
      )}

      {fidelity ? (
        <button
          type="button"
          role="menuitem"
          aria-haspopup="menu"
          aria-expanded={submenuOpen}
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            padding: "6px 8px",
            cursor: "default",
            userSelect: "none",
            background: "transparent",
            color: "inherit",
            border: "none",
            width: "100%",
            textAlign: "left",
          }}
          onMouseEnter={() => {
            setSubmenuOpen(true);
            setOpenChild(null);
          }}
          onClick={() => {
            setSubmenuOpen((value) => !value);
          }}
        >
          <span>Change fidelity</span>
          <span aria-hidden>{"▶"}</span>
        </button>
      ) : null}

      {fidelity && submenuOpen ? (
        <div
          style={{
            position: "absolute",
            ...(sideways === "left"
              ? { right: "100%", marginRight: 6 }
              : { left: "100%", marginLeft: 6 }),
            top: 6,
            background: "var(--panel-bg, #1e1e1e)",
            border: "1px solid rgba(255,255,255,0.1)",
            borderRadius: 6,
            padding: 6,
            minWidth: 160,
          }}
          role="menu"
          aria-label="Change fidelity"
        >
          {tiers.map((tier) => (
            <button
              key={tier}
              type="button"
              role="menuitem"
              style={{
                display: "flex",
                justifyContent: "space-between",
                gap: 12,
                padding: "6px 8px",
                cursor: "pointer",
                userSelect: "none",
                background: "transparent",
                color: "inherit",
                border: "none",
                width: "100%",
                textAlign: "left",
              }}
              onClick={() => {
                onSelectTier(tier);
                onClose();
              }}
            >
              <span>{tier}</span>
              <span aria-hidden>{tier === currentTier ? "✓" : ""}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>,
    document.body,
  );
}

const ITEM_STYLE = {
  display: "block",
  padding: "6px 8px",
  cursor: "pointer",
  userSelect: "none",
  background: "transparent",
  color: "inherit",
  border: "none",
  width: "100%",
  textAlign: "left",
} as const;

export default ContextMenu;

const SUBMENU_STYLE = {
  ...ITEM_STYLE,
  display: "flex",
  justifyContent: "space-between",
  alignItems: "center",
  gap: 12,
} as const;

const MENU_WIDTH = 180;
const SUBMENU_WIDTH = 160;

const PANEL_STYLE = {
  position: "absolute",
  background: "var(--panel-bg, #1e1e1e)",
  border: "1px solid rgba(255,255,255,0.1)",
  borderRadius: 6,
  padding: 6,
  minWidth: SUBMENU_WIDTH,
} as const;
