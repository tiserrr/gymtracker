// Finish (spec §4.4, pictures finish-*): the time, sets and weight lifted; the highest plate won,
// others smaller beside it; the last six stacks with the new one landing; the lifts that beat
// last time; pain in the last set; Fix a set; and, if the workout changed, "Save these changes to
// your plan?". With no plate won the wall leads (the last four stacks), then the blocks added
// and the sets so far. Styles in `styles/workout.css`.
//
// Everything is worked out on the phone first, also without signal (rewards.ts). Once the server
// has every set it answers with its own summary, which then replaces the phone's figures. Equal
// figures ("80.000" and 80) look the same; the server can still add what the phone cannot know,
// such as a swapped-in lift that beat its last time. The reward (the plate, the blocks
// landing, the "win" sound) plays once, when the workout has just finished: not again after a
// reload or when the server answers. A fixed set recomputes everything and asks the server again.
//
// `NothingLogged` is the screen instead of Finish when no set counts: the workout does not
// finish. It brings an exercise back (or goes on to the first one) or deletes the workout.
import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { api, ApiErrorClass } from "../../api/client";
import { deleteSession } from "../../api/queries";
import type { components } from "../../api/schema";
import { Button } from "../../components/Button";
import { ConfirmDelete } from "../../components/ConfirmDelete";
import { Icon } from "../../components/Icon";
import { Notices } from "../../components/Notices";
import { Plate } from "../../components/Plate";
import { Sheet } from "../../components/Sheet";
import { Wall } from "../../components/Wall";
import { lifted } from "../../lib/plates";
import { play } from "../../lib/sound/player";
import { roundedMinutes } from "../../lib/time";
import type { Units } from "../../lib/units";
import { useMediaQuery } from "../../lib/useMediaQuery";
import { currentSessionId, forgetIfSent, hasUnsynced } from "../../offline/queue";
import { useSyncStatus } from "../../offline/useSyncStatus";
import { syncNow } from "../../offline/sync";
import { AllSets, type UiEvent } from "./AllSets";
import { joinNames, lastFigures } from "./format";
import { WorkoutTop } from "./LiftField";
import { PainSheet } from "./PainSheet";
import { type ExpressedChange, planOps } from "./planOps";
import {
  beatLastTime,
  type Beaten,
  better,
  finishedStacks,
  foldOf,
  type Plate as WonPlate,
  sessionReward,
  type Stack,
} from "./rewards";
import { before, plateWords, wonLabel } from "./RewardStage";
import { finishRewardKey, finishTimeS, liveSets, type WorkoutState } from "./workoutMachine";
import { saveChange } from "./workoutStore";

type SessionSummary = components["schemas"]["SessionSummary"];

/** A little longer than the landing (800 ms, spec §2.8). */
const LANDING_MS = 1000;
/** The reward plays only for a workout that has just finished, not one opened later. */
const FRESH_MS = 60_000;
/** The won plate: 200 on a phone, 400 on the desktop (pictures finish-phone, finish-desktop). */
const PHONE_PLATE = 200;
const DESKTOP_PLATE = 400;
/** Other plates won are drawn small beside it, at most this many; the rest are counted. */
const SMALL_PLATE = 64;
const OTHERS_DRAWN = 3;

/** What Finish shows, from the phone or from the server. */
interface Figures {
  sets: number;
  volumeKg: string;
  /** Highest first. */
  plates: WonPlate[];
  /** Oldest first, this workout last. */
  stacks: Stack[];
  /** Null while the totals before this workout are not known. */
  setsSoFar: number | null;
  beaten: Beaten[];
}

function fromPhone(state: WorkoutState, units: Units): Figures {
  const fold = foldOf(state);
  const totals = state.prepared.totals;
  return {
    sets: fold.sets,
    volumeKg: fold.volumeKg,
    plates: sessionReward(state, units).plates,
    stacks: finishedStacks(state),
    setsSoFar: totals === null ? null : totals.sets + fold.sets,
    beaten: beatLastTime(state),
  };
}

function fromServer(summary: SessionSummary, names: Map<string, string>): Figures {
  return {
    sets: summary.sets,
    volumeKg: String(summary.volume_kg),
    plates: summary.plates.map((plate) => ({ ...plate, value: Number(plate.value) })),
    stacks: summary.stacks,
    setsSoFar: summary.totals.sets,
    // A lift the phone has no name for is left out: a slug is never shown.
    beaten: summary.items.flatMap((item) => {
      const name = names.get(item.exercise_slug);
      return name && item.best && item.last_best && better(item.best, item.last_best)
        ? [{ slug: item.exercise_slug, name, last: item.last_best, today: item.best }]
        : [];
    }),
  };
}

/** The figures that change the summary: a fix asks the server again, a pain score does not. */
function figuresKey(state: WorkoutState) {
  return [
    state.status,
    state.endedAt,
    ...liveSets(state).map((s) => [s.id, s.kg, s.reps, s.duration_s, s.distance_m]),
  ];
}

/** Send what waits; true when the server has all of this workout. */
async function synced(state: WorkoutState): Promise<boolean> {
  // Waits for any save still running (repeats stay synced). Not saved: not synced either.
  if (!(await saveChange(null, state).then(() => true, () => false))) return false;
  await syncNow();
  return !(await hasUnsynced(state.sessionId));
}

class NotSynced extends Error {}

/** How long Done waits for the send before it goes to Today anyway. */
const SEND_WAIT_MS = 1500;

/** `synced`, but false after SEND_WAIT_MS or on any failure: then this phone keeps its copy. */
async function sentInTime(state: WorkoutState): Promise<boolean> {
  let timer = 0;
  const late = new Promise<boolean>((resolve) => {
    timer = window.setTimeout(() => resolve(false), SEND_WAIT_MS);
  });
  try {
    return await Promise.race([synced(state).catch(() => false), late]);
  } finally {
    window.clearTimeout(timer);
  }
}

function namesBySlug(state: WorkoutState): Map<string, string> {
  const names = new Map<string, string>();
  for (const item of state.prepared.items) {
    if (item.exercise) names.set(item.exercise.slug, item.exercise.name);
    for (const substitute of item.substitutes) names.set(substitute.slug, substitute.name);
  }
  return names;
}

/** "56 minutes", "2 hours 5 minutes", "24 hours"; nothing for no time at all. */
function timeWords(t: TFunction, seconds: number): string | null {
  const minutes = roundedMinutes(seconds);
  if (minutes === 0) return null;
  if (minutes < 60) return t("finish.minutes", { count: minutes });
  const hours = t("finish.hours", { count: Math.floor(minutes / 60) });
  const rest = minutes % 60;
  return rest === 0
    ? hours
    : t("finish.hours_minutes", { hours, minutes: t("finish.minutes", { count: rest }) });
}

/** "3.2 tonnes" (spec §5.2: tons of 2000 lb for pound users); nothing under 0.05. */
function liftedWords(t: TFunction, volumeKg: string, units: Units, locale: string): string | null {
  const amount = lifted(Number(volumeKg).toFixed(3), units);
  if (amount < 0.05) return null;
  const count = new Intl.NumberFormat(locale, {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  }).format(amount);
  return t(units === "kg" ? "reward.lifted_kg" : "reward.lifted_lb", { count });
}

function changeText(
  t: TFunction,
  change: ExpressedChange,
  state: WorkoutState,
  names: Map<string, string>,
) {
  const block = state.blocks.find(
    (b) => b.id === change.itemId || b.members.some((m) => m.itemId === change.itemId),
  );
  const name = joinNames(t, block?.members.map((m) => names.get(m.plannedSlug) ?? m.name) ?? []);
  switch (change.type) {
    case "skip":
      return t("summary.change_skip", { name });
    case "swap":
      return t("summary.change_swap", {
        from: names.get(change.from) ?? change.from,
        to: names.get(change.to) ?? change.to,
      });
    case "add_set":
      return t("summary.change_add_set", { name });
    case "remove_set":
      return t("summary.change_remove_set", { name });
    case "move":
      return t("summary.change_move", { name });
  }
}

/** "Save these changes to your plan?", only when the workout changed the plan. */
function SaveChanges({ state }: { state: WorkoutState }) {
  const { t } = useTranslation();
  const { ops, changes } = planOps(state);
  const names = namesBySlug(state);
  const save = useMutation({
    mutationFn: () =>
      api(`/api/v1/plans/${state.planId}`, {
        method: "PATCH",
        json: {
          base_revision_id: state.prepared.session_template.plan_revision_id,
          ops,
          reason: t("summary.reason"),
        },
      }),
  });
  const [dismissed, setDismissed] = useState(false);
  if (!state.planId || ops.length === 0 || dismissed) return null;

  // Exactly the changes the ops express, once each.
  const lines = [...new Set(changes.map((c) => changeText(t, c, state, names)))];
  const failed = save.error instanceof ApiErrorClass && save.error.code === "plan_changed";

  return (
    <section className="finish__save" aria-labelledby="save-heading">
      <h2 id="save-heading" className="finish__heading">
        {t("summary.save_heading")}
      </h2>
      <ul className="finish__changes">
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      {save.isSuccess ? (
        <p role="status">{t("summary.saved")}</p>
      ) : (
        <>
          {save.isError && (
            <p role="alert" className="finish__error">
              {failed ? t("summary.plan_changed") : t("summary.save_failed")}
            </p>
          )}
          {!failed && (
            // Done is the one primary (spec §2.4): Save to plan and Not now are secondaries.
            <div className="finish__buttons">
              <Button busy={save.isPending} onClick={() => save.mutate()}>
                {t("summary.save")}
              </Button>
              <Button onClick={() => setDismissed(true)}>
                {t("summary.not_now")}
              </Button>
            </div>
          )}
        </>
      )}
    </section>
  );
}

/** The highest plate won, large, with the others small beside it and one line under it. */
function WonPlates(props: {
  plates: WonPlate[];
  size: number;
  units: Units;
  /** Where the ring stood before, for the landing; undefined: drawn as it is. */
  from: (plate: WonPlate) => number | undefined;
}) {
  const { plates, size, units, from } = props;
  const { t, i18n } = useTranslation();
  const [first, ...others] = plates as [WonPlate, ...WonPlate[]];
  const words = (plate: WonPlate) => plateWords(t, plate.family, plate.value, units, i18n.language);
  const number = (value: number) =>
    new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 2 }).format(value);
  const said = words(first).said;
  return (
    <div className="finish__won">
      <div className="finish__plates">
        <Plate
          size={size}
          state="won"
          name={first.name ?? said}
          value={words(first).lettered}
          from={from(first)}
          label={wonLabel(t, first, said)}
        />
        {others.slice(0, OTHERS_DRAWN).map((other) => (
          <Plate
            key={`${other.family}-${other.slug}-${other.value}`}
            size={SMALL_PLATE}
            state="won"
            value={number(other.value)}
            label={wonLabel(t, other, words(other).said)}
          />
        ))}
        {others.length > OTHERS_DRAWN && (
          <span className="finish__more">
            {t("finish.more_plates", { count: others.length - OTHERS_DRAWN })}
          </span>
        )}
      </div>
      <p className="finish__caption">{t("finish.won", { weight: said })}</p>
    </div>
  );
}

interface FinishSummaryProps {
  state: WorkoutState;
  units: Units;
  /** Without it no pain is asked or stored (spec §5.3). */
  healthConsent: boolean;
  onEvent: (event: UiEvent) => void;
}

export function FinishSummary({ state, units, healthConsent, onEvent }: FinishSummaryProps) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const desktop = useMediaQuery("(min-width: 1100px)");
  const { unsaved } = useSyncStatus();
  const summary = useQuery({
    queryKey: ["session-summary", state.sessionId, figuresKey(state)],
    queryFn: async () => {
      // The summary is computed from what the server has: send everything first.
      if (!(await synced(state))) throw new NotSynced();
      // The session may have a new id after an id conflict (offline/queue.ts).
      const id = await currentSessionId(state.sessionId);
      return api<SessionSummary>(`/api/v1/sessions/${id}/summary`);
    },
    retry: false,
  });
  const { refetch } = summary;
  useEffect(() => {
    const onOnline = () => void refetch();
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [refetch]);

  // The reward: once, when the workout has just finished. Read once, when the screen opens.
  const rewardKey = finishRewardKey(state);
  const [fresh] = useState(
    () => state.rewardedSetId !== rewardKey && Date.now() - (state.endedAt ?? 0) < FRESH_MS,
  );
  const [landing, setLanding] = useState(fresh);
  const played = useRef(false);
  const playReward = useEffectEvent(() => {
    play("win");
    onEvent({ type: "REWARD_SHOWN", setId: rewardKey });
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

  const [cover, setCover] = useState<"all-sets" | "pain" | null>(null);
  const names = namesBySlug(state);
  const figures = summary.data ? fromServer(summary.data, names) : fromPhone(state, units);
  const goalBefore = sessionReward(state, units).goalBefore;
  const won = figures.plates.length > 0;
  // Pain goes to the last live working set, also after a later one was removed.
  const lastSet = liveSets(state)
    .filter((set) => set.kind === "working")
    .at(-1);
  const [leaving, setLeaving] = useState(false);
  const done = async () => {
    // One tap, one leave: a second tap while the workout is sent does nothing.
    if (leaving) return;
    setLeaving(true);
    try {
      // On weak signal the tap waits SEND_WAIT_MS at most, then goes to Today anyway.
      // Nothing is lost: the copy stays on this phone, and the queue sends it later.
      if (await sentInTime(state)) await forgetIfSent(state.sessionId);
      await navigate({ to: "/" });
    } finally {
      // Still here (a failure): Done works again.
      setLeaving(false);
    }
  };

  const line = [
    timeWords(t, finishTimeS(state)),
    t("wall.sets", { count: figures.sets }),
    liftedWords(t, figures.volumeKg, units, i18n.language),
  ]
    .filter((part) => part !== null)
    .join(t("reward.list_joiner"));

  const plates = won && (
    <WonPlates
      plates={figures.plates}
      size={desktop ? DESKTOP_PLATE : PHONE_PLATE}
      units={units}
      from={(plate) => (landing ? before(goalBefore, plate.value) : undefined)}
    />
  );
  // The picture's sizes: 11 px in rows of 4 under a plate (14 in rows of 5 on the desktop), 15
  // when the wall leads.
  const wall = (
    <div className="finish__wall">
      <Wall
        stacks={figures.stacks.slice(won ? -6 : -4)}
        block={won ? (desktop ? 14 : 11) : 15}
        perRow={won && desktop ? 5 : 4}
        tone="dark"
        landing={landing ? figures.sets : 0}
        labels={false}
      />
    </div>
  );
  const blocksAdded = t("finish.blocks_added", { count: figures.sets });

  return (
    <section
      className={won ? "finish finish--plate" : "finish finish--wall"}
      aria-labelledby="finish-title"
    >
      {desktop && plates && <div className="finish__aside">{plates}</div>}
      <div className="finish__main">
        <h1 id="finish-title" className="finish__title">
          {t("finish.title", { name: state.prepared.session_template.workout.name })}
        </h1>
        <p className="finish__line num">{line}</p>
        {!desktop && plates}
        {wall}
        {won ? (
          <p className="finish__added num">{blocksAdded}</p>
        ) : (
          <>
            <p className="finish__added finish__added--lead num">{blocksAdded}</p>
            {figures.setsSoFar !== null && (
              <p className="finish__so-far num">
                {t("finish.sets_so_far", { count: figures.setsSoFar })}
              </p>
            )}
          </>
        )}
        {figures.beaten.length > 0 && (
          <section className="finish__beat" aria-labelledby="beat-heading">
            <h2 id="beat-heading" className="finish__heading">
              {t("finish.beat_heading")}
            </h2>
            <ul className="finish__beaten">
              {figures.beaten.map((lift, index) => (
                // One exercise can appear twice in a workout, so the position counts.
                <li key={`${index}-${lift.slug}`} className="finish__lift">
                  <span className="finish__name">{lift.name}</span>
                  <span className="finish__last num">
                    <span className="visually-hidden">{t("finish.last_time")} </span>
                    {lastFigures(t, asValues(lift.last), units, i18n.language)}
                  </span>
                  <span className="finish__today num">
                    <span className="visually-hidden">{t("finish.today")} </span>
                    {lastFigures(t, asValues(lift.today), units, i18n.language)}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}
        <div className="allsets__actions finish__rows">
          {healthConsent && lastSet && (
            <button type="button" className="allsets__action" onClick={() => setCover("pain")}>
              <span>
                {lastSet.pain === null
                  ? t("finish.pain_row")
                  : t("finish.pain_value", { score: lastSet.pain })}
              </span>
              <Icon name="chevron-right" />
            </button>
          )}
          <button type="button" className="allsets__action" onClick={() => setCover("all-sets")}>
            <span>{t("finish.fix_set")}</span>
            <Icon name="chevron-right" />
          </button>
        </div>
        <SaveChanges state={state} />
        {unsaved && (
          <p className="finish__line" role="alert">
            {t("sync.unsaved")}
          </p>
        )}
        <div className="finish__done">
          <Button variant="primary" size="workout" block busy={leaving} onClick={() => void done()}>
            {t("summary.done")}
          </Button>
        </div>
      </div>
      {cover === "all-sets" && (
        // The toasts sit inside the sheet while it is open, so Tab reaches Undo.
        <Sheet title={t("workout.all_sets")} side onClose={() => setCover(null)}>
          <AllSets state={state} units={units} onEvent={onEvent} onSwap={() => undefined} />
          <Notices />
        </Sheet>
      )}
      {cover === "pain" && lastSet && (
        <PainSheet
          value={lastSet.pain}
          onPick={(value) => {
            onEvent({ type: "SET_PAIN", setId: lastSet.id, value });
            setCover(null);
          }}
          onClose={() => setCover(null)}
        />
      )}
      {cover !== "all-sets" && <Notices />}
    </section>
  );
}

/** A best set as the format helpers read figures. */
function asValues(figures: Beaten["last"]) {
  return {
    kg: figures.kg,
    reps: figures.reps,
    duration_s: figures.seconds,
    distance_m: figures.meters,
  };
}

/**
 * "Nothing logged yet" (spec §4.4): no set counts, so the workout does not finish. Bring back an
 * exercise (one of the skipped ones; with none skipped, Go on to the first), or delete it. The
 * leave button goes to Today with the workout still open.
 */
export function NothingLogged({
  state,
  onEvent,
}: {
  state: WorkoutState;
  onEvent: (event: UiEvent) => void;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const skipped = state.blocks.filter((block) => block.skipped !== null);
  const [choosing, setChoosing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const bringBack = (itemId: string) => {
    setChoosing(false);
    onEvent({ type: "UNSKIP_ITEM", itemId });
  };

  return (
    <section className="nothing" aria-labelledby="workout-phase">
      {/* An installed app has no Back button: the way out is always on screen. */}
      <WorkoutTop state={state} />
      <h1 id="workout-phase" className="nothing__title">
        {t("workout.nothing_logged")}
      </h1>
      <div className="nothing__actions">
        {skipped.length > 0 ? (
          <Button
            variant="primary"
            size="workout"
            block
            onClick={() =>
              skipped.length === 1 ? bringBack(skipped[0]!.id) : setChoosing(true)
            }
          >
            {t("workout.bring_back")}
          </Button>
        ) : (
          <Button
            variant="primary"
            size="workout"
            block
            onClick={() => onEvent({ type: "RESUME_EMPTY" })}
          >
            {t("workout.go_on")}
          </Button>
        )}
        <Button variant="danger" size="workout" block onClick={() => setDeleting(true)}>
          {t("finish.delete")}
        </Button>
      </div>
      {choosing && (
        <Sheet title={t("workout.bring_back")} onClose={() => setChoosing(false)}>
          <div className="allsets__actions">
            {skipped.map((block) => (
              <button
                key={block.id}
                type="button"
                className="allsets__action"
                onClick={() => bringBack(block.id)}
              >
                <span>{joinNames(t, block.members.map((m) => m.name))}</span>
                <Icon name="chevron-right" />
              </button>
            ))}
          </div>
        </Sheet>
      )}
      {deleting && (
        <ConfirmDelete
          question={t("finish.delete_question")}
          body={t("finish.delete_body")}
          confirmLabel={t("finish.delete_confirm")}
          remove={() => deleteSession(state.sessionId)}
          onClose={() => setDeleting(false)}
          onDeleted={() => void navigate({ to: "/" })}
        />
      )}
    </section>
  );
}
