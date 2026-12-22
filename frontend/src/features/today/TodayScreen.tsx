// Today (spec redesign §3, pictures today-*): the workout to do now, with its predicted time, the
// week line and what is in it; Start floats above the tab bar on the phone and sits in the
// toolbar on the desktop. Today's own workout comes first, else the oldest one still waiting
// ("Ready when you are."), else "Next is Day C" with a secondary "Start it now". A workout in
// progress is the title, with Resume. Other day lists the whole week. Plates, nearly yours,
// last two weeks and plates won come in plan 3. Without a plan: start one, or try the sample.
//
// Offline (spec §9.3): Today prepares the plan's workouts ahead and keeps them on the device,
// so a workout can start at the gym without signal. On a later day without signal nothing is
// known to be today's, so it lists the kept workouts under "Choose a workout".
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  planQuery,
  prepareQuery,
  type Today,
  todayQuery,
  tryReferencePlan,
} from "../../api/queries";
import { Button, buttonClass } from "../../components/Button";
import { EmptyState } from "../../components/EmptyState";
import { ErrorState } from "../../components/ErrorState";
import { WIDE } from "../../components/Dialog";
import { Icon } from "../../components/Icon";
import { roundedMinutes } from "../../lib/time";
import { useMediaQuery } from "../../lib/useMediaQuery";
import { keepOnlyPrepared } from "../../offline/db";
import { startNewDay, userDate } from "../../offline/today";
import { Page } from "../placeholders/Page";
import { formatItem, joinNames } from "../workout/format";
import {
  findResumable,
  prefetchPrepared,
  preparedWorkout,
  sessionWorkout,
  startWorkout,
} from "../workout/workoutStore";
import { offlineToday } from "./offlineToday";
import { OtherDaySheet, WorkoutChoices } from "./OtherDaySheet";
import { useUserDate } from "./useUserDate";
import { dayName, weekLine } from "./weekLine";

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

function WorkoutContents({ planId, workoutId }: { planId: string; workoutId: string }) {
  const { t } = useTranslation();
  const prepared = useQuery(prepareQuery(planId, workoutId));
  if (!prepared.data) return null;
  const names = new Map(prepared.data.items.map((i) => [i.item_id, i.exercise?.name]));
  const items = (prepared.data.session_template.workout.sections ?? []).flatMap(
    (s) => s.items ?? [],
  );

  return (
    <>
      {prepared.data.deload_week && <p className="today__note">{t("today.deload")}</p>}
      <ul className="today__items" aria-label={t("today.contents")}>
        {items.map((item) => {
          const name =
            item.type === "exercise"
              ? (names.get(item.id) ?? item.exercise)
              : t("today.group", {
                  kind: t(item.kind === "superset" ? "today.superset" : "today.circuit"),
                  names: joinNames(
                    t,
                    item.members.map((m) => names.get(m.id) ?? m.exercise),
                  ),
                });
          return (
            <li key={item.id} className="today__item">
              <span className="today__name">{name}</span>
              <span className="num mute">{formatItem(t, item)}</span>
            </li>
          );
        })}
      </ul>
    </>
  );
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
  return sessionId ? (workout.data ?? null) : null;
}

/** Other day: a toolbar button and its sheet. */
function OtherDay({
  today,
  current,
  busy,
  onStart,
}: {
  today: Today;
  current: string | null;
  busy: boolean;
  onStart: (workoutId: string) => void;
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
          busy={busy}
          onStart={onStart}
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
  const start = useStart(planId);
  const inProgress = useSessionWorkout(active);
  const offered = today.workouts[0];
  const next = offered ? undefined : nextWorkout(today);

  // What the screen is about: the workout going on, else today's (or the waiting) one, else the
  // next one. TodayScreen sends a day with none of these to RestDay.
  const shownId = active
    ? (inProgress?.id ?? offered?.workout_id ?? null)
    : (offered?.workout_id ?? next!.workout_id);
  const predicted =
    today.week.find((w) => w.workout_id === shownId)?.predicted_s ?? offered?.predicted_s;
  const about =
    predicted === undefined ? undefined : t("today.about_min", { count: roundedMinutes(predicted) });

  let title: string;
  let subtitle = about;
  if (active) {
    title = inProgress?.name ?? offered?.name ?? t("nav.today");
  } else if (offered) {
    title = offered.name;
    // A workout from earlier in the week (spec §3): the pictures open its subtitle with this.
    if (offered.reason === "waiting" && about) subtitle = t("today.ready", { rest: about });
  } else {
    title = t("today.next_is", { name: next!.name });
    if (today.next?.date) {
      subtitle = t("today.next_when", {
        day: dayName(today.next.date, i18n.language),
        count: roundedMinutes(next!.predicted_s),
      });
    }
  }

  const size = wide ? "small" : "regular";
  const action = active ? (
    <Button
      variant="primary"
      size={size}
      block={!wide}
      onClick={() => navigate({ to: "/workout/$sessionId", params: { sessionId: active } })}
    >
      {t("today.resume")}
    </Button>
  ) : (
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

  return (
    <Page
      title={title}
      subtitle={subtitle}
      aside={weekLine(t, today, i18n.language, active !== null)}
      tools={
        <>
          <OtherDay
            today={today}
            current={shownId}
            busy={start.isPending}
            onStart={(id) => start.mutate(id)}
          />
          {wide && action}
          <SettingsLink />
        </>
      }
    >
      <div className="today">
        {shownId && <WorkoutContents planId={planId} workoutId={shownId} />}
        {start.isError && <ErrorState body={t("today.start_failed")} />}
        {!wide && <div className="today__dock">{action}</div>}
      </div>
    </Page>
  );
}

/** A plan without a workout to offer (it has none yet): say so; Other day lists any there are. */
function RestDay({ today, planId }: { today: Today; planId: string }) {
  const { t } = useTranslation();
  const start = useStart(planId);
  return (
    <Page
      title={t("nav.today")}
      tools={
        <>
          <OtherDay
            today={today}
            current={null}
            busy={start.isPending}
            onStart={(id) => start.mutate(id)}
          />
          <SettingsLink />
        </>
      }
    >
      <EmptyState title={t("today.rest_day")} body={t("today.rest_day_body")} />
      {start.isError && <ErrorState body={t("today.start_failed")} />}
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
  return (
    <Page title={t("nav.today")} tools={<SettingsLink />}>
      <h2>{t("today.choose")}</h2>
      <WorkoutChoices
        week={today.week}
        current={null}
        locale={i18n.language}
        busy={start.isPending}
        onStart={(id) => start.mutate(id)}
      />
      {start.isError && <ErrorState body={t("today.start_failed")} />}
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
