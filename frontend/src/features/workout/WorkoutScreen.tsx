// The workout at the gym (route /workout/$sessionId): the Lift or Rest field, the sets sheet and
// the next-up layer, one thing at a time (spec §9.3, mockup phone-core-screens.html).
//
// The reducer (workoutMachine.ts) decides everything; this screen only holds its state, feeds it
// events with the current time and fresh ids, saves it on the device, and turns each change into
// writes for the injected persister (ruling R6: POST /sync now, Task 16's queue later).
import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { meQuery } from "../../api/queries";
import { buttonClass } from "../../components/Button";
import { ErrorState } from "../../components/ErrorState";
import { formatClock } from "../../lib/time";
import type { Units } from "../../lib/units";
import { FinishSummary } from "./FinishSummary";
import { LiftField } from "./LiftField";
import { NextUp } from "./NextUp";
import { announceMark, RestField } from "./RestField";
import { unlockSound } from "./restSound";
import { SetsSheet, type UiEvent } from "./SetsSheet";
import { createSyncPersister, type Persister, toSessionUpsert, toSetUpsert } from "./syncAdapter";
import { useRestTimer } from "./useRestTimer";
import { useWakeLock } from "./useWakeLock";
import {
  changedSets,
  currentStep,
  reduce,
  timeLeftS,
  type WorkoutEvent,
  type WorkoutState,
} from "./workoutMachine";
import { loadWorkout, saveLocal } from "./workoutStore";

const MUTE_KEY = "gt.rest-sound-off";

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

function persistAll(persister: Persister, state: WorkoutState): void {
  persister.persist({ kind: "session", session: toSessionUpsert(state) });
  for (const set of Object.values(state.sets)) {
    persister.persist({ kind: "set", set: toSetUpsert(set, state.sessionId) });
  }
}

export function useWorkout(initial: WorkoutState, persister: Persister) {
  const [state, setState] = useState(initial);
  const latest = useRef(initial);

  const dispatch = useCallback(
    (event: UiEvent) => {
      const before = latest.current;
      const after = reduce(before, withIds(event), Date.now());
      if (after === before) return;
      // A tap that starts, extends or skips a rest also unlocks sound for its end (iOS).
      if (event.type === "SET_DONE" || event.type === "REST_ADD_30" || event.type === "REST_SKIP") {
        unlockSound();
      }
      latest.current = after;
      setState(after);
      saveLocal(after);
      if (after.sessionUpdatedAt !== before.sessionUpdatedAt) {
        persister.persist({ kind: "session", session: toSessionUpsert(after) });
      }
      for (const set of changedSets(before, after)) {
        persister.persist({ kind: "set", set: toSetUpsert(set, after.sessionId) });
      }
    },
    [persister],
  );
  return [state, dispatch] as const;
}

function WorkoutRunner({ initial }: { initial: WorkoutState }) {
  const { t } = useTranslation();
  const me = useQuery(meQuery).data;
  const units: Units = me?.settings.units === "lb" ? "lb" : "kg";
  const [persister] = useState(() => createSyncPersister());
  const [state, dispatch] = useWorkout(initial, persister);
  const [muted, setMuted] = useState(() => localStorage.getItem(MUTE_KEY) === "1");
  // "Rest over" is said after the Rest field has gone, so the live line lives here.
  const [restOver, setRestOver] = useState(false);

  useEffect(() => {
    // Opening the workout: make sure the server has it and every set so far (repeats are
    // harmless), and send whatever waits as soon as the signal is back.
    persistAll(persister, initial);
    const onOnline = () => void persister.flush();
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [persister, initial]);

  useWakeLock(state.status === "active");
  const remainingS = useRestTimer(
    state.phase === "rest" ? state.restEndsAt : undefined,
    () => {
      setRestOver(true);
      dispatch({ type: "REST_ELAPSED" });
    },
    muted,
  );
  const announcement =
    remainingS !== null && remainingS > 0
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
    return <FinishSummary state={state} units={units} persister={persister} />;
  }

  const step = currentStep(state);
  const left = timeLeftS(state);
  const restTotalS = ((state.restEndsAt ?? 0) - (state.restStartedAt ?? 0)) / 1000;

  return (
    <div className="workout">
      {live}
      {state.phase === "lift" && step && (
        <LiftField
          step={step}
          units={units}
          timeLeftS={left}
          onAdjust={(field, value) =>
            dispatch(
              field === "kg"
                ? { type: "ADJUST", field, value: String(value) }
                : { type: "ADJUST", field, value: Number(value) },
            )
          }
        />
      )}
      {state.phase === "rest" && step && remainingS !== null && (
        <RestField
          next={step}
          remainingS={remainingS}
          totalS={restTotalS}
          units={units}
          timeLeftS={left}
          muted={muted}
          onToggleMute={() => {
            localStorage.setItem(MUTE_KEY, muted ? "0" : "1");
            setMuted(!muted);
          }}
        />
      )}
      {state.phase === "done" && (
        <section className="field on-dusk workout__field" aria-labelledby="workout-phase">
          <div className="workout__grow" />
          <h1 id="workout-phase" className="field__title">
            {t("workout.all_done")}
          </h1>
          <p className="field__lead">{t("workout.all_done_body")}</p>
        </section>
      )}
      <SetsSheet
        state={state}
        units={units}
        healthConsent={me?.health_consent ?? false}
        onEvent={(event) => {
          if (event.type === "SET_DONE") setRestOver(false);
          dispatch(event);
        }}
      />
      <NextUp state={state} onFinish={() => dispatch({ type: "FINISH" })} />
    </div>
  );
}

export function WorkoutScreen() {
  const { t } = useTranslation();
  const { sessionId } = useParams({ strict: false }) as { sessionId: string };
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
      <p className="route-message" role="status">
        {t("workout.loading")}
      </p>
    );
  }
  if (workout.isError) {
    return (
      <div className="route-message">
        <ErrorState
          headingLevel={1}
          body={t("workout.not_found")}
          onRetry={() => void workout.refetch()}
          action={
            <Link to="/" className={buttonClass("quiet")}>
              {t("nav.today")}
            </Link>
          }
        />
      </div>
    );
  }
  return <WorkoutRunner key={sessionId} initial={workout.data} />;
}
