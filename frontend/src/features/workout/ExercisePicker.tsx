// Another exercise for this workout (pictures swap-search-phone, swap-search-results-phone,
// swap-check-phone): first a list, the suggested ones and the plan's others before typing, any
// exercise after; then a check with how it is done and how heavy. Nothing changes before the check
// is confirmed. The same for adding one, which has its number of sets instead of a place to take.
// A 480 px dialog on the desktop.
import { useQuery } from "@tanstack/react-query";
import { useDeferredValue, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { exerciseListQuery } from "../../api/queries";
import { Button } from "../../components/Button";
import { Icon } from "../../components/Icon";
import { Menu } from "../../components/Menu";
import { Photo } from "../../components/Photo";
import { photoSrc } from "../../components/photoCrops";
import { Row } from "../../components/Row";
import { Sheet } from "../../components/Sheet";
import { Stepper } from "../../components/Stepper";
import { Switch } from "../../components/Switch";
import { fromDisplay, toDisplay, type Units } from "../../lib/units";
import { allPrepared } from "../../offline/db";
import { keptExerciseList } from "../../offline/exerciseList";
import { muscleName } from "../plan/format";
import { NEW_SETS, NEW_TARGET } from "../plan/ops";
import { fromPrepared, type ListedExercise, searchExercises } from "./exerciseList";
import { firstEachSide, firstValues, type SwapChoice, targetFor } from "./exerciseSwap";
import { formatTarget } from "./format";
import type { PlannedSet, PreparedItem, PreparedWorkout, Side } from "./workoutMachine";

const LIST_PHOTO = 44;
const CHECK_PHOTO = 56;
/** The most sets an added exercise starts with; more can be added in the workout. */
const MOST_SETS = 10;
/** Muscles worked with the arms: only of these "both arms together" says something. */
const WITH_ARMS = new Set([
  "biceps", "chest", "forearms", "lats", "middle back", "shoulders", "traps", "triceps",
]);

export type PickFor =
  | {
      kind: "swap";
      insteadOf: { slug: string; name: string; plannedSlug: string };
      /** The working sets the exercise chosen would have: those not started. */
      setsWith: (choice: SwapChoice) => PlannedSet[];
      /** The side a set on both sides starts with. */
      startSide: Side;
    }
  | { kind: "add" };

interface ExercisePickerProps {
  mode: PickFor;
  /** The substitutes with their reasons; empty for "add". */
  suggested: PreparedItem["substitutes"];
  /** The workout itself: what it knows of its exercises, for a phone without the list. */
  prepared: PreparedWorkout;
  planId: string | null;
  /** The exercises of today's workout: not listed under "In your plan". */
  exclude: string[];
  units: Units;
  /** `sets`: how many, for "add". */
  onPick: (choice: SwapChoice, sets: number) => void;
  onCancel: () => void;
}

/** What this phone has at hand: the list kept last, and the plan's prepared workouts. */
const useKept = (planId: string | null) =>
  useQuery({
    queryKey: ["picker", planId],
    queryFn: async () => {
      const [list, prepared] = await Promise.all([keptExerciseList(), allPrepared(planId)]);
      return { list, prepared };
    },
    staleTime: 0,
    gcTime: 0, // it may say what is held for pain: gone with the sheet
  });

export function ExercisePicker(props: ExercisePickerProps) {
  const { mode, prepared, planId, units, onPick, onCancel } = props;
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const [muscle, setMuscle] = useState<string | null>(null);
  const [picked, setPicked] = useState<ListedExercise | null>(null);
  const body = useRef<HTMLDivElement>(null);
  /** The row the check was opened from: Back returns there. */
  const row = useRef<{ list: string; slug: string } | null>(null);

  const kept = useKept(planId).data;
  const answer = useQuery(exerciseListQuery);
  // The kept list at once: with a weak signal the answer may take long, or not come.
  const all = answer.data ?? kept?.list ?? null;
  const here = fromPrepared([...(kept?.prepared ?? []), prepared]);
  const known = new Map([...here, ...(all ?? [])].map((e) => [e.slug, e]));

  useEffect(() => {
    if (picked) body.current?.querySelector<HTMLElement>(".pick__title")?.focus();
    else if (row.current) {
      const { list, slug } = row.current;
      const rows = [...(body.current?.querySelectorAll<HTMLElement>("[data-slug]") ?? [])];
      const from = rows.find((r) => r.dataset.slug === slug && r.dataset.list === list);
      from?.querySelector("button")?.focus();
    }
  }, [picked]);

  const title = t(mode.kind === "swap" ? "workout.swap_title" : "workout.add_title");
  // Not read from the focus: Safari gives a tapped button none.
  const pick = (exercise: ListedExercise, list: string) => {
    row.current = { list, slug: exercise.slug };
    setPicked(exercise);
  };

  return (
    <Sheet
      title={title}
      cancel={picked ? "back" : true}
      full={!picked} // as high whatever the search finds
      onClose={picked ? () => setPicked(null) : onCancel}
    >
      <div ref={body} className="pick">
        {picked ? (
          <Check key={picked.slug} exercise={picked} mode={mode} units={units} onPick={onPick} />
        ) : (
          <Choose
            {...props}
            known={known}
            all={all}
            without={!all && !answer.isFetching && kept !== undefined}
            plan={kept?.prepared ?? [prepared]}
            query={query}
            onQuery={setQuery}
            muscle={muscle}
            onMuscle={setMuscle}
            onChoose={pick}
          />
        )}
      </div>
    </Sheet>
  );
}

interface ChooseProps extends ExercisePickerProps {
  known: Map<string, ListedExercise>;
  all: ListedExercise[] | null;
  /** The phone has never had the list, and it cannot be had now. */
  without: boolean;
  plan: PreparedWorkout[];
  query: string;
  onQuery: (query: string) => void;
  muscle: string | null;
  onMuscle: (muscle: string | null) => void;
  onChoose: (exercise: ListedExercise, list: string) => void;
}

function Choose({
  mode,
  suggested,
  exclude,
  known,
  all,
  without,
  plan,
  query,
  onQuery,
  muscle,
  onMuscle,
  onChoose,
}: ChooseProps) {
  const { t } = useTranslation();
  const typed = useDeferredValue(query);
  const swapped = mode.kind === "swap" ? mode.insteadOf : null;
  const others = [...known.values()].filter((e) => e.slug !== swapped?.slug);
  const muscles = [
    ...new Set(others.flatMap((e) => [...e.primary_muscles, ...e.secondary_muscles])),
  ].sort((a, b) => a.localeCompare(b));
  const searching = typed.trim() !== "" || muscle !== null;

  const sides = (e: ListedExercise) => (e.is_unilateral ? t("workout.swap_one_side") : null);
  const muscleOf = (e: ListedExercise) => (e.primary_muscles[0] ? muscleName(e.primary_muscles[0]) : null);
  const list = (label: string, heading: boolean, found: { exercise: ListedExercise; detail: string | null }[]) =>
    found.length > 0 && (
      <section aria-label={label}>
        {heading && <h4 className="pick__heading">{label}</h4>}
        <div className="pick__list">
          {found.map(({ exercise, detail }) => (
            <div key={exercise.slug} className="pick__item" data-list={label} data-slug={exercise.slug}>
              <Row
                leading={
                  <Photo
                    slug={exercise.slug}
                    name={exercise.name}
                    src={photoSrc(exercise.slug, exercise.images)}
                    size={LIST_PHOTO}
                  />
                }
                title={exercise.name}
                detail={detail ?? undefined}
                onClick={() => onChoose(exercise, label)}
              />
            </div>
          ))}
        </div>
      </section>
    );

  const found = searching ? searchExercises(others, typed, muscle) : [];
  const inPlan = new Set(
    plan.flatMap(({ items }) => items.flatMap(({ exercise }) => (exercise ? [exercise.slug] : []))),
  );
  const away = new Set(exclude);
  return (
    <>
      {swapped && (
        <>
          <h3 className="swap__heading t-1">{t("workout.swap_instead", { name: swapped.name })}</h3>
          <p className="swap__note">{t("workout.swap_note")}</p>
        </>
      )}
      <div className="pick__find">
        <div className="library__search">
          <Icon name="search" />
          <input
            type="search"
            className="library__input"
            placeholder={t("workout.search_all")}
            aria-label={t("workout.search_all")}
            value={query}
            onChange={(event) => onQuery(event.target.value)}
          />
        </div>
        <Menu
          label={
            muscle === null
              ? t("plan.muscle_filter")
              : t("plan.muscle_filter_on", { muscle: muscleName(muscle) })
          }
          trigger={
            <>
              <span>{muscle === null ? t("workout.muscle") : muscleName(muscle)}</span>
              <Icon name="chevron-down" />
            </>
          }
          items={[null, ...muscles].map((m) => ({
            label: m === null ? t("plan.all_muscles") : muscleName(m),
            checked: m === muscle,
            onSelect: () => onMuscle(m),
          }))}
        />
      </div>
      {searching ? (
        <>
          {list(
            t("plan.results"),
            false,
            found.map((exercise) => ({
              exercise,
              detail:
                sides(exercise) ??
                (exercise.primary_muscles.some((m) => WITH_ARMS.has(m))
                  ? t("workout.both_arms")
                  : muscleOf(exercise)),
            })),
          )}
          {/* What was found is said, too: the list changes away from the field. */}
          <p className="pick__note" role="status">
            {without
              ? t("workout.search_needs_signal")
              : found.length === 0
                ? all && t("plan.no_match")
                : null}
          </p>
        </>
      ) : (
        <>
          {list(
            t("workout.suggested"),
            true,
            suggested.flatMap(({ slug, reason }) => {
              const exercise = known.get(slug);
              if (!exercise || slug === swapped?.slug) return [];
              return [{ exercise, detail: reason ?? sides(exercise) }];
            }),
          )}
          {list(
            t("workout.in_your_plan"),
            true,
            others
              .filter((e) => inPlan.has(e.slug) && !away.has(e.slug))
              .map((exercise) => {
                const detail = [muscleOf(exercise), sides(exercise)].filter((text) => text !== null);
                return { exercise, detail: detail.join(". ") || null };
              }),
          )}
        </>
      )}
    </>
  );
}

/** A weight as it may be typed: up to four digits, and three after a point or comma. */
const WEIGHT = /^\d{0,4}([.,]\d{0,3})?$/;

function Check({
  exercise,
  mode,
  units,
  onPick,
}: {
  exercise: ListedExercise;
  mode: PickFor;
  units: Units;
  onPick: (choice: SwapChoice, sets: number) => void;
}) {
  const { t } = useTranslation();
  const [eachSide, setEachSide] = useState(() => firstEachSide(exercise));
  const [sets, setSets] = useState(NEW_SETS);
  // What the first set starts with: of a swap, the next one to do, which may be the third.
  const [last] = useState(() =>
    mode.kind === "swap"
      ? (mode.setsWith({ exercise, eachSide })[0]?.values.kg ?? null)
      : firstValues(exercise, targetFor(exercise.measure, NEW_TARGET), 0).kg,
  );
  const offered = last === null ? "" : String(toDisplay(last, units));
  const [weight, setWeight] = useState(offered);
  const line = useSetsLine(exercise, mode, eachSide, sets);
  // One pick: a second tap before the sheet closes must not swap again.
  const done = useRef(false);

  const swap = mode.kind === "swap";
  // Back to the plan: with its own sets, sides and weights, so there is nothing to choose.
  const back = swap && exercise.slug === mode.insteadOf.plannedSlug;
  const confirm = () => {
    if (done.current) return;
    done.current = true;
    const number = Number(weight.replace(",", "."));
    const typed = weight !== offered && weight !== "" && !Number.isNaN(number);
    const kg = typed ? { kg: fromDisplay(number, units) } : {};
    onPick({ exercise, eachSide, ...kg }, sets);
  };

  return (
    <>
      <div className="pick__exercise">
        <Photo
          slug={exercise.slug}
          name={exercise.name}
          src={photoSrc(exercise.slug, exercise.images)}
          size={CHECK_PHOTO}
        />
        <div>
          <h3 className="pick__title" tabIndex={-1}>
            {exercise.name}
          </h3>
          {swap && (
            <p className="pick__instead">
              {t("workout.swap_instead", { name: mode.insteadOf.name })}
            </p>
          )}
        </div>
      </div>
      {back ? (
        <p className="pick__note">{t("workout.back_to_plan")}</p>
      ) : (
        <div className="pick__rows">
          {!swap && (
            <div className="pick__row">
              <span aria-hidden="true">{t("workout.sets")}</span>
              <Stepper
                size="list"
                label={t("workout.sets")}
                value={sets}
                step={1}
                min={1}
                max={MOST_SETS}
                onChange={(value) => value !== null && setSets(Math.round(value))}
              />
            </div>
          )}
          <div className="pick__row">
            <Switch
              label={t("workout.each_side")}
              hint={line}
              checked={eachSide}
              onChange={setEachSide}
            />
          </div>
          {exercise.measure === "weight_reps" && (
            <label className="pick__row">
              <span>{t("workout.weight_title")}</span>
              <span className="pick__weight">
                <input
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder={t("workout.first_time_choose")}
                  value={weight}
                  onChange={(event) => {
                    if (WEIGHT.test(event.target.value)) setWeight(event.target.value);
                  }}
                  // Cleared, the set would still start with last time's: so it says so.
                  onBlur={() => weight === "" && setWeight(offered)}
                />
                {weight !== "" && <span>{units}</span>}
              </span>
            </label>
          )}
        </div>
      )}
      <Button variant="primary" block onClick={confirm}>{t(swap ? "workout.swap_title" : "workout.add_title")}</Button>
    </>
  );
}

/** "3 sets of 12 right, then 12 left", for the sets it would be done in. */
function useSetsLine(
  exercise: ListedExercise,
  mode: PickFor,
  eachSide: boolean,
  added: number,
): string | undefined {
  const { t } = useTranslation();
  if (mode.kind === "add") {
    const target = formatTarget(t, targetFor(exercise.measure, NEW_TARGET));
    const line = eachSide ? "workout.sets_each_right" : "workout.sets_of";
    return t(line, { count: added, target });
  }
  const sets = mode.setsWith({ exercise, eachSide });
  const [first] = sets;
  if (!first) return undefined;
  const has = (side: Side) => sets.filter((s) => s.planSide === side || s.planSide === "each").length;
  if (sets.some((s) => s.planSide === "right" || s.planSide === "left")) {
    return t("workout.sets_by_side", { right: has("right"), left: has("left") });
  }
  const target = formatTarget(t, first.target);
  const each = mode.startSide === "right" ? "workout.sets_each_right" : "workout.sets_each_left";
  return t(eachSide ? each : "workout.sets_of", { count: sets.length, target });
}
