// Time (spec §6, pictures progress-time-* and first-weeks-1-time-phone): each workout's length
// against the plan, then what is usual: per workout, between two sets and per section.
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { type TimeAnswer, timeQuery } from "../../api/progress";
import type { components } from "../../api/schema";
import { calendarDay, formatDayMonth, notThisYear } from "../../components/charts/dates";
import { Columns } from "../../components/charts/Columns";
import { HorizontalBars } from "../../components/charts/HorizontalBars";
import { WIDE } from "../../components/Dialog";
import { Segmented } from "../../components/Segmented";
import { shortLabel } from "../../components/Wall";
import { formatClock } from "../../lib/time";
import { useMediaQuery } from "../../lib/useMediaQuery";
import { useDeletedWorkouts } from "./PastWorkoutSheet";
import { Answer, DataTable, Headline, Nothing, rowName, Section, ShowAll, useInPeriod } from "./parts";
import type { ViewProps } from "./search";

type Schemas = components["schemas"];

/** Workouts before the view says anything (first-weeks-1-time). */
const OPENS_AT = 3;
/** So many of the newest are drawn on a phone and on a computer. */
const DRAWN = { phone: 12, computer: 60 };
/** The steps of an axis in minutes. */
const MINUTE_STEPS = [5, 10, 15, 30, 60, 120, 240];
/** More choices than this scroll sideways. */
const FILTERS_IN_A_ROW = 6;

const minutesOf = (seconds: number) => Math.round(seconds / 60);

export function TimeView({ period }: ViewProps) {
  const [picked, setPicked] = useState("");
  const all = useQuery(timeQuery(period));
  // A name the period no longer has counts as All.
  const workout = all.data?.usual.some((row) => row.workout_name === picked) ? picked : undefined;
  const chosen = useQuery(timeQuery(period, workout));
  return <Answer query={chosen}>{(data) => <Times data={data} onPick={setPicked} />}</Answer>;
}

function Times({ data, onPick }: { data: TimeAnswer; onPick: (workout: string) => void }) {
  const { t } = useTranslation();
  const wide = useMediaQuery(WIDE);
  const inPeriod = useInPeriod(data.period);
  if (data.total < OPENS_AT) {
    return <Headline title={t("progress.time_early")}>{t("progress.time_early_say")}</Headline>;
  }
  const [first] = data.usual;
  if (!first) {
    return <Nothing title={t("progress.no_times", { when: inPeriod })} action={<ShowAll />} />;
  }
  const usual = data.usual.find((row) => row.workout_name === data.workout) ?? first;
  const title = data.predicted
    ? t("progress.within_plan", { within: data.within, count: data.predicted })
    : t("progress.usually_takes", { name: usual.workout_name, n: minutesOf(usual.actual_s) });
  return (
    <>
      <Headline title={title}>{t(data.predicted ? "progress.column_and_line" : "progress.column_each")}</Headline>
      {wide && data.usual.length > 1 && (
        <div className="time-filter">
          <Segmented
            label={t("progress.col_workout")}
            scroll={data.usual.length >= FILTERS_IN_A_ROW}
            value={data.workout ?? ""}
            options={[
              { value: "", label: t("progress.period.all") },
              ...data.usual.map((row) => ({ value: row.workout_name, label: row.workout_name })),
            ]}
            onChange={onPick}
          />
        </div>
      )}
      <Lengths workouts={data.workouts} />
      <div className="progress-thirds">
        <UsualLengths rows={data.usual} />
        {data.gaps.length > 0 && <Gaps gaps={data.gaps} />}
        <Minutes sections={data.sections} />
      </div>
    </>
  );
}

function Lengths({ workouts }: { workouts: Schemas["TimedWorkout"][] }) {
  const { t, i18n } = useTranslation();
  const deleted = useDeletedWorkouts();
  const drawn = useMediaQuery(WIDE) ? DRAWN.computer : DRAWN.phone;
  const kept = workouts.filter((workout) => !deleted.has(workout.session_id));
  const number = new Intl.NumberFormat(i18n.language);
  const items = kept.slice(-drawn).map((workout) => {
    const day = calendarDay(workout.day);
    const name = t("progress.workout_title", {
      name: workout.workout_name,
      date: formatDayMonth(day, i18n.language, notThisYear(day)),
    });
    const value = minutesOf(workout.actual_s);
    const target = workout.predicted_s === null ? undefined : minutesOf(workout.predicted_s);
    return {
      label: shortLabel(workout.workout_name),
      name,
      value,
      target,
      detail:
        target === undefined
          ? t("progress.took", { name, n: value })
          : t("progress.took_planned", { name, n: value, plan: target }),
    };
  });
  return (
    <div className="time-chart">
      <Columns
        title={t("progress.length_chart")}
        items={items}
        format={number.format}
        heads={[t("progress.col_workout"), t("progress.col_minutes")]}
        steps={MINUTE_STEPS}
      />
      {kept.length > drawn && (
        <p className="time-chart__note">
          {t("progress.newest_workouts", { shown: drawn, count: kept.length })}
        </p>
      )}
    </div>
  );
}

function UsualLengths({ rows }: { rows: Schemas["UsualLength"][] }) {
  const { t } = useTranslation();
  const planned = rows.some((row) => row.predicted_s !== null);
  const min = (seconds: number) => t("figures.minutes", { count: minutesOf(seconds) });
  const title = t("progress.usual_length");
  return (
    <Section title={title}>
      <div className="progress-names">
        <DataTable
          title={title}
          columns={[
            t("progress.col_workout"),
            ...(planned ? [t("chart.plan")] : []),
            t("progress.col_real"),
          ]}
          rows={rows.map((row) => [
            row.workout_name,
            ...(planned ? [row.predicted_s === null ? "" : min(row.predicted_s)] : []),
            min(row.actual_s),
          ])}
        />
      </div>
    </Section>
  );
}

function Gaps({ gaps }: { gaps: Schemas["SetGap"][] }) {
  const { t } = useTranslation();
  const title = t("progress.between_sets");
  return (
    <Section title={title}>
      <div className="progress-names">
        <DataTable
          title={title}
          columns={[t("progress.col_lift"), t("progress.col_usual")]}
          rows={gaps.map((gap) => [rowName(gap), formatClock(gap.seconds)])}
        />
      </div>
    </Section>
  );
}

/** Sections can overlap, so they are never added up or called parts of the workout. */
function Minutes({ sections }: { sections: Schemas["SectionTime"][] }) {
  const { t } = useTranslation();
  // "Other sets" alone says nothing.
  if (sections.every((section) => section.name === null)) return null;
  const title = t("progress.minutes_go");
  return (
    <Section title={title}>
      <HorizontalBars
        title={title}
        items={sections.map(({ name, seconds }) => ({
          label: name ?? t("progress.other_sets"),
          value: seconds / 60,
        }))}
        format={(value) =>
          value < 0.5 ? t("progress.under_minute") : t("figures.minutes", { count: Math.round(value) })
        }
      />
    </Section>
  );
}
