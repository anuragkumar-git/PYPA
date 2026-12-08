import { useEffect, useRef, useState } from "react";
import { ChevronDown } from "./icons.js";

/**
 * Small action menu. items: [{ label, icon, onClick, tone, disabled, hidden }].
 * Closes on outside click, Escape and item activation; arrow keys move between items.
 */
export default function Menu({ label = "More", items, align = "end", className = "" }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef(null);
  const visible = items.filter((item) => !item.hidden);

  useEffect(() => {
    if (!open) return undefined;
    const onPointer = (event) => {
      if (!rootRef.current?.contains(event.target)) setOpen(false);
    };
    const onKey = (event) => {
      if (event.key === "Escape") {
        setOpen(false);
        rootRef.current?.querySelector("button")?.focus();
      }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        const buttons = Array.from(rootRef.current?.querySelectorAll('[role="menuitem"]:not(:disabled)') || []);
        if (!buttons.length) return;
        event.preventDefault();
        const at = buttons.indexOf(document.activeElement);
        const next = event.key === "ArrowDown" ? (at + 1) % buttons.length : (at - 1 + buttons.length) % buttons.length;
        buttons[next].focus();
      }
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (!visible.length) return null;
  return (
    <div className={`menu ${className}`} ref={rootRef}>
      <button
        type="button"
        className="btn btn-quiet"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {label} <ChevronDown size={14} />
      </button>
      {open && (
        <div className={`menu-list menu-${align}`} role="menu">
          {visible.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.label}
                type="button"
                role="menuitem"
                disabled={item.disabled}
                className={`menu-item ${item.tone === "danger" ? "is-danger" : ""}`}
                onClick={() => {
                  setOpen(false);
                  item.onClick?.();
                }}
              >
                {Icon && <Icon size={15} />}
                {item.label}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
