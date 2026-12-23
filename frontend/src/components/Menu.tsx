// A small menu under a button (spec §2.4): raised, rows of 44. Enter, Space or ArrowDown on the
// button opens it with the focus on the chosen item (or the first); the arrows, Home and End move;
// Escape closes it and the focus goes back to the button. Choosing an item, Tab or a click
// elsewhere closes it too. Items with `checked` are a choice of one, ticked. `above` opens it
// upwards, for a menu at the bottom of a panel.
import { type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";

import { Icon } from "./Icon";

export interface MenuItem {
  label: string;
  onSelect: () => void;
  checked?: boolean;
  /** Shown and reachable, but choosing it does nothing. */
  disabled?: boolean;
}

interface MenuProps {
  /** Names the menu; also names the button when the trigger is not text. */
  label: string;
  items: MenuItem[];
  /** What the button shows: text, or an icon. */
  trigger: ReactNode;
  /** Open above the button (a menu at the bottom of a panel); below by default. */
  above?: boolean;
}

export function Menu({ label, items, trigger, above = false }: MenuProps) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);

  const entries = () => [...(list.current?.querySelectorAll<HTMLElement>("[data-item]") ?? [])];

  // On opening, the focus goes to the chosen item, or the first.
  useEffect(() => {
    if (!open) return;
    const all = entries();
    (all.find((entry) => entry.getAttribute("aria-checked") === "true") ?? all[0])?.focus();
  }, [open]);

  // A press outside closes the menu without moving the focus back.
  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  const close = () => {
    setOpen(false);
    button.current?.focus();
  };

  const onListKey = (event: KeyboardEvent) => {
    const all = entries();
    const at = all.indexOf(document.activeElement as HTMLElement);
    const to = (index: number) => all[(index + all.length) % all.length]?.focus();
    if (event.key === "ArrowDown") to(at + 1);
    else if (event.key === "ArrowUp") to(at - 1);
    else if (event.key === "Home") to(0);
    else if (event.key === "End") to(all.length - 1);
    else if (event.key === "Escape") {
      // Only the menu closes, not a sheet it sits in.
      event.stopPropagation();
      close();
    }
    else if (event.key === "Tab") setOpen(false);
    else return;
    if (event.key !== "Tab") event.preventDefault();
  };

  return (
    <div ref={root} className="menu">
      <button
        ref={button}
        type="button"
        className="menu__button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? `${id}-menu` : undefined}
        aria-label={typeof trigger === "string" ? undefined : label}
        onClick={() => setOpen(!open)}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown") return;
          event.preventDefault();
          setOpen(true);
        }}
      >
        {trigger}
      </button>
      {open && (
        <div
          ref={list}
          id={`${id}-menu`}
          role="menu"
          aria-label={label}
          className={above ? "menu__list menu__list--above" : "menu__list"}
        >
          {items.map((item, index) => (
            <button
              key={index} // two may read the same
              type="button"
              data-item
              tabIndex={-1}
              role={item.checked === undefined ? "menuitem" : "menuitemradio"}
              aria-checked={item.checked}
              className="menu__item"
              aria-disabled={item.disabled || undefined}
              onKeyDown={onListKey}
              onClick={() => {
                if (item.disabled) return;
                item.onSelect();
                close();
              }}
            >
              <span>{item.label}</span>
              {item.checked && <Icon name="tick" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
