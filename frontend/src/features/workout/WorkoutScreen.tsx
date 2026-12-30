// The workout at the gym (route /workout/$sessionId): full screen and dark, with no menu
// (spec §2.1, §4). One thing at a time: Lift, with All sets in a sheet; Rest; then Finish.
//
// The reducer (workoutMachine.ts) decides everything; this screen only holds its state, feeds it
// events with the current time and fresh ids, and saves each change to the offline queue, which
// sends it to the server when it can (offline/sync.ts; right away after each "Set done").
import { useQuery } from "@tanstack/react-query";
import { Link, Navigate, useParams } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { meQuery } from "../../api/queries";
import { buttonClass } from "../../components/Button";
import { ErrorState } from "../../components/ErrorState";
import { Notices } from "../../components/Notices";
import { Sheet } from "../../components/Sheet";
import { dismissUndo, showNotice } from "../../lib/notices";
import { play, unlock } from "../../lib/sound/player";
import { setThemeColor } from "../../lib/themeColor";
import { formatClock } from "../../lib/time";
import type { Units } from "../../lib/units";
import { belongsTo } from "../../offline/owner";
import { inTurn, loadSession, onQueueChange } from "../../offline/queue";
import { syncNow } from "../../offline/sync";
import { isUnsaved } from "../../offline/unsaved";
import { FinishSummary, NothingLogged } from "./FinishSummary";
import { LiftField } from "./LiftField";
import { RestField, restClock, useSpokenRest } from "./RestField";
import { ExercisePicker } from "./ExercisePicker";
import { AdjustSheet } from "./AdjustSheet";
import { AllSets, skipWithUndo, type UiEvent } from "./AllSets";
import { useRestTimer } from "./useRestTimer";
import { useWakeLock } from "./useWakeLock";
import {
  currentMember,
  currentStep,
  endedElsewhere,
  lastSetAction,
  preparedItemOf,
  reduce,
  setsAfterSwap,
  startSideOf,
  stepKey,
  type StepView,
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
      return { ...event, setKey: crypto.randomUUID() };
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
    // A failed save shows in the top line ("Could not save on this phone") and is tried again, also
    // after this screen has gone (workoutStore.ts); nothing to do here.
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

  // Another device may finish it while it is open here; a sync then says so. The next change here
  // is a person's answer to Finish on the screen, so adding a set reopens it.
  useEffect(() => {
    let left = false;
    const look = async () => {
      const shown = latest.current;
      if (shown.status !== "active") return;
      const kept = await inTurn(() => loadSession(shown.sessionId));
      // Changed since, or not stored yet: that is newer than what is kept.
      const newer = latest.current !== shown || isUnsaved(shown.sessionId);
      if (left || newer || kept?.status !== "finished") return;
      latest.current = endedElsewhere(shown, kept.endedAt);
      setState(latest.current);
    };
    const stop = onQueueChange(() => void look().catch(() => undefined));
    return () => {
      left = true;
      stop();
    };
  }, []);
  return [state, dispatch, latest] as const;
}

function WorkoutRunner({ initial }: { initial: WorkoutState }) {
  const { t } = useTranslation();
  const me = useQuery(meQuery).data;
  const units: Units = me?.settings.units === "lb" ? "lb" : "kg";
  const [state, dispatch, latest] = useWorkout(initial);
  // What covers Lift: All sets, or what was opened from it: Swap or Adjust today.
  const [cover, setCover] = useState<"all-sets" | "swap" | "adjust" | null>(null);
  // "Rest over" is said after the Rest field has gone, so the live line lives here.
  const [restOver, setRestOver] = useState(false);

  useEffect(() => {
    // An Undo still showing from an earlier visit knows the workout only as it was then: used
    // now, it would save that over what is done here.
    dismissUndo();
  }, []);

  useEffect(() => {
    // Opening the workout: make sure the queue holds it and every set so far (versions the
    // server already has stay synced), then send whatever waits.
    void saveChange(null, initial).then(syncNow, () => undefined);
  }, [initial]);

  // After Skip, − Set or Undo the button that had the focus can be gone: the focus goes to the
  // title of the screen that shows then (Lift, Rest, Finish), once it is there.
  const titleNext = useRef(false);
  const focusTitle = () => {
    titleNext.current = true;
  };
  useEffect(() => {
    if (!titleNext.current) return;
    titleNext.current = false;
    document.querySelector<HTMLElement>(".workout h1")?.focus();
  });

  useWakeLock(state.status === "active");
  const restEndsAt = state.phase === "rest" ? (state.restEndsAt ?? null) : null;
  const remainingS = useRestTimer(restEndsAt, () => {
    setRestOver(true);
    dispatch({ type: "REST_ELAPSED" });
  });
  const { shownS } = restClock(state, remainingS);
  const spokenS = useSpokenRest(restEndsAt, shownS);
  const announcement =
    restEndsAt !== null && shownS > 0
      ? t("workout.rest_left", { time: formatClock(spokenS) })
      : restOver && state.phase === "lift"
        ? t("workout.rest_over")
        : "";
  const live = (
    <p className="visually-hidden" aria-live="polite">
      {announcement}
    </p>
  );

  const healthConsent = me?.health_consent ?? false;
  const onEvent = (event: UiEvent) => {
    // A skip can start a rest and its Undo end it: neither is "Rest over".
    if (["SET_DONE", "SKIP_ITEM", "UNSKIP_ITEM", "ADJUST_TODAY"].includes(event.type)) setRestOver(false);
    // Brought back by hand: the Undo of that skip has nothing left to undo.
    if (event.type === "UNSKIP_ITEM") dismissUndo(event.itemId);
    dispatch(event);
  };

  const step = currentStep(state);
  const member = currentMember(state);
  const lifting = state.phase === "lift" && step !== null;
  // All sets belongs to the Lift it was opened from: when the workout moves on without it
  // (nothing left to log, finished on another device), it does not come back by itself.
  if (cover !== null && !lifting) setCover(null);
  const sheetOpen = lifting && cover !== null;

  if (state.status === "finished") {
    return (
      // Taps here unlock sound too (see below); Finish's "win" plays as it opens.
      <main className="workout dark" onClickCapture={unlock} onKeyDownCapture={unlock}>
        <FinishSummary
          state={state}
          units={units}
          healthConsent={healthConsent}
          onEvent={onEvent}
        />
      </main>
    );
  }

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

  /**
   * Whether the workout still stands where the screen was drawn: a second tap that lands before
   * the next render does not, so one tap changes one set.
   */
  const asShown = (shown: StepView) => {
    const now = currentStep(latest.current);
    return latest.current.phase === "lift" && now?.key === shown.key && now.count === shown.count;
  };

  const addSet = (shown: StepView) => {
    if (asShown(shown)) onEvent({ type: "ADD_SET", blockId: shown.blockId });
  };

  /** − Set: the last set goes; the only one skips the exercise. Undo once the workout moves on. */
  const removeSet = (shown: StepView) => {
    if (!asShown(shown)) return;
    const before = latest.current;
    const what = lastSetAction(before);
    if (what === "skip") skip(shown);
    if (what !== "remove") return;
    const { blockId } = shown;
    const sets = before.blocks[shown.cursor.itemIndex]!.members.map((m) => m.sets.at(-1)!);
    // A logged set taken out of the place that goes now cannot come back: nor can its Undo stay.
    const going = new Set(sets.flatMap((s) => [null, ...s.sides].map((side) => stepKey(s, side))));
    for (const s of Object.values(before.sets)) {
      if (s.stepKey && going.has(s.stepKey)) dismissUndo(s.id);
    }
    onEvent({ type: "REMOVE_SET", blockId });
    if (currentStep(latest.current)?.blockId === blockId) return;
    focusTitle(); // of what comes next
    showNotice({
      message: t("workout.set_taken"),
      actionLabel: t("workout.undo"),
      onAction: () => {
        onEvent({ type: "PUT_BACK_SET", blockId, sets });
        focusTitle();
      },
    });
  };

  /** Skip the exercise on screen: All sets closes over the next one, with Undo in a toast. */
  const skip = (exercise: StepView) => {
    setCover(null);
    skipWithUndo(t, onEvent, exercise, focusTitle);
    focusTitle(); // of what comes next: the button that was tapped may be gone
  };

  /** Swap or Adjust today. An Undo still showing would change, under the sheet, what it is about. */
  const openSheet = (sheet: "swap" | "adjust") => {
    dismissUndo();
    setCover(sheet);
  };

  const allSets = (
    <AllSets
      state={state}
      units={units}
      onEvent={onEvent}
      onSwap={() => openSheet("swap")}
      onAdjust={() => openSheet("adjust")}
      onSkip={() => step && skip(step)}
    />
  );

  return (
    // Any tap or key in the workout unlocks sound (browsers allow it only in a gesture: a click or
    // a key, not a finger going down), so the rest's ticks and end, which come from a timer, can
    // play. Capture: before the tap's own work, so its own sound can play too.
    <main className="workout dark" onClickCapture={unlock} onKeyDownCapture={unlock}>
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
          onAllSets={() => setCover("all-sets")}
          onAddSet={() => addSet(step)}
          onRemoveSet={() => removeSet(step)}
        />
      )}
      {sheetOpen && cover === "all-sets" && (
        // A panel on the right on the desktop (spec §2.4). The toasts sit inside it while it is
        // open, so Tab reaches Undo: the sheet keeps the focus within itself.
        <Sheet title={t("workout.all_sets")} side onClose={() => setCover(null)}>
          {allSets}
          <Notices />
        </Sheet>
      )}
      {sheetOpen && cover === "swap" && member && (
        <ExercisePicker
          mode={{
            kind: "swap",
            insteadOf: member,
            setsWith: (to) => setsAfterSwap(state, step.itemId, to),
            startSide: startSideOf(state, step.itemId),
          }}
          suggested={preparedItemOf(state, member)?.substitutes ?? []}
          prepared={state.prepared}
          planId={state.planId}
          exclude={state.blocks.flatMap((b) => b.members.map((m) => m.slug))}
          units={units}
          onPick={(to) => {
            dispatch({ type: "SWAP", itemId: step.itemId, to });
            setCover(null);
            focusTitle(); // of the exercise now in its place
          }}
          // Where Swap was opened from: the workout, not All sets.
          onCancel={() => setCover(null)}
        />
      )}
      {sheetOpen && cover === "adjust" && (
        <AdjustSheet
          during
          state={state}
          units={units}
          onDone={(adjustments) => {
            onEvent({ type: "ADJUST_TODAY", adjustments });
            setCover(null);
            focusTitle(); // of what comes next
          }}
          onCancel={() => setCover(null)}
        />
      )}
      {state.phase === "rest" && step && (
        <RestField
          // A new rest is a new screen: its reward plays when it opens.
          key={state.restSetId}
          state={state}
          next={step}
          units={units}
          healthConsent={healthConsent}
          remainingS={remainingS}
          onEvent={onEvent}
        />
      )}
      {state.phase === "empty" && <NothingLogged state={state} onEvent={onEvent} />}
      {cover !== "all-sets" && <Notices />}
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
  // Left and opened again at once, the copy of the visit before can still be in the cache.
  const [visit] = useState(() => crypto.randomUUID());
  const workout = useQuery({
    queryKey: ["workout", sessionId, visit],
    queryFn: () => loadWorkout(sessionId),
    // The device copy is the truth while the screen is open; read it again on every visit.
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });

  const me = useQuery(meQuery).data;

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
  // Signed out, or someone else signed in, say in another tab: it is not theirs to see.
  if (me !== undefined && !belongsTo(workout.data.owner, me?.id)) {
    return <Navigate to={me ? "/" : "/sign-in"} replace />;
  }
  return <WorkoutRunner key={sessionId} initial={workout.data} />;
}
