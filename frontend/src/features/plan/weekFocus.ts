// Where the focus goes in the week when what had it is gone: a removed row, a closed sheet.
import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { rowName } from "./format";
import { findItem, itemsOf, moveItem, type PlanDocument, sectionsOf } from "./ops";
import { usePlan } from "./planContext";

type Root = RefObject<HTMLElement | null>;

/** A row of the week, by its item. */
export function rowOf(root: Root, itemId: string): HTMLElement | null {
  return root.current?.querySelector(`[data-item-id="${CSS.escape(itemId)}"]`) ?? null;
}

/** What opens a row: its first button. */
export function openerOf(root: Root, itemId: string): HTMLElement | null {
  return rowOf(root, itemId)?.querySelector<HTMLElement>("button") ?? null;
}

/**
 * Focus something once it is on the screen (a row still to come back, say). Given up when the user
 * has put the focus somewhere else meanwhile.
 */
export function useFocusSoon(): (find: () => HTMLElement | null) => void {
  const wanted = useRef<{ find: () => HTMLElement | null; from?: Element | null } | null>(null);
  const [, again] = useState(0);
  // After every render: the row may come with any of them.
  useEffect(() => {
    const now = wanted.current;
    if (!now) return;
    const at = document.activeElement;
    // Where a sheet that closed just now put it back.
    now.from ??= at;
    if (at !== now.from && at !== document.body) {
      wanted.current = null;
      return;
    }
    const target = now.find();
    if (!target) return;
    wanted.current = null;
    target.focus();
  });
  return useCallback((find) => {
    wanted.current = { find };
    again((n) => n + 1);
  }, []);
}

/** The row to go on to when `itemId` is removed: the next in its workout, else the one before. */
export function neighbourOf(doc: PlanDocument, itemId: string): string | null {
  const place = findItem(doc, itemId);
  if (!place) return null;
  const ids = sectionsOf(place.workout).flatMap((s) => itemsOf(s).map((item) => item.id));
  const at = ids.indexOf(itemId);
  return ids[at + 1] ?? ids[at - 1] ?? null;
}

const MARKED_MS = 1000;

/**
 * Moving a row with its arrows or the keyboard. The row is marked for a second, comes into view if
 * it left it, and keeps the focus wherever it lands, also when a retry moves it again. `said` is a
 * short line for screen readers.
 */
export function useMoves(root: Root) {
  const { t } = useTranslation();
  const { plan, change, nameOf } = usePlan();
  const [marked, setMarked] = useState<{ id: string } | null>(null);
  const [said, setSaid] = useState("");
  /** The row that keeps the focus: `on` is what has it, until the user takes it elsewhere. */
  const following = useRef<{
    id: string;
    focus: string;
    where: string;
    on: Element | null;
  } | null>(null);

  useEffect(() => {
    if (!marked) return;
    const timer = setTimeout(() => setMarked(null), MARKED_MS);
    return () => clearTimeout(timer);
  }, [marked]);

  // The user goes on to the other arrow: that one has it then. Anywhere else: nothing is followed.
  useEffect(() => {
    const onFocus = ({ target }: FocusEvent) => {
      const followed = following.current;
      if (!followed || target === followed.on) return;
      const row = rowOf(root, followed.id);
      const arrow = target instanceof HTMLElement && row?.contains(target) && target.dataset.move;
      if (arrow) Object.assign(followed, { focus: `[data-move="${arrow}"]`, on: target });
      else following.current = null;
    };
    document.addEventListener("focusin", onFocus);
    return () => document.removeEventListener("focusin", onFocus);
  }, [root]);

  const doc = plan.document;
  // Before the screen is painted, so the focus is never seen to leave the row.
  useLayoutEffect(() => {
    const followed = following.current;
    const place = followed && findItem(doc, followed.id);
    const row = followed && rowOf(root, followed.id);
    if (!followed || !place || !row) {
      following.current = null;
      return;
    }
    const at = document.activeElement;
    const target =
      row.querySelector<HTMLElement>(`${followed.focus}:not(:disabled)`) ??
      row.querySelector<HTMLElement>("[data-move]:not(:disabled)");
    followed.on = target;
    if (target !== at) target?.focus({ preventScroll: true });
    const where = `${place.section.id} ${place.index}`;
    if (where === followed.where) return;
    followed.where = where;
    row.scrollIntoView({
      block: "nearest",
      behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
    });
    setSaid(
      t("plan.moved", {
        name: rowName(t, place.item, nameOf),
        n: place.index + 1,
        count: itemsOf(place.section).length,
        place: place.section.name || place.workout.name,
      }),
    );
  }, [doc, root, t, nameOf]);

  /** `focus` picks what keeps it: an arrow (the default) or the row itself. */
  const moveBy = (id: string, direction: -1 | 1, focus = `[data-move="${direction}"]`) => {
    const place = findItem(doc, id);
    if (!place || moveItem(doc, id, direction).length === 0) return;
    const where = `${place.section.id} ${place.index}`;
    following.current = { id, focus, where, on: document.activeElement };
    setMarked({ id });
    void change((now) => moveItem(now, id, direction));
  };

  return { moveBy, markedId: marked?.id ?? null, said };
}
