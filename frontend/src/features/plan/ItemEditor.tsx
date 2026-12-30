// One exercise or superset of the week, to change it (spec §7): a sheet on the phone (picture
// edit-exercise-phone), the right column on the desktop (week-desktop). Every change saves at once.
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { exerciseQuery } from "../../api/queries";
import { Photo } from "../../components/Photo";
import { photoSrc } from "../../components/photoCrops";
import { Sheet } from "../../components/Sheet";
import { SwapSheet } from "../workout/SwapSheet";
import { plateWords, substitutesOf } from "./figures";
import { rowName } from "./format";
import { ExerciseBody, SupersetBody } from "./ItemBody";
import type { ItemPlace } from "./ops";
import { usePlan } from "./planContext";
import { SheetNotes, usePlanNotes } from "./planNotes";
import type { ItemActions } from "./useItemActions";

/** The photo beside the name in the sheet, and above the figures in the column. */
const SHEET_PHOTO = 64;
const COLUMN_PHOTO = 107;

/** Leaves the field being typed in first, so that what was typed is saved. */
export function leaveField(): void {
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
}

function usePlateLine({ item }: ItemPlace): string | null {
  const { t, i18n } = useTranslation();
  const { figures, units } = usePlan();
  if (item.type !== "exercise") return null;
  return plateWords(t, figures.get(item.id), item.exercise, units, i18n.language);
}

/** The exercise's photo; a superset's exercises have theirs beside their names. */
function ItemPhoto({ item, size }: { item: ItemPlace["item"]; size: number }) {
  const { nameOf, exerciseOf } = usePlan();
  if (item.type !== "exercise") return null;
  return (
    <Photo
      slug={item.exercise}
      name={nameOf(item.exercise)}
      src={photoSrc(item.exercise, exerciseOf(item.exercise)?.images ?? [])}
      size={size}
    />
  );
}

/**
 * The exercise Swap is open for: an item's or a member's id. None once that exercise is gone, or
 * the next sheet opened would be Swap.
 */
function useSwapping(item: ItemPlace["item"]) {
  const [swapping, setSwapping] = useState<string | null>(null);
  const holders = item.type === "exercise" ? [item] : item.members;
  if (swapping && !holders.some((holder) => holder.id === swapping)) setSwapping(null);
  return [swapping, setSwapping] as const;
}

/** Choosing the substitute for an exercise item or a superset's member. */
function Swap({
  place,
  holderId,
  onSwap,
  onClose,
}: {
  place: ItemPlace;
  holderId: string;
  onSwap: ItemActions["swap"];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { figures, nameOf, exerciseOf } = usePlan();
  const { item } = place;
  const holder =
    item.type === "exercise" ? item : item.members.find((member) => member.id === holderId);
  // The library's substitutes, for as long as the next workout's are not known.
  const library = useQuery({
    ...exerciseQuery(holder?.exercise ?? ""),
    enabled: holder !== undefined && figures.get(holderId)?.exercise?.slug !== holder.exercise,
    retry: false,
  });
  if (!holder) return null;
  const substitutes = substitutesOf(
    figures.get(holderId),
    holder.exercise,
    library.data,
    exerciseOf,
  );
  return (
    <SwapSheet
      name={nameOf(holder.exercise)}
      note={t("plan.swap_note")}
      substitutes={substitutes}
      onCancel={onClose}
      onPick={(slug) => {
        onClose();
        const name = substitutes.find((substitute) => substitute.slug === slug)?.name ?? slug;
        onSwap(item.id, holderId, slug, name);
      }}
    />
  );
}

export function ItemSheet({
  place,
  actions,
  onClose,
}: {
  place: ItemPlace;
  actions: ItemActions;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { nameOf } = usePlan();
  const { dismissError } = usePlanNotes();
  const { item, workout } = place;
  const plate = usePlateLine(place);
  const [swapping, setSwapping] = useSwapping(item);
  const heading = useRef<HTMLHeadingElement>(null);

  // The sheet goes on with a superset just made, or comes back from Swap: the focus starts anew.
  const shown = useRef({ id: item.id, swapping });
  useEffect(() => {
    const before = shown.current;
    shown.current = { id: item.id, swapping };
    if (before.id !== item.id || (before.swapping && !swapping)) heading.current?.focus();
  }, [item.id, swapping]);

  if (swapping) {
    return (
      <Swap
        place={place}
        holderId={swapping}
        onSwap={actions.swap}
        onClose={() => setSwapping(null)}
      />
    );
  }
  const body = { workout, column: false, actions, onSwap: setSwapping };
  return (
    <Sheet
      title={workout.name}
      onClose={() => {
        dismissError(); // read here, it must not come again on the page
        leaveField();
        onClose();
      }}
    >
      <div className="item-head">
        <ItemPhoto item={item} size={SHEET_PHOTO} />
        <div className="item-head__text">
          <h3 ref={heading} tabIndex={-1} className="t-1">
            {rowName(t, item, nameOf)}
          </h3>
          {plate && <p className="item-head__plate">{plate}</p>}
        </div>
      </div>
      {item.type === "exercise" ? (
        <ExerciseBody key={item.id} item={item} plate={plate} {...body} />
      ) : (
        <SupersetBody
          key={item.id}
          item={item}
          onMemberRemoved={() => heading.current?.focus()}
          {...body}
        />
      )}
      {/* Where the sheet was scrolled to stays as it is: the row just changed is there. */}
      <SheetNotes keepRoom onUndone={() => heading.current?.focus({ preventScroll: true })} />
    </Sheet>
  );
}

export function ItemColumn({ place, actions }: { place: ItemPlace | null; actions: ItemActions }) {
  const { t } = useTranslation();
  return (
    <aside className="week-details" aria-label={t("plan.details")}>
      {place ? (
        <ItemDetailsColumn key={place.item.id} place={place} actions={actions} />
      ) : (
        <p className="mute">{t("plan.inspector_empty")}</p>
      )}
    </aside>
  );
}

function ItemDetailsColumn({ place, actions }: { place: ItemPlace; actions: ItemActions }) {
  const { t } = useTranslation();
  const { nameOf } = usePlan();
  const { item, workout } = place;
  const plate = usePlateLine(place);
  const [swapping, setSwapping] = useSwapping(item);
  const heading = useRef<HTMLHeadingElement>(null);
  const body = { workout, column: true, actions, onSwap: setSwapping };
  return (
    <>
      <h2 ref={heading} tabIndex={-1} className="week-column__title">
        {rowName(t, item, nameOf)}
      </h2>
      <p className="week-column__line">{workout.name}</p>
      {item.type === "exercise" ? (
        <>
          <div className="week-details__photo">
            <ItemPhoto item={item} size={COLUMN_PHOTO} />
          </div>
          <ExerciseBody item={item} plate={plate} {...body} />
        </>
      ) : (
        <SupersetBody item={item} onMemberRemoved={() => heading.current?.focus()} {...body} />
      )}
      {swapping && (
        <Swap
          place={place}
          holderId={swapping}
          onSwap={actions.swap}
          onClose={() => setSwapping(null)}
        />
      )}
    </>
  );
}
