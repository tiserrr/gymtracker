// Today (spec redesign §3, pictures today-*): the workout to do now, with its short line, the week
// line, the plate, what is in it, in a month's first days a line about last month, nearly yours, the last workouts and the plates won. What an agent changed
// in the plan has one line under the week line, or above the exercises on the desktop. Start floats
// above the tab bar on the phone and sits in the toolbar on the desktop. Today's own workout comes
// first, else the oldest one still waiting ("Ready when you are."), else "Next is Day C" with a
// secondary "Start it now". A workout in progress is the title, with Resume. Other day lists the
// whole week. Without a plan it is the first day (`FirstDay`).
//
// The name and Start never wait: the exercises and the figures come after, each with its own "Try
// again".
//
// Offline (spec §9.3): Today prepares the plan's workouts ahead and keeps them on the device,
// so a workout can start at the gym without signal. On a later day without signal nothing is
// known to be today's, so it lists the kept workouts under "Choose a workout".
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  type AgentChange,
  boardQuery,
  planQuery,
  prepareAgain,
  prepareQuery,
  type Today,
  todayQuery,
} from "../../api/queries";
import { useSavedHere } from "../../api/savedHere";
import { Button, buttonClass } from "../../components/Button";
import { EmptyState } from "../../components/EmptyState";
import { ErrorState } from "../../components/ErrorState";
import { WIDE } from "../../components/Dialog";
import { Icon } from "../../components/Icon";
import { roundedMinutes } from "../../lib/time";
import { useMediaQuery } from "../../lib/useMediaQuery";
import { keepOnlyPrepared } from "../../offline/db";
import { startNewDay, userDate } from "../../offline/today";
import { Loading, Page } from "../placeholders/Page";
import { useAgentChanges } from "../plan/agentChanges";
import { AgentLine } from "../plan/AgentLine";
import { ReviewSheet, useAfterReview } from "../plan/ChangeReview";
import { prefetchPrepared, preparedWorkout, sessionWorkout } from "../workout/workoutStore";
import { FirstDay } from "./FirstDay";
import { GoalPlate } from "./GoalPlate";
import { LastWorkouts } from "./LastWorkouts";
import { MonthCard } from "./MonthCard";
import { NearlyYours } from "./NearlyYours";
import { offlineToday } from "./offlineToday";
import { OtherDaySheet, WorkoutChoices } from "./OtherDaySheet";
import { PlatesWon } from "./PlatesWon";
import { useAdjustToday } from "./useAdjustToday";
import { StartFailed, type StartWorkout, useLocalWorkout, useStartWorkout } from "./startWorkout";
import { useUnits } from "../../lib/useUnits";
import { useUserDate } from "./useUserDate";
import { dayName, weekLine } from "./weekLine";
import { shortLine, workoutRows } from "./workoutList";
import { WorkoutRows } from "./WorkoutRows";

/** From this width Today has two columns and the large plate. */
const COLUMNS = "(min-width: 1100px)";

type WeekWorkout = Today["week"][number];

function OpenPlan({ planId }: { planId: string }) {
  const { t } = useTranslation();
  return (
    <Link to="/plan/$planId" params={{ planId }} className={buttonClass("secondary")}>
      {t("today.open_plan")}
    </Link>
  );
}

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
  start: StartWorkout;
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
          onStart={(id) => start.mutate({ workoutId: id }, { onError: () => setOpen(false) })}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

/**
 * "Claude changed Friday" about the followed plan. Its review is a sheet here, or beside the week
 * where there is room for that. Not during a workout, nor on a copy kept for when there is no signal.
 */
function useAgentLine(today: Today, planId: string, wanted: boolean, large: boolean) {
  const navigate = useNavigate();
  // With its plan: another one may be followed while it is open.
  const [open, setOpen] = useState<{ planId: string; changes: AgentChange[] } | null>(null);
  const after = useAfterReview();
  const { changes, coming } = useAgentChanges(planId, today.unseen_agent_changes ?? [], wanted);
  const review = () => {
    if (large) void navigate({ to: "/plan/$planId", params: { planId }, search: { review: true } });
    else setOpen({ planId, changes: changes! });
  };
  const gone = (how: "closed" | "answered") => () => {
    setOpen(null);
    after(how);
  };
  return {
    line: wanted && <AgentLine changes={changes} coming={coming} onReview={review} />,
    sheet: open && (
      <ReviewSheet
        planId={open.planId}
        changes={open.changes}
        onClose={gone("closed")}
        onAnswered={gone("answered")}
      />
    ),
  };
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
  const start = useStartWorkout(planId);
  const adjusting = useAdjustToday(planId, units);
  const session = useSessionWorkout(active);
  const offered = today.workouts[0];
  const next = offered ? undefined : nextWorkout(today);

  // What the screen is about: the workout going on, else today's (or the waiting) one, else the
  // next one. TodayScreen sends a plan with none of these elsewhere. While it is not known which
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
  const agents = useAgentLine(today, planId, !active && !savedHere, large);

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
        onClick={() => start.mutate({ workoutId: shownId! })}
      >
        {offered ? t("today.start") : t("today.start_now")}
      </Button>
    );
  }

  const adjustable = !active && !empty && listId ? list.data : undefined;
  const adjust = adjustable && (
    <Button
      size={size}
      aria-haspopup="dialog"
      onClick={() => adjusting.open(listId!, adjustable)}
    >
      {t("adjust.open")}
    </Button>
  );

  const exercises = (
    <div key="exercises" className="today__exercises">
      {large && agents.line}
      {list.data?.deload_week && <p className="today__note">{t("today.deload")}</p>}
      {list.isPending && listId && <Loading />}
      {list.isError && !list.data && (
        <ErrorState body={t("today.list_failed")} onRetry={() => void list.refetch()} />
      )}
      {rows && !empty && <WorkoutRows rows={rows} wide={wide} ahead={!offered && !active} />}
      {empty && (
        <EmptyState
          title={t("today.empty")}
          action={<OpenPlan planId={planId} />}
        />
      )}
    </div>
  );

  // Under the plate, where it stays in a screen too low to float it over the page.
  const dock = !wide && (action || start.isError) && (
    <div key="dock" className="today__dock">
      {start.isError && <StartFailed />}
      <div className="today__start">
        {adjust}
        {action}
      </div>
    </div>
  );

  // Never during a workout.
  const month = !active && <MonthCard key="month" />;

  return (
    <Page
      title={title}
      subtitle={subtitle}
      aside={weekLine(t, today, i18n.language, active !== null)}
      notice={!large && agents.line}
      note={savedHere ? t("today.offline") : undefined}
      tools={
        <>
          <OtherDay today={today} current={shownId} start={start} />
          {wide && start.isError && <StartFailed />}
          {wide && adjust}
          {wide && action}
          <SettingsLink />
        </>
      }
    >
      <div className="today today--planned">
        {/* In the order the eye reads: two columns row by row, or the phone's one. */}
        {large
          ? [exercises, plate, month, weeks, nearly, won]
          : [plate, dock, exercises, month, nearly, weeks, won]}
      </div>
      {!active && adjusting.sheet}
      {agents.sheet}
    </Page>
  );
}

/** A plan with no workouts yet: there is nothing to offer, so it leads to the plan. */
function NoWorkouts({ today, planId }: { today: Today; planId: string }) {
  const { t } = useTranslation();
  const savedHere = useSavedHere(todayQuery.queryKey);
  // An agent may have taken the workouts out.
  const agents = useAgentLine(today, planId, !savedHere, useMediaQuery(COLUMNS));
  return (
    <Page
      title={t("nav.today")}
      notice={agents.line}
      note={savedHere ? t("today.offline") : undefined}
      tools={<SettingsLink />}
    >
      <EmptyState
        title={t("plan.no_workouts_title")}
        body={t("plan.no_workouts")}
        action={<OpenPlan planId={planId} />}
      />
      {agents.sheet}
    </Page>
  );
}

/**
 * A later day without signal, or a counted workout deleted just now: which workout is today's is
 * not known, so the user chooses.
 */
function ChooseWorkout({ today, planId }: { today: Today; planId: string }) {
  const { t, i18n } = useTranslation();
  const start = useStartWorkout(planId);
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
          onStart={(id) => start.mutate({ workoutId: id })}
        />
        {[plate, nearly, weeks, won]}
      </div>
    </Page>
  );
}

/**
 * Prepare the plan's workouts ahead and keep them on the device, so any of them can start at
 * the gym without signal: today's first, then the others (the next one in the rotation is
 * among them; a plan has a handful). Copies of workouts no longer in the plan are dropped.
 *
 * The plan is asked for whenever Today opens or the app comes back to it. If it was changed
 * meanwhile, in another tab or on another device, what was prepared from it is asked for again:
 * the list, Start and the copies for the gym are then of the plan as it is now.
 */
function usePrefetchWorkouts(today: Today | undefined) {
  const queryClient = useQueryClient();
  const planId = today?.plan_id ?? null;
  const todays = today?.workouts.map((w) => w.workout_id).join(",") ?? "";
  const all = today?.week.map((w) => w.workout_id).join(",") ?? "";
  const plan = useQuery({ ...planQuery(planId ?? ""), enabled: planId !== null });
  // Without signal the plan is not known now: nothing is asked for again, and nothing dropped.
  const known = plan.isSuccess && plan.isFetchedAfterMount ? plan.data : undefined;

  useEffect(() => {
    if (planId && todays) void prefetchPrepared(planId, todays.split(","));
  }, [planId, todays]);

  // Today has other workouts than before: the plan was changed. The answer on its way will do.
  useEffect(() => {
    if (!planId) return;
    const filter = { queryKey: planQuery(planId).queryKey, exact: true };
    void queryClient.invalidateQueries(filter, { cancelRefetch: false });
  }, [queryClient, planId, all]);

  useEffect(() => {
    if (known) prepareAgain(known);
    // With every answer, not only a new plan: a workout may have been prepared before a change
    // that this plan already had.
  }, [known, plan.dataUpdatedAt]);

  useEffect(() => {
    if (!known) return;
    let current = true;
    const ids = (known.document.workouts ?? []).map((w) => w.id);
    void (async () => {
      await keepOnlyPrepared(known.id, ids);
      if (current) await prefetchPrepared(known.id, ids); // else perhaps another plan by now
    })();
    return () => {
      current = false;
    };
    // With every answer here too: a copy that could not be prepared is tried again. What is
    // still new is not asked for.
  }, [known, plan.dataUpdatedAt]);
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
  if (!planId) return <FirstDay active={active} tools={<SettingsLink />} />;
  if (!active && data.workouts.length === 0 && !nextWorkout(data)) {
    // The server always says what is next in a plan with workouts: only an answer that can no
    // longer say what is today's has workouts and no next one.
    return data.week.length > 0 && data.next === null ? (
      <ChooseWorkout today={data} planId={planId} />
    ) : (
      <NoWorkouts today={data} planId={planId} />
    );
  }
  return <PlannedToday today={data} planId={planId} active={active} />;
}
