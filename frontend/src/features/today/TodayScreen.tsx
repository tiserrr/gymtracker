// Today (spec §9.2-9.3, mockup "Today"): the workout planned for today with its predicted time
// and what is in it, one sand button to start (or resume), and any other workout of the plan.
// Without a plan: start one, or try the invented reference plan.
//
// Offline (spec §9.3): Today prepares the plan's workouts ahead and keeps them on the device,
// so a workout can start at the gym without signal.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  meQuery,
  planQuery,
  prepareQuery,
  type Today,
  todayQuery,
  tryReferencePlan,
} from "../../api/queries";
import { Button, buttonClass } from "../../components/Button";
import { EmptyState } from "../../components/EmptyState";
import { ErrorState } from "../../components/ErrorState";
import { Icon } from "../../components/Icon";
import { roundedMinutes } from "../../lib/time";
import { Page } from "../placeholders/Page";
import { formatItem, joinNames } from "../workout/format";
import {
  findResumable,
  prefetchPrepared,
  preparedWorkout,
  startWorkout,
} from "../workout/workoutStore";

type TodayWorkout = Today["workouts"][number];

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

function OtherWorkouts({
  planId,
  exclude,
  onStart,
  busy,
}: {
  planId: string;
  exclude: string[];
  onStart: (workoutId: string) => void;
  busy: boolean;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const plan = useQuery({ ...planQuery(planId), enabled: open });
  const others = (plan.data?.document.workouts ?? []).filter((w) => !exclude.includes(w.id));

  return (
    <div className="today__others">
      <Button variant="secondary" aria-expanded={open} onClick={() => setOpen(!open)}>
        {t("today.start_another")}
      </Button>
      {open && plan.isError && (
        <ErrorState body={t("errors.network")} onRetry={() => void plan.refetch()} />
      )}
      {open && others.length > 0 && (
        <ul className="today__list" aria-label={t("today.other_workouts")}>
          {others.map((workout) => (
            <li key={workout.id}>
              <Button
                block
                busy={busy}
                aria-label={t("today.start_named", { name: workout.name })}
                onClick={() => onStart(workout.id)}
              >
                {workout.name}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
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
  const me = useQuery(meQuery).data;
  const start = useStart(planId);
  const workout: TodayWorkout = today.workouts[0]!;
  const weekday = new Intl.DateTimeFormat(i18n.language, {
    weekday: "long",
    timeZone: me?.settings.timezone ?? "UTC",
  }).format(new Date());

  return (
    <div className="page today">
      <header className="field on-dusk today__field">
        <div className="field__top">
          <p className="field__brand">{weekday}</p>
          <div className="today__top-end">
            <p className="num">
              {t("today.about_min", { count: roundedMinutes(workout.predicted_s) })}
            </p>
            <SettingsLink />
          </div>
        </div>
        <h1 className="field__title today__title">{workout.name}</h1>
      </header>
      <div className="sheet page__body today__sheet">
        <WorkoutContents planId={planId} workoutId={workout.workout_id} />
        {active && <p className="today__note">{t("today.resume_body")}</p>}
        {start.isError && <ErrorState body={t("today.start_failed")} />}
        <div className="workout__actions">
          {active ? (
            <Button
              variant="primary"
              block
              onClick={() => navigate({ to: "/workout/$sessionId", params: { sessionId: active } })}
            >
              {t("today.resume")}
            </Button>
          ) : (
            <Button
              variant="primary"
              block
              busy={start.isPending}
              onClick={() => start.mutate(workout.workout_id)}
            >
              {t("today.start")}
            </Button>
          )}
        </div>
        <OtherWorkouts
          planId={planId}
          exclude={active ? [] : [workout.workout_id]}
          busy={start.isPending}
          onStart={(id) => start.mutate(id)}
        />
      </div>
    </div>
  );
}

function RestDay({ planId, active }: { planId: string; active: string | null }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const start = useStart(planId);
  return (
    <Page title={t("nav.today")} tools={<SettingsLink />}>
      <EmptyState
        title={t("today.rest_day")}
        body={t("today.rest_day_body")}
        action={
          active && (
            <Button
              variant="primary"
              onClick={() => navigate({ to: "/workout/$sessionId", params: { sessionId: active } })}
            >
              {t("today.resume")}
            </Button>
          )
        }
      />
      {start.isError && <ErrorState body={t("today.start_failed")} />}
      <OtherWorkouts
        planId={planId}
        exclude={[]}
        busy={start.isPending}
        onStart={(id) => start.mutate(id)}
      />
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
 * among them; a plan has a handful).
 */
function usePrefetchWorkouts(today: Today | undefined) {
  const queryClient = useQueryClient();
  const planId = today?.plan_id;
  const todays = today?.workouts.map((w) => w.workout_id).join(",") ?? "";
  useEffect(() => {
    if (!planId) return;
    const first = todays ? todays.split(",") : [];
    void (async () => {
      await prefetchPrepared(planId, first);
      const plan = await queryClient.fetchQuery(planQuery(planId)).catch(() => null);
      const others = (plan?.document.workouts ?? [])
        .map((w) => w.id)
        .filter((id) => !first.includes(id));
      await prefetchPrepared(planId, others);
    })();
  }, [queryClient, planId, todays]);
}

export function TodayScreen() {
  const { t } = useTranslation();
  const today = useQuery(todayQuery);
  const activeLocal = useLocalWorkout();
  usePrefetchWorkouts(today.data);

  if (today.isPending) {
    return (
      <Page title={t("nav.today")} tools={<SettingsLink />} loading />
    );
  }
  if (today.isError) {
    return (
      <Page title={t("nav.today")} tools={<SettingsLink />}>
        <ErrorState body={t("errors.network")} onRetry={() => void today.refetch()} />
      </Page>
    );
  }
  const planId = today.data.plan_id;
  const active = today.data.active_session_id ?? activeLocal;
  if (!planId) return <NoPlan active={active} />;
  if (today.data.workouts.length === 0) return <RestDay planId={planId} active={active} />;
  return <PlannedToday today={today.data} planId={planId} active={active} />;
}
