// The workout at the gym (route /workout/$sessionId): full screen and dark, with no menu
// (spec §2.1, §4). One thing at a time: Lift, with All sets in a sheet; Rest with the sets
// sheet and the next-up layer under it until plan 2 Tasks 9 and 10 rewrite them; then Finish.
//
// The reducer (workoutMachine.ts) decides everything; this screen only holds its state, feeds it
// events with the current time and fresh ids, and saves each change to the offline queue, which
// sends it to the server when it can (offline/sync.ts; right away after each "Set done").
import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { meQuery } from "../../api/queries";
import { Button, buttonClass } from "../../components/Button";
import { ErrorState } from "../../components/ErrorState";
import { Notices } from "../../components/Notices";
import { Sheet } from "../../components/Sheet";
import { play, unlock } from "../../lib/sound/player";
import { readSounds, saveSounds } from "../../lib/sound/settings";
import { setThemeColor } from "../../lib/themeColor";
import { formatClock } from "../../lib/time";
import type { Units } from "../../lib/units";
import { SyncBadge } from "../../offline/SyncBadge";
import { syncNow } from "../../offline/sync";
import { FinishSummary } from "./FinishSummary";
import { LiftField } from "./LiftField";
import { NextUp } from "./NextUp";
import { announceMark, RestField } from "./RestField";
import { SetsSheet, type UiEvent } from "./SetsSheet";
import { useRestTimer } from "./useRestTimer";
import { useWakeLock } from "./useWakeLock";
import {
  currentStep,
  reduce,
  timeLeftS,
  type WorkoutEvent,
  type WorkoutState,
} from "./workoutMachine";
import { loadWorkout, saveChange } from "./workoutStore";

/** Events that create something get their new id here, so the reducer stays pure. */
function withIds(event: UiEvent): WorkoutEvent {
  switch (event.type) {
    case "SET_DONE":
      return { type: "SET_DONE", setId: crypto.randomUUID() };
    case "ADD_SET":
      return { type: "ADD_SET", setKey: crypto.randomUUID() };
    default:
      return event;
  }
}

export function useWorkout(initial: WorkoutState) {
  const [state, setState] = useState(initial);
  const latest = useRef(initial);

  const dispatch = useCallback((event: UiEvent) => {
    const before = latest.current;
    const after = reduce(before, withIds(event), Date.now());
    if (after === before) return;
    latest.current = after;
    setState(after);
    // A failed save shows in the badge ("Could not save on this phone"); nothing to do here.
    const saved = saveChange(before, after).then(
      () => true,
      () => false,
    );
    if (event.type === "SET_DONE") {
      void saved.then((ok) => {
        if (ok) void syncNow();
      });
    }
  }, []);
  return [state, dispatch, latest] as const;
}

function WorkoutRunner({ initial }: { initial: WorkoutState }) {
  const { t } = useTranslation();
  const me = useQuery(meQuery).data;
  const units: Units = me?.settings.units === "lb" ? "lb" : "kg";
  const [state, dispatch, latest] = useWorkout(initial);
  const [allSets, setAllSets] = useState(false);
  // The switch on Rest mutes every sound (spec §4.5); it is one of the device's sound choices.
  const [muted, setMuted] = useState(() => readSounds().muted);
  // "Rest over" is said after the Rest field has gone, so the live line lives here.
  const [restOver, setRestOver] = useState(false);

  useEffect(() => {
    // Opening the workout: make sure the queue holds it and every set so far (versions the
    // server already has stay synced), then send whatever waits.
    void saveChange(null, initial).then(syncNow, () => undefined);
  }, [initial]);

  useWakeLock(state.status === "active");
  const remainingS = useRestTimer(
    state.phase === "rest" ? (state.restEndsAt ?? null) : null,
    () => {
      setRestOver(true);
      dispatch({ type: "REST_ELAPSED" });
    },
  );
  const announcement =
    remainingS > 0
      ? t("workout.rest_left", { time: formatClock(announceMark(remainingS)) })
      : restOver && state.phase === "lift"
        ? t("workout.rest_over")
        : "";
  const live = (
    <p className="visually-hidden" aria-live="polite">
      {announcement}
    </p>
  );

  if (state.status === "finished") {
    return (
      <main className="workout dark">
        <FinishSummary state={state} units={units} />
      </main>
    );
  }

  const step = currentStep(state);
  const left = timeLeftS(state);
  const skipped = state.blocks.find((b) => b.skipped !== null);
  const restTotalS = ((state.restEndsAt ?? 0) - (state.restStartedAt ?? 0)) / 1000;
  const healthConsent = me?.health_consent ?? false;
  const lifting = state.phase === "lift" && step !== null;
  // All sets belongs to the Lift it was opened from: when the workout moves on without it
  // (nothing left to log), it does not come back by itself.
  if (allSets && !lifting) setAllSets(false);
  const sheetOpen = lifting && allSets;

  const onEvent = (event: UiEvent) => {
    if (event.type === "SET_DONE") setRestOver(false);
    dispatch(event);
  };

  /**
   * Set done for the set on screen. A second tap that lands before React draws the next screen
   * still names the set just logged, so it is dropped: one tap, one set. The sound plays on the
   * tap and never holds it up (spec §4.5).
   */
  const setDone = (shownKey: string) => {
    const now = latest.current;
    if (now.phase !== "lift" || currentStep(now)?.key !== shownKey) return;
    onEvent({ type: "SET_DONE" });
    play("set");
  };

  const sets = (
    <SetsSheet state={state} units={units} healthConsent={healthConsent} onEvent={onEvent} />
  );
  const nextUp = <NextUp state={state} onFinish={() => dispatch({ type: "FINISH" })} />;

  return (
    // Any tap or key in the workout unlocks sound (browsers allow it only in a gesture: a click or
    // a key, not a finger going down), so the rest's ticks and end, which come from a timer, can
    // play. Capture: before the tap's own work, so its own sound can play too.
    <main
      className={lifting ? "workout dark" : "workout workout--fields dark"}
      onClickCapture={unlock}
      onKeyDownCapture={unlock}
    >
      {live}
      {lifting && (
        <LiftField
          state={state}
          step={step}
          units={units}
          healthConsent={healthConsent}
          keys={!sheetOpen}
          onAdjust={(field, value) =>
            dispatch(
              field === "kg"
                ? { type: "ADJUST", field, value: String(value) }
                : { type: "ADJUST", field, value: Number(value) },
            )
          }
          onSetDone={() => setDone(step.key)}
          onAllSets={() => setAllSets(true)}
        />
      )}
      {sheetOpen && (
        // Until plan 2 Task 10 brings the new All sets: the old sets sheet and next-up layer.
        <Sheet title={t("workout.all_sets")} side onClose={() => setAllSets(false)}>
          {sets}
          {nextUp}
        </Sheet>
      )}
      {state.phase === "rest" && step && (
        <RestField
          next={step}
          remainingS={remainingS}
          totalS={restTotalS}
          units={units}
          timeLeftS={left}
          muted={muted}
          onToggleMute={() => {
            saveSounds({ ...readSounds(), muted: !muted });
            setMuted(!muted);
          }}
        />
      )}
      {state.phase === "empty" && (
        // A stand-in until Finish gets its own "Nothing logged yet" screen (plan 2 Task 11).
        <section className="field on-dusk workout__field" aria-labelledby="workout-phase">
          <SyncBadge />
          <div className="workout__grow" />
          <h1 id="workout-phase" className="field__title">
            {t("workout.nothing_logged")}
          </h1>
          {skipped ? (
            <Button
              variant="primary"
              size="workout"
              block
              onClick={() => dispatch({ type: "UNSKIP_ITEM", itemId: skipped.id })}
            >
              {t("workout.bring_back")}
            </Button>
          ) : (
            <Button
              variant="primary"
              size="workout"
              block
              onClick={() => dispatch({ type: "RESUME_EMPTY" })}
            >
              {t("workout.go_on")}
            </Button>
          )}
        </section>
      )}
      {!lifting && sets}
      {!lifting && nextUp}
      <Notices />
    </main>
  );
}

export function WorkoutScreen() {
  const { t } = useTranslation();
  const { sessionId } = useParams({ strict: false }) as { sessionId: string };
  // The status bar takes the workout's colour while it is open (spec §2.1, §9).
  useEffect(() => {
    setThemeColor("dark");
    return () => setThemeColor("light");
  }, []);
  const workout = useQuery({
    queryKey: ["workout", sessionId],
    queryFn: () => loadWorkout(sessionId),
    // The device copy is the truth while the screen is open; read it again on every visit.
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });

  if (workout.isPending) {
    return (
      <main className="workout dark route-message">
        <p role="status">{t("workout.loading")}</p>
      </main>
    );
  }
  if (workout.isError) {
    return (
      <main className="workout dark route-message">
        <ErrorState
          headingLevel={1}
          body={t("workout.not_found")}
          onRetry={() => void workout.refetch()}
          action={
            <Link to="/" className={buttonClass("secondary")}>
              {t("nav.today")}
            </Link>
          }
        />
      </main>
    );
  }
  return <WorkoutRunner key={sessionId} initial={workout.data} />;
}
