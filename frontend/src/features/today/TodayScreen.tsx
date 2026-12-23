// Today (spec redesign §3, pictures today-*): the workout to do now, with its short line, the week
// line, the plate, what is in it, nearly yours, the last workouts and the plates won. Start floats
// above the tab bar on the phone and sits in the toolbar on the desktop. Today's own workout comes
// first, else the oldest one still waiting ("Ready when you are."), else "Next is Day C" with a
// secondary "Start it now". A workout in progress is the title, with Resume. Other day lists the
// whole week. Without a plan: start one, or try the sample.
//
// The name and Start never wait: the exercises and the figures come after, each with its own "Try
// again".
//
// Offline (spec §9.3): Today prepares the plan's workouts ahead and keeps them on the device,
// so a workout can start at the gym without signal. On a later day without signal nothing is
// known to be today's, so it lists the kept workouts under "Choose a workout".
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  boardQuery,
  meQuery,
  planQuery,
  prepareQuery,
  type Today,
  todayQuery,
  tryReferencePlan,
} from "../../api/queries";
import { useSavedHere } from "../../api/savedHere";
import { Button, buttonClass } from "../../components/Button";
import { EmptyState } from "../../components/EmptyState";
import { ErrorState } from "../../components/ErrorState";
import { WIDE } from "../../components/Dialog";
import { Icon } from "../../components/Icon";
import { roundedMinutes } from "../../lib/time";
import type { Units } from "../../lib/units";
import { useMediaQuery } from "../../lib/useMediaQuery";
import { keepOnlyPrepared } from "../../offline/db";
import { startNewDay, userDate } from "../../offline/today";
import { Loading, Page } from "../placeholders/Page";
import {
  findResumable,
  prefetchPrepared,
  preparedWorkout,
  sessionWorkout,
  startWorkout,
} from "../workout/workoutStore";
import { GoalPlate } from "./GoalPlate";
import { LastWorkouts } from "./LastWorkouts";
import { NearlyYours } from "./NearlyYours";
import { offlineToday } from "./offlineToday";
import { OtherDaySheet, WorkoutChoices } from "./OtherDaySheet";
import { PlatesWon } from "./PlatesWon";
import { useUserDate } from "./useUserDate";
import { dayName, weekLine } from "./weekLine";
import { shortLine, workoutRows } from "./workoutList";
import { WorkoutRows } from "./WorkoutRows";

/** From this width Today has two columns and the large plate. */
const COLUMNS = "(min-width: 1100px)";

type WeekWorkout = Today["week"][number];

/** The phone's way to Settings, top right of Today's title area; the sidebar has it on desktop. */
function SettingsLink() {
  const { t } = useTranslation();
  return (
    <Link to="/settings" className="icon-button phone-only" aria-label={t("nav.settings")}>
      <Icon name="settings" />
    </Link>
  );
}

/**
 * Starting means: prepare the workout (or take the copy kept offline), create the session on
 * this device, open it. The server hears of it through the offline queue.
 */
function useStart(planId: string) {
  const navigate = useNavigate();
  return useMutation({
    mutationFn: async (workoutId: string) => {
      const prepared = await preparedWorkout(planId, workoutId);
      const state = await startWorkout(crypto.randomUUID(), planId, prepared);
      return state.sessionId;
    },
    onSuccess: (sessionId) => navigate({ to: "/workout/$sessionId", params: { sessionId } }),
  });
}

/**
 * The workout as the phone would start it: from the server, else the kept copy. Keyed under
 * "prepare", so it is asked again whenever prepared workouts are.
 */
function useShownWorkout(planId: string, workoutId: string | null) {
  return useQuery({
    queryKey: [...prepareQuery(planId, workoutId ?? "").queryKey, "shown"],
    queryFn: () => preparedWorkout(planId, workoutId!),
    enabled: workoutId !== null,
    structuralSharing: false,
  });
}

function useUnits(): Units {
  return useQuery(meQuery).data?.settings.units === "lb" ? "lb" : "kg";
}

/** A Start that failed, said beside what was pressed. */
function StartFailed() {
  const { t } = useTranslation();
  return (
    <p className="today__start-failed" role="alert">
      {t("today.start_failed")}
    </p>
  );
}

/** The plate, nearly yours, the last workouts and the plates won, each left out when empty. */
function useFigures(chosen: Parameters<typeof boardQuery>[0], enabled = true) {
  const { t } = useTranslation();
  const units = useUnits();
  const large = useMediaQuery(COLUMNS);
  const board = useQuery({ ...boardQuery(chosen), enabled });
  const figures = board.data;
  let plate = null;
  if (figures || board.isError) {
    plate = (
      <div key="plate" className="today__plate">
        {figures ? (
          <GoalPlate goal={figures.goal} units={units} large={large} />
        ) : (
          <ErrorState body={t("today.figures_failed")} onRetry={() => void board.refetch()} />
        )}
      </div>
    );
  } else if (!large && board.fetchStatus !== "paused") {
    // Its room in one column, so that the list does not jump when it comes. Paused for lack of
    // signal, it may not come at all.
    plate = <div key="plate" className="today__plate today__plate--pending" aria-hidden="true" />;
  }
  return {
    /** The key of the figures on screen, if any are. */
    onScreen: figures && boardQuery(chosen).queryKey,
    plate,
    nearly: figures && figures.nearly.length > 0 && (
      <NearlyYours key="nearly" lifts={figures.nearly} units={units} />
    ),
    weeks: figures && figures.stacks.length > 0 && (
      <LastWorkouts key="weeks" stacks={figures.stacks} large={large} />
    ),
    won: figures && figures.plates.length > 0 && (
      <PlatesWon
        key="won"
        plates={figures.plates}
        total={figures.plates_total}
        units={units}
        large={large}
      />
    ),
  };
}

/** The workout after today's, when nothing is offered today ("Next is Day C"). */
function nextWorkout(today: Today): WeekWorkout | undefined {
  return today.week.find((w) => w.workout_id === today.next?.workout_id);
}

/** Which workout a session still going on is, for the title while it is resumed. */
function useSessionWorkout(sessionId: string | null) {
  const workout = useQuery({
    queryKey: ["session-workout", sessionId],
    queryFn: () => sessionWorkout(sessionId!),
    enabled: sessionId !== null,
  });
  return {
    workout: sessionId ? (workout.data ?? null) : null,
    /** Being found out. A lookup paused for lack of signal is not waited for. */
    asking: sessionId !== null && workout.isPending && workout.fetchStatus !== "paused",
  };
}

/** Other day: a toolbar button and its sheet. */
function OtherDay({
  today,
  current,
  start,
}: {
  today: Today;
  current: string | null;
  start: ReturnType<typeof useStart>;
}) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  if (today.week.length === 0) return null;
  return (
    <>
      <Button size="small" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        {t("today.other_day.open")}
      </Button>
      {open && (
        <OtherDaySheet
          week={today.week}
          current={current}
          locale={i18n.language}
          busy={start.isPending}
          // A failure is said on the screen behind, so the sheet gets out of the way.
          onStart={(id) => start.mutate(id, { onError: () => setOpen(false) })}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

function PlannedToday({
  today,
  planId,
  active,
}: {
  today: Today;
  planId: string;
  active: string | null;
}) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const wide = useMediaQuery(WIDE);
  const large = useMediaQuery(COLUMNS);
  const units = useUnits();
  const start = useStart(planId);
  const session = useSessionWorkout(active);
  const offered = today.workouts[0];
  const next = offered ? undefined : nextWorkout(today);

  // What the screen is about: the workout going on, else today's (or the waiting) one, else the
  // next one. TodayScreen sends a day with none of these to RestDay. While it is not known which
  // workout is going on, no other stands in for it beside Resume.
  const shownId = active
    ? (session.workout?.id ?? null)
    : (offered?.workout_id ?? next!.workout_id);
  // A session's workout may have left the plan: then there is nothing to prepare or to ask for.
  const listId = today.week.some((w) => w.workout_id === shownId) ? shownId : null;
  const list = useShownWorkout(planId, listId);
  const rows = list.data && workoutRows(t, list.data, units, i18n.language);
  const empty = rows?.length === 0;
  const { plate, nearly, weeks, won, onScreen } = useFigures(
    listId ? { planId, workoutId: listId } : null,
    !session.asking,
  );

  const savedHere = useSavedHere(todayQuery.queryKey, onScreen);

  const predicted =
    today.week.find((w) => w.workout_id === shownId)?.predicted_s ??
    (active ? undefined : offered?.predicted_s);
  const detail = list.data ? shortLine(t, list.data) : "";
  let about: string | undefined;
  if (predicted !== undefined && !empty) {
    const count = roundedMinutes(predicted);
    if (detail) about = t(wide ? "today.short_about" : "today.short_min", { detail, count });
    else about = t(wide ? "today.about_minutes" : "today.minutes", { count });
  }

  let title: string;
  let subtitle = about;
  if (active) {
    title = session.workout?.name ?? t("nav.today");
  } else if (offered) {
    title = offered.name;
    // A workout from earlier in the week (spec §3): the pictures open its subtitle with this.
    if (offered.reason === "waiting" && about) subtitle = t("today.ready", { rest: about });
  } else {
    title = t("today.next_is", { name: next!.name });
    if (today.next?.date) {
      const day = dayName(today.next.date, i18n.language);
      subtitle = about ? t("today.next_when", { day, rest: about }) : day;
    }
  }

  const size = wide ? "small" : "regular";
  let action = null;
  if (active) {
    action = (
      <Button
        variant="primary"
        size={size}
        block={!wide}
        onClick={() => navigate({ to: "/workout/$sessionId", params: { sessionId: active } })}
      >
        {t("today.resume")}
      </Button>
    );
  } else if (!empty) {
    action = (
      <Button
        variant={offered ? "primary" : "secondary"}
        size={size}
        block={!wide}
        busy={start.isPending}
        onClick={() => start.mutate(shownId!)}
      >
        {offered ? t("today.start") : t("today.start_now")}
      </Button>
    );
  }

  const exercises = (
    <div key="exercises" className="today__exercises">
      {list.data?.deload_week && <p className="today__note">{t("today.deload")}</p>}
      {list.isPending && listId && <Loading />}
      {list.isError && !list.data && (
        <ErrorState body={t("today.list_failed")} onRetry={() => void list.refetch()} />
      )}
      {rows && !empty && <WorkoutRows rows={rows} wide={wide} ahead={!offered && !active} />}
      {empty && (
        <EmptyState
          title={t("today.empty")}
          action={
            <Link to="/plan/$planId" params={{ planId }} className={buttonClass("secondary")}>
              {t("today.open_plan")}
            </Link>
          }
        />
      )}
    </div>
  );

  return (
    <Page
      title={title}
      subtitle={subtitle}
      aside={weekLine(t, today, i18n.language, active !== null)}
      note={savedHere ? t("today.offline") : undefined}
      tools={
        <>
          <OtherDay today={today} current={shownId} start={start} />
          {wide && start.isError && <StartFailed />}
          {wide && action}
          <SettingsLink />
        </>
      }
    >
      <div className="today today--planned">
        {/* In the order the eye reads: two columns row by row, or the phone's one. */}
        {large
          ? [exercises, plate, weeks, nearly, won]
          : [plate, exercises, nearly, weeks, won]}
        {!wide && (action || start.isError) && (
          <div className="today__dock">
            {start.isError && <StartFailed />}
            {action}
          </div>
        )}
      </div>
    </Page>
  );
}

/** A plan without a workout to offer (it has none yet): say so; Other day lists any there are. */
function RestDay({ today, planId }: { today: Today; planId: string }) {
  const { t } = useTranslation();
  const savedHere = useSavedHere(todayQuery.queryKey);
  const start = useStart(planId);
  return (
    <Page
      title={t("nav.today")}
      note={savedHere ? t("today.offline") : undefined}
      tools={
        <>
          <OtherDay today={today} current={null} start={start} />
          <SettingsLink />
        </>
      }
    >
      <EmptyState title={t("today.rest_day")} body={t("today.rest_day_body")} />
      {start.isError && <StartFailed />}
    </Page>
  );
}

/**
 * A later day without signal, or a counted workout deleted just now: which workout is today's is
 * not known, so the user chooses.
 */
function ChooseWorkout({ today, planId }: { today: Today; planId: string }) {
  const { t, i18n } = useTranslation();
  const start = useStart(planId);
  // No workout is known to be today's, so the figures are asked for without one.
  const { plate, nearly, weeks, won, onScreen } = useFigures(null);
  const savedHere = useSavedHere(todayQuery.queryKey, onScreen);
  return (
    <Page
      title={t("nav.today")}
      note={savedHere ? t("today.offline") : undefined}
      tools={<SettingsLink />}
    >
      <div className="today">
        <h2 className="t-3">{t("today.choose")}</h2>
        {start.isError && <StartFailed />}
        <WorkoutChoices
          week={today.week}
          current={null}
          locale={i18n.language}
          busy={start.isPending}
          onStart={(id) => start.mutate(id)}
        />
        {[plate, nearly, weeks, won]}
      </div>
    </Page>
  );
}

/** No plan yet, or the active one was deleted: a workout still going on can be resumed. */
function NoPlan({ active }: { active: string | null }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const tryIt = useMutation({ mutationFn: tryReferencePlan });
  return (
    <Page title={t("nav.today")} tools={<SettingsLink />}>
      <EmptyState
        title={t("today.no_plan")}
        body={t("today.no_plan_body")}
        action={
          <div className="today__start">
            {active && (
              <Button
                variant="primary"
                onClick={() =>
                  navigate({ to: "/workout/$sessionId", params: { sessionId: active } })
                }
              >
                {t("today.resume")}
              </Button>
            )}
            <Link to="/plan" className={buttonClass(active ? "secondary" : "primary")}>
              {t("today.create_plan")}
            </Link>
            <Button busy={tryIt.isPending} onClick={() => tryIt.mutate()}>
              {t("today.try_reference")}
            </Button>
          </div>
        }
      />
      {tryIt.isError && <ErrorState body={t("errors.unknown")} />}
    </Page>
  );
}

/**
 * An unfinished workout this device holds that the server may not know yet (started offline),
 * checked against the server so a workout finished or deleted elsewhere is not offered.
 */
function useLocalWorkout(): string | null {
  const local = useQuery({ queryKey: ["local-workout"], queryFn: findResumable, staleTime: 0 });
  return local.data ?? null;
}

/**
 * Prepare the plan's workouts ahead and keep them on the device, so any of them can start at
 * the gym without signal: today's first, then the others (the next one in the rotation is
 * among them; a plan has a handful). Copies of workouts no longer in the plan are dropped.
 */
function usePrefetchWorkouts(today: Today | undefined) {
  const queryClient = useQueryClient();
  const planId = today?.plan_id;
  const todays = today?.workouts.map((w) => w.workout_id).join(",") ?? "";
  // A workout added to the plan or taken out of it: prepare and tidy up again.
  const all = today?.week.map((w) => w.workout_id).join(",") ?? "";
  useEffect(() => {
    if (!planId) return;
    let current = true;
    const first = todays ? todays.split(",") : [];
    void (async () => {
      await prefetchPrepared(planId, first);
      const plan = await queryClient.fetchQuery(planQuery(planId)).catch(() => null);
      // Without signal the plan is not known now, so nothing is dropped.
      if (!plan) return;
      const ids = (plan.document.workouts ?? []).map((w) => w.id);
      if (current) await keepOnlyPrepared(planId, ids); // else perhaps another plan by now
      await prefetchPrepared(
        planId,
        ids.filter((id) => !first.includes(id)),
      );
    })();
    return () => {
      current = false;
    };
  }, [queryClient, planId, todays, all]);
}

export function TodayScreen() {
  const { t } = useTranslation();
  const today = useQuery(todayQuery);
  const date = useUserDate();
  // An answer still in memory from yesterday is not today's, whatever the network does.
  const answered = today.data ? userDate(today.dataUpdatedAt) : date;
  useEffect(() => {
    if (answered !== date) void startNewDay();
  }, [answered, date]);
  const activeLocal = useLocalWorkout();
  usePrefetchWorkouts(today.data);

  if (today.isPending) {
    return <Page title={t("nav.today")} tools={<SettingsLink />} loading />;
  }
  if (today.isError) {
    return (
      <Page title={t("nav.today")} tools={<SettingsLink />}>
        <ErrorState body={t("errors.network")} onRetry={() => void today.refetch()} />
      </Page>
    );
  }
  const data = offlineToday({ date: answered, today: today.data }, date);
  const planId = data.plan_id;
  const active = data.active_session_id ?? activeLocal;
  if (!planId) return <NoPlan active={active} />;
  if (!active && data.workouts.length === 0 && !nextWorkout(data)) {
    // The server always says what is next in a plan with workouts: only an answer that can no
    // longer say what is today's has workouts and no next one.
    return data.week.length > 0 && data.next === null ? (
      <ChooseWorkout today={data} planId={planId} />
    ) : (
      <RestDay today={data} planId={planId} />
    );
  }
  return <PlannedToday today={data} planId={planId} active={active} />;
}
