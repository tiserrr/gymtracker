// Rest (spec §4.2, pictures rest-*): the leave button and minutes left as on Lift, the sound
// switch, the clock, a time bar, what comes next, the reward, the set just logged with
// "Set 8 of 24" and Edit, pain (only with health consent), +30 sec and Skip rest. No primary
// button (spec §2.4): Set done lives on Lift. After an exercise's last set also "One more set"
// (picture rest-one-more-phone): it comes next, and the rest goes on. Styles in `styles/workout.css`.
//
// The reward plays once per rest, about one second, when this screen opens: the ring grows or
// the plate is won, a block drops, and "win" sounds for a plate. It never holds up a tap: Skip
// rest works at once. It is remembered in the workout (REWARD_SHOWN), so a reload or an edit
// does not play it again; what was won still shows.
//
// Screen readers: the clock itself is silent (it would talk every second). The workout screen
// keeps one polite live line, which outlives this screen so "Rest over" is heard after it; it
// says the time left as the rest starts (or after +30 sec), then once more at 10 s
// (`useSpokenRest`).
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "../../components/Button";
import { Icon } from "../../components/Icon";
import { Sheet } from "../../components/Sheet";
import { Wall } from "../../components/Wall";
import { play } from "../../lib/sound/player";
import { readSounds, saveSounds } from "../../lib/sound/settings";
import { formatClock } from "../../lib/time";
import type { Units } from "../../lib/units";
import { formatSet, joinNames, thenLine } from "./format";
import { WorkoutTop } from "./LiftField";
import { PainSheet } from "./PainSheet";
import { RewardStage } from "./RewardStage";
import { setsDone, sinceLastRest, stackOf } from "./rewards";
import { removeWithUndo, type UiEvent } from "./AllSets";
import { SetEditor } from "./SetEditor";
import { type LoggedSet, oneMoreBlock, type StepView, type WorkoutState } from "./workoutMachine";

/** A little longer than the landing (800 ms, spec §2.8), so it ends before it is taken away. */
const LANDING_MS = 1000;
/** The time left is said once more at this many seconds. */
const LAST_SAID_S = 10;
/** The workout's blocks beside the set just logged: 9 px (picture rest-phone), two rows. */
const BLOCK = 9;

interface RestFieldProps {
  state: WorkoutState;
  /** The step after the rest. */
  next: StepView;
  units: Units;
  /** Without it no pain is asked or stored (spec §5.3). */
  healthConsent: boolean;
  /** From `useRestTimer`. */
  remainingS: number;
  onEvent: (event: UiEvent) => void;
}

/**
 * The clock and the length of the running rest, in seconds. The clock never shows more than
 * the rest's length (the timer's last reading can be older than the rest).
 */
export function restClock(state: WorkoutState, remainingS: number) {
  const totalS = Math.max(0, ((state.restEndsAt ?? 0) - (state.restStartedAt ?? 0)) / 1000);
  return { shownS: Math.min(remainingS, totalS), totalS };
}

/**
 * The time left as the live line says it: as the rest starts (or after +30 sec), then 10 s.
 * Not each second: a screen reader would talk all through the rest.
 */
export function useSpokenRest(restEndsAt: number | null, shownS: number): number {
  const [start, setStart] = useState({ restEndsAt, seconds: shownS });
  if (start.restEndsAt !== restEndsAt) setStart({ restEndsAt, seconds: shownS });
  const startS = start.restEndsAt === restEndsAt ? start.seconds : shownS;
  return shownS > LAST_SAID_S ? startS : Math.min(LAST_SAID_S, startS);
}

export function RestField({ state, next, units, healthConsent, remainingS, onEvent }: RestFieldProps) {
  const { t, i18n } = useTranslation();
  const { shownS, totalS } = restClock(state, remainingS);
  const share = totalS > 0 ? shownS / totalS : 0;
  const rested = state.restSetId ? state.sets[state.restSetId] : undefined;
  // A set removed during its rest is not "the set just logged" any more.
  const logged = rested && !rested.removed ? rested : undefined;
  const reward = sinceLastRest(state, units);
  const work = setsDone(state);
  const stack = stackOf(state);
  const more = oneMoreBlock(state);

  const [muted, setMuted] = useState(() => readSounds().muted);
  const [editing, setEditing] = useState(false);
  // After Remove set the Edit button is gone with the set: the focus goes to the title, and back
  // to Edit after Undo. Moved once the screen shows the change.
  const title = useRef<HTMLHeadingElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const focusNext = useRef<"title" | "edit" | null>(null);
  useEffect(() => {
    const next = focusNext.current;
    focusNext.current = null;
    if (next) (next === "title" ? title : editButton).current?.focus();
  });
  // One tap adds one set: a second one before the next render still sees the same workout.
  const addedTo = useRef<WorkoutState | null>(null);
  const addOne = (blockId: string) => {
    if (addedTo.current === state) return;
    addedTo.current = state;
    onEvent({ type: "ADD_SET", blockId });
    focusNext.current = "title"; // the button goes
  };
  const [askingPain, setAskingPain] = useState(false);

  // Fresh: this rest's reward has not played yet, and the rest is still running. Read once, when
  // the screen opens. A rest already over (a reload after waking late) stays silent and is not
  // marked shown: the workout's timer ends it in the same moment (spec §4.5).
  const [fresh] = useState(
    () => shownS > 0 && state.restSetId !== null && state.rewardedSetId !== state.restSetId,
  );
  const [landing, setLanding] = useState(fresh);
  const played = useRef(false);
  const playReward = useEffectEvent(() => {
    if (reward.plates.length > 0) play("win");
    onEvent({ type: "REWARD_SHOWN", setId: state.restSetId! });
  });
  useEffect(() => {
    // Once, also when React runs effects twice in development.
    if (!fresh || played.current) return;
    played.current = true;
    playReward();
  }, [fresh]);
  useEffect(() => {
    if (!landing) return;
    const timer = window.setTimeout(() => setLanding(false), LANDING_MS);
    return () => window.clearTimeout(timer);
  }, [landing]);

  const toggleSound = () => {
    saveSounds({ ...readSounds(), muted: !muted });
    setMuted(!muted);
  };

  return (
    <section className="rest" aria-labelledby="workout-phase">
      <WorkoutTop state={state}>
        <button
          type="button"
          role="switch"
          aria-checked={!muted}
          aria-label={t("workout.sound")}
          className="icon-button rest__sound"
          onClick={toggleSound}
        >
          <Icon name={muted ? "sound-off" : "sound"} />
        </button>
      </WorkoutTop>

      <h1 id="workout-phase" ref={title} tabIndex={-1} className="rest__title">
        {t("workout.rest")}
      </h1>
      <div className="rest__clock-box">
        <p className="rest__clock num" aria-hidden="true">
          {formatClock(shownS)}
        </p>
      </div>
      <div className="rest__bar" aria-hidden="true">
        <i style={{ transform: `scaleX(${share})` }} />
      </div>
      <p className="rest__then">
        {thenLine(t, next, units, rested !== undefined && rested.itemId !== next.itemId, i18n.language)}
      </p>

      <RewardStage reward={reward} work={work} units={units} landing={landing} />

      {more && (
        <div className="rest__row rest__more">
          <p className="rest__done">
            {t("workout.last_set_done")}
            <span className="rest__done-name">
              {joinNames(
                t,
                more.members.filter((m) => !m.skipped).map((m) => m.name),
              )}
            </span>
          </p>
          <Button size="small" onClick={() => addOne(more.id)}>
            <Icon name="plus" />
            {t(more.group ? "workout.one_more_round" : "workout.one_more_set")}
          </Button>
        </div>
      )}
      {logged && (
        <div className="rest__row rest__set">
          <p className="rest__figures">{formatSet(t, logged, units, i18n.language)}</p>
          {stack && (
            <Wall
              stacks={[stack]}
              block={BLOCK}
              perRow={Math.min(8, Math.max(4, Math.ceil(stack.blocks.length / 2)))}
              tone="dark"
              labels={false}
              landing={landing ? reward.blocks.length : 0}
            />
          )}
          <p className="rest__count">
            {logged.kind === "warmup"
              ? t("workout.warmup")
              : t("workout.set_of", { n: work.done, count: work.total })}
          </p>
          <button
            ref={editButton}
            type="button"
            className="rest__edit"
            onClick={() => setEditing(true)}
          >
            {t("workout.edit")}
          </button>
        </div>
      )}
      {logged && healthConsent && (
        <button type="button" className="rest__row rest__pain" onClick={() => setAskingPain(true)}>
          <span>
            {t("workout.pain_row")}{" "}
            <span className="rest__pain-value">{logged.pain ?? t("workout.pain_optional")}</span>
          </span>
          <Icon name="chevron-right" />
        </button>
      )}

      <div className="rest__actions">
        <Button size="workout" onClick={() => onEvent({ type: "REST_ADD_30" })}>
          {t("workout.add_30")}
        </Button>
        <Button size="workout" onClick={() => onEvent({ type: "REST_SKIP" })}>
          {t("workout.skip_rest")}
        </Button>
      </div>

      {editing && logged && (
        <Sheet title={t("workout.edit_set")} onClose={() => setEditing(false)}>
          <SetEditor
            set={{ ...logged, measure: measureOf(state, logged) }}
            stepKg={stepKgOf(state, logged)}
            units={units}
            onSave={(values) => {
              onEvent({ type: "SET_EDIT", setId: logged.id, values });
              setEditing(false);
            }}
            onRemove={() => {
              // The rest goes on; the set is the next to do (spec §4.3).
              removeWithUndo(t, onEvent, logged.id, () => {
                focusNext.current = "edit";
              });
              setEditing(false);
              focusNext.current = "title";
            }}
          />
        </Sheet>
      )}
      {askingPain && logged && healthConsent && (
        <PainSheet
          value={logged.pain}
          onPick={(value) => {
            onEvent({ type: "SET_PAIN", setId: logged.id, value });
            setAskingPain(false);
          }}
          onClose={() => setAskingPain(false)}
        />
      )}
    </section>
  );
}

/** The weight step of the set's exercise, as the plan prepared it. */
function stepKgOf(state: WorkoutState, set: LoggedSet): number {
  const item = state.prepared.items.find((i) => i.item_id === set.itemId);
  return Number(item?.step_kg ?? "2.5");
}

/** The measure of the set's exercise (a swap's own, if it was swapped). */
function measureOf(state: WorkoutState, set: LoggedSet): string {
  const exercise = state.blocks.flatMap((b) => b.members).find((m) => m.itemId === set.itemId);
  return exercise?.measure ?? "weight_reps";
}
