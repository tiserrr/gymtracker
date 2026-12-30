// Adjust today (pictures adjust-today-phone, adjust-today-desktop, adjust-during-phone): leave out
// a body part or single exercises, swap one, add one, before Start or during the workout. The
// changes are held here until Start or Done; Cancel drops them. A 480 px dialog on the desktop.
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "../../components/Button";
import { Icon } from "../../components/Icon";
import { Photo } from "../../components/Photo";
import { photoSrc } from "../../components/photoCrops";
import { Sheet } from "../../components/Sheet";
import { Switch } from "../../components/Switch";
import { roundedMinutes } from "../../lib/time";
import type { Units } from "../../lib/units";
import { newId } from "../plan/ops";
import { StartFailed } from "../today/startWorkout";
import { type AdjustRow, adjustRows, allOff, bodyParts, memberDone, togglePart } from "./adjustToday";
import type { SwapChoice } from "./exerciseSwap";
import { ExercisePicker } from "./ExercisePicker";
import { formatTarget } from "./format";
import {
  type Adjustments,
  factsOf,
  isWarmup,
  type Member,
  openSets,
  preparedItemOf,
  startSideOf,
  timeLeftS,
  withAdjustments,
  type WorkoutState,
} from "./workoutMachine";

const PHOTO = 44;

interface AdjustSheetProps {
  /** Before Start: the workout as it would start. During it: as it is now. */
  state: WorkoutState;
  units: Units;
  /** Before Start the button starts the workout; during it "Done" goes back to it. */
  during?: boolean;
  /** The start is on its way, or failed. */
  busy?: boolean;
  failed?: boolean;
  onDone: (adjustments: Adjustments) => void;
  onCancel: () => void;
}

export function AdjustSheet({
  state,
  units,
  during = false,
  busy = false,
  failed = false,
  onDone,
  onCancel,
}: AdjustSheetProps) {
  const { t } = useTranslation();
  const [adjustments, setAdjustments] = useState<Adjustments>(() => ({
    off: state.blocks.flatMap((b) => b.members.filter((m) => m.skipped).map((m) => m.itemId)),
    swaps: {},
    added: [],
  }));
  /** The exercise being swapped, or "add": the list of exercises shows instead of the sheet. */
  const [picking, setPicking] = useState<Member | "add" | null>(null);

  /** Where the list was opened from: the focus goes back there, and the sheet scrolls with it. */
  const opened = useRef<string | null>(null);
  const rows = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (picking) return;
    const from = [...(rows.current?.querySelectorAll<HTMLElement>("[data-opens]") ?? [])];
    from.find((control) => control.dataset.opens === opened.current)?.focus();
  }, [picking]);
  const pickFor = (what: Member | "add") => {
    opened.current = what === "add" ? what : what.itemId;
    setPicking(what);
  };

  const { off } = adjustments;
  // Every exercise, also those off: what is off is a matter of the switches here.
  const shown = useMemo(
    () => withAdjustments(state, { ...adjustments, off: [] }),
    [state, adjustments],
  );
  const left = useMemo(() => withAdjustments(state, adjustments), [state, adjustments]);
  const members = shown.blocks.flatMap((b) => b.members);
  const setOff = (next: string[]) => setAdjustments((now) => ({ ...now, off: next }));

  if (picking) {
    const adding = picking === "add";
    const swap = (now: Adjustments, itemId: string, choice: SwapChoice): Adjustments => {
      // One added here has nothing to be swapped back to: it is the new one from the start.
      if (now.added.some((a) => a.itemId === itemId)) {
        const added = now.added.map((a) => (a.itemId === itemId ? { ...a, choice } : a));
        return { ...now, added };
      }
      return { ...now, swaps: { ...now.swaps, [itemId]: choice } };
    };
    return (
      <ExercisePicker
        mode={
          adding
            ? { kind: "add" }
            : {
                kind: "swap",
                insteadOf: picking,
                setsWith: (choice) => {
                  const after = withAdjustments(state, {
                    ...swap(adjustments, picking.itemId, choice),
                    off: [],
                  });
                  const member = after.blocks
                    .flatMap((b) => b.members)
                    .find((m) => m.itemId === picking.itemId);
                  return member ? openSets(after, member) : [];
                },
                startSide: startSideOf(shown, picking.itemId),
              }
        }
        suggested={adding ? [] : (preparedItemOf(shown, picking)?.substitutes ?? [])}
        prepared={state.prepared}
        planId={state.planId}
        exclude={members.map((m) => m.slug)}
        units={units}
        onPick={(choice, sets) => {
          setAdjustments((now) =>
            adding
              ? { ...now, added: [...now.added, { itemId: newId(), choice, sets }] }
              : swap(now, picking.itemId, choice),
          );
          setPicking(null);
        }}
        onCancel={() => setPicking(null)}
      />
    );
  }

  const nothing = left.blocks.every((b) =>
    b.members.every((m) => m.skipped !== null || memberDone(left, m).over),
  );
  const was = roundedMinutes(timeLeftS(state));
  const now = roundedMinutes(timeLeftS(left));
  const about = t(during ? "adjust.time_left" : "adjust.time", { count: now });
  const changed = t(during ? "adjust.time_left_was" : "adjust.time_was", { count: now, was });
  const stays = t(during ? "adjust.logged_stay" : "adjust.plan_stays");

  return (
    <Sheet title={t("adjust.title")} cancel full onClose={onCancel}>
      <div className="adjust">
        <Parts parts={bodyParts(shown)} off={off} onOff={setOff} />
        <ul ref={rows} className="adjust__list">
          {adjustRows(shown).map((row) => (
            <li key={row.key}>
              <ExerciseRow state={shown} row={row} off={off} onOff={setOff} onSwap={pickFor} />
            </li>
          ))}
          <li>
            <button
              type="button"
              className="adjust__row adjust__add"
              data-opens="add"
              onClick={() => pickFor("add")}
            >
              <span className="adjust__plus">
                <Icon name="plus" />
              </span>
              {t("adjust.add")}
            </button>
          </li>
        </ul>
        <div className="adjust__foot">
          {failed && <StartFailed />}
          <p className="adjust__time" role="status">
            {/* Never "0 min" (spec §1): with nothing left to do no time is said. */}
            {now > 0 && `${now === was ? about : changed} `}
            {stays}
          </p>
          <Button
            variant="primary"
            block
            busy={busy}
            disabled={!during && nothing}
            onClick={() => onDone(adjustments)}
          >
            {t(during ? "adjust.done" : "today.start")}
          </Button>
        </div>
      </div>
    </Sheet>
  );
}

/** "Leave out": a button per body part, on when all its exercises are off. */
function Parts({
  parts,
  off,
  onOff,
}: {
  parts: ReturnType<typeof bodyParts>;
  off: string[];
  onOff: (off: string[]) => void;
}) {
  const { t } = useTranslation();
  if (parts.length === 0) return null;
  return (
    <div role="group" aria-labelledby="adjust-parts">
      <h3 id="adjust-parts" className="adjust__heading">
        {t("adjust.leave_out")}
      </h3>
      <div className="adjust__parts">
        {parts.map(({ part, itemIds }) => {
          const on = allOff(off, itemIds);
          return (
            <button
              key={part}
              type="button"
              className="adjust__part"
              aria-pressed={on}
              onClick={() => onOff(togglePart(off, itemIds))}
            >
              {on && <Icon name="tick" />}
              {t(`adjust.parts.${part}`)}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function ExerciseRow({
  state,
  row,
  off,
  onOff,
  onSwap,
}: {
  state: WorkoutState;
  row: AdjustRow;
  off: string[];
  onOff: (off: string[]) => void;
  onSwap: (member: Member) => void;
}) {
  const { t } = useTranslation();
  const members = row.kind === "warmup" ? row.members : [row.member];
  const [first] = members;
  const ids = members.map((m) => m.itemId);
  const over = row.kind === "warmup" ? row.over : memberDone(state, row.member).over;
  const out = !over && allOff(off, ids);
  const name = row.kind === "warmup" ? row.name : row.member.name;
  // Not when only the other side of the last set is left: there is no set to take.
  const swappable =
    row.kind === "exercise" && !over && !out && openSets(state, row.member).length > 0;
  return (
    <div className={out ? "adjust__row adjust__row--out" : "adjust__row"}>
      <Photo
        slug={first!.slug}
        name={name}
        src={photoSrc(first!.slug, factsOf(state, first!.slug).images)}
        size={PHOTO}
      />
      <span className="adjust__text">
        <span className="adjust__name">{name}</span>
        <span className="adjust__detail">
          <Detail state={state} row={row} out={out} />
        </span>
      </span>
      {swappable && (
        <button
          type="button"
          className="adjust__swap"
          data-opens={row.member.itemId}
          aria-label={t("plan.swap_named", { name })}
          onClick={() => onSwap(row.member)}
        >
          {t("workout.swap_title")}
        </button>
      )}
      {!over && (
        <Switch bare label={name} checked={!out} onChange={() => onOff(togglePart(off, ids))} />
      )}
    </div>
  );
}

function Detail({ state, row, out }: { state: WorkoutState; row: AdjustRow; out: boolean }) {
  const { t } = useTranslation();
  if (row.kind === "warmup") {
    return out ? t("adjust.left_out") : t("today.moves", { count: row.members.length });
  }
  const { member, group } = row;
  const { done, all } = memberDone(state, member);
  if (done > 0) return t(out ? "adjust.sets_done_out" : "adjust.sets_done", { done, count: all });
  if (out) return t("adjust.left_out");
  const sets = member.sets.filter((set) => !isWarmup(set));
  const target = sets[0]?.target;
  if (target?.kind === "distance" && !group) {
    return t("adjust.sets_by", { count: all, target: formatTarget(t, target) });
  }
  const each = sets.length > 0 && sets.every((set) => set.planSide === "each");
  const text = t(each ? "adjust.sets_each_side" : "adjust.sets", { count: all });
  if (!group) return text;
  return t(group.kind === "circuit" ? "adjust.in_circuit" : "adjust.in_superset", { sets: text });
}
