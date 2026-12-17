// /progress, the stage 1 version (spec §9.7; the full dashboard is stage 4): workouts done
// against planned for up to 8 weeks, the latest workouts (each can be deleted), and every exercise trained with its latest value,
// each opening its own chart.
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import {
  deleteSession,
  meQuery,
  type Overview,
  overviewQuery,
  type TrainedExercise,
  trainedExercisesQuery,
} from "../../api/queries";
import { Button } from "../../components/Button";
import { calendarDay, formatAxisDate } from "../../components/charts/dates";
import { ConfirmDelete, DeletedNote } from "../../components/ConfirmDelete";
import { EmptyState } from "../../components/EmptyState";
import { ErrorState } from "../../components/ErrorState";
import { roundedMinutes } from "../../lib/time";
import type { Units } from "../../lib/units";
import { Page } from "../placeholders/Page";
import { slugWords } from "../plan/format";
import { formatWeight } from "../workout/format";

const WEEKS = 8;

export function ProgressScreen() {
  const { t } = useTranslation();
  return (
    <Page title={t("nav.progress")}>
      <div className="progress-overview">
        <div className="progress-overview__workouts">
          <WeeklyWorkouts />
          <RecentWorkouts />
        </div>
        <TrainedList />
      </div>
    </Page>
  );
}

/** Done against planned per week, as a table whose cells are drawn as bars. */
function WeeklyWorkouts() {
  const { t, i18n } = useTranslation();
  const overview = useQuery(overviewQuery(WEEKS));
  // The server leaves out the weeks before the first workout; with none yet, there is nothing
  // to compare, so one line says what will be here.
  const none = overview.data?.recent_sessions.length === 0;
  const weeks = none ? [] : (overview.data?.weeks ?? []);
  // The longest bar is the biggest number in the table; at least 1, so no division by zero.
  const most = Math.max(1, ...weeks.flatMap((w) => [w.done, w.planned]));

  return (
    <section className="weeks" aria-labelledby="weeks-heading" aria-busy={overview.isPending}>
      <h2 id="weeks-heading" className="section-title">
        {t("progress.workouts_heading")}
      </h2>
      {overview.isError && <ErrorState body={t("errors.network")} onRetry={() => void overview.refetch()} />}
      {none && <p className="mute">{t("progress.no_weeks_body")}</p>}
      {weeks.length > 0 && (
        <table className="weeks__table">
          <caption className="visually-hidden">{t("progress.workouts_caption")}</caption>
          <thead className="visually-hidden">
            <tr>
              <th scope="col">{t("progress.week")}</th>
              <th scope="col">{t("progress.done")}</th>
            </tr>
          </thead>
          <tbody>
            {weeks.map((week) => (
              <tr key={week.week_start}>
                <th scope="row" className="weeks__label">
                  {t("progress.week_of", { date: formatAxisDate(calendarDay(week.week_start), i18n.language) })}
                </th>
                <td className="weeks__cell">
                  <span className="weeks__track" aria-hidden="true">
                    {week.planned > 0 && (
                      <span className="weeks__planned" style={{ width: `${(week.planned / most) * 100}%` }} />
                    )}
                    {week.done > 0 && (
                      <span className="weeks__done" style={{ width: `${(week.done / most) * 100}%` }} />
                    )}
                  </span>
                  <span className="num">
                    {week.planned > 0
                      ? t("progress.done_of", { done: week.done, planned: week.planned })
                      : t("progress.done_count", { done: week.done })}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

type RecentWorkout = Overview["recent_sessions"][number];

/** The latest finished workouts, each with a way to delete it (a test one, say). */
function RecentWorkouts() {
  const { t, i18n } = useTranslation();
  const overview = useQuery(overviewQuery(WEEKS));
  const [asking, setAsking] = useState<RecentWorkout | null>(null);
  const [deleted, setDeleted] = useState<RecentWorkout | null>(null);
  const recent = overview.data?.recent_sessions ?? [];
  const label = (workout: RecentWorkout) => ({
    name: workout.workout_name,
    date: formatAxisDate(calendarDay(workout.date), i18n.language),
  });

  if (recent.length === 0 && !deleted && !asking) return null;
  return (
    <section className="trained" aria-labelledby="recent-heading">
      <h2 id="recent-heading" className="section-title">
        {t("progress.recent_heading")}
      </h2>
      {deleted && <DeletedNote key={deleted.id} name={deleted.workout_name} />}
      <ul className="trained__list">
        {recent.map((workout) => (
          <li key={workout.id} className="recent__row">
            <span>
              <b>{workout.workout_name}</b>
              <small className="mute num">
                {workout.duration_s === null
                  ? label(workout).date
                  : t("progress.date_and_time", {
                      date: label(workout).date,
                      minutes: roundedMinutes(workout.duration_s),
                    })}
              </small>
            </span>
            <Button
              variant="danger"
              aria-label={t("progress.delete_named", label(workout))}
              onClick={() => {
                setDeleted(null);
                setAsking(workout);
              }}
            >
              {t("delete.button")}
            </Button>
          </li>
        ))}
      </ul>
      {asking && (
        <ConfirmDelete
          question={t("progress.delete_question", label(asking))}
          body={t("progress.delete_body")}
          confirmLabel={t("progress.delete_confirm")}
          remove={() => deleteSession(asking.id)}
          onClose={() => setAsking(null)}
          onDeleted={() => {
            setDeleted(asking);
            setAsking(null);
          }}
        />
      )}
    </section>
  );
}

/** The latest value in words: "62.5 kg", "15 reps", "40 s", "250 m" (never "0 kg"). */
function latestValue(t: TFunction, exercise: TrainedExercise, units: Units, locale: string): string {
  const point = exercise.latest;
  if (point.heaviest_kg !== null && Number(point.heaviest_kg) > 0) {
    return formatWeight(point.heaviest_kg, units, locale);
  }
  if (point.best_reps !== null) return t("figures.reps", { count: point.best_reps });
  if (point.best_time_s !== null) return t("figures.seconds", { n: point.best_time_s });
  if (point.best_distance_m !== null) return t("figures.metres", { n: point.best_distance_m });
  return "";
}

function TrainedList() {
  const { t, i18n } = useTranslation();
  const trained = useQuery(trainedExercisesQuery);
  const units: Units = useQuery(meQuery).data?.settings.units === "lb" ? "lb" : "kg";
  const library = (
    <Link to="/exercises" className="settings__link">
      {t("progress.library_link")}
    </Link>
  );

  return (
    <section className="trained" aria-labelledby="trained-heading" aria-busy={trained.isPending}>
      <h2 id="trained-heading" className="section-title">
        {t("progress.exercises_heading")}
      </h2>
      {trained.isError && <ErrorState body={t("errors.network")} onRetry={() => void trained.refetch()} />}
      {trained.data?.length === 0 && (
        <EmptyState title={t("chart.empty")} body={t("progress.no_exercises_body")} action={library} />
      )}
      {trained.data && trained.data.length > 0 && (
        <>
          <ul className="trained__list">
            {trained.data.map((exercise) => (
              <li key={exercise.slug}>
                <Link to="/exercises/$slug" params={{ slug: exercise.slug }} className="trained__link">
                  <span>
                    <b>{exercise.name ?? slugWords(exercise.slug)}</b>
                    <small className="mute">
                      {t("progress.trained_on", {
                        date: formatAxisDate(calendarDay(exercise.latest.date), i18n.language),
                      })}
                    </small>
                  </span>
                  <span className="num">{latestValue(t, exercise, units, i18n.language)}</span>
                </Link>
              </li>
            ))}
          </ul>
          {library}
        </>
      )}
    </section>
  );
}
