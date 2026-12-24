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
import { Answer, DataTable, Headline, isOffline, Nothing, rowName, Section, ShowAll, useInPeriod } from "./parts";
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
  const { t, i18n } = useTranslation();
  const wide = useMediaQuery(WIDE);
  const [picked, setPicked] = useState("");
  const all = useQuery(timeQuery(period));
  const rows = all.data && all.data.total >= OPENS_AT ? byName(all.data.usual, i18n.language) : [];
  const names = rows.map((row) => row.workout_name);
  // A pick counts only where its control is shown, and only for a name the period has.
  const filtered = wide && names.length > 1;
  // The id comes from the latest answer, so a deleted workout is followed by the name's next one.
  const row = filtered ? rows.find((row) => row.workout_name === picked) : undefined;
  const workout = row?.workout_name;
  // Whether a new period has the picked name is known once its own answer is here; until then
  // the old one stands.
  const chosen = useQuery({
    ...timeQuery(period, row && { name: row.workout_name, like: row.session_id }),
    // Without signal it never comes: ask all the same, so that offline is said.
    enabled: workout === undefined || !all.isPlaceholderData || all.fetchStatus === "paused",
  });
  // Not above an error or the offline words: there it would be a gap with nothing to wait for.
  const loading = !chosen.data && chosen.isPending && !isOffline(chosen);
  const lead = loading ? all.data : chosen.data;
  // Always these three places, so the filter stays, with its focus, whatever the other two hold.
  return (
    <>
      {/* While a picked workout loads, the headline before it holds its room, unseen. */}
      {lead && (
        <div style={loading ? { visibility: "hidden" } : undefined}>
          <Lead data={lead} />
        </div>
      )}
      {filtered && (
        <div className="time-filter">
          <Segmented
            label={t("progress.col_workout")}
            scroll={names.length >= FILTERS_IN_A_ROW}
            value={workout ?? ""}
            options={[
              { value: "", label: t("progress.period.all") },
              ...names.map((name) => ({ value: name, label: name })),
            ]}
            onChange={setPicked}
          />
        </div>
      )}
      <Answer query={chosen}>{(data) => <Figures data={data} />}</Answer>
    </>
  );
}

/** "Day A, Day B, Day C", and "Day 2" before "Day 10". */
function byName(rows: Schemas["UsualLength"][], locale: string): Schemas["UsualLength"][] {
  const names = new Intl.Collator(locale, { numeric: true });
  return [...rows].sort((a, b) => names.compare(a.workout_name, b.workout_name));
}

/** The headline, or in its place why there is nothing to show. */
function Lead({ data }: { data: TimeAnswer }) {
  const { t } = useTranslation();
  const inPeriod = useInPeriod(data.period);
  if (data.total < OPENS_AT) {
    return <Headline title={t("progress.time_early")}>{t("progress.time_early_say")}</Headline>;
  }
  // The server lists the most done first: without a filter, that one is named.
  const [first] = data.usual;
  if (!first) {
    return <Nothing title={t("progress.no_times", { when: inPeriod })} action={<ShowAll />} />;
  }
  const usual = data.usual.find((row) => row.workout_name === data.workout) ?? first;
  const title = data.predicted
    ? t("progress.within_plan", { within: data.within, count: data.predicted })
    : t("progress.usually_takes", { name: usual.workout_name, n: minutesOf(usual.actual_s) });
  return <Headline title={title}>{t(data.predicted ? "progress.column_and_line" : "progress.column_each")}</Headline>;
}

function Figures({ data }: { data: TimeAnswer }) {
  const { i18n } = useTranslation();
  if (data.total < OPENS_AT || data.usual.length === 0) return null;
  return (
    <>
      <Lengths workouts={data.workouts} />
      <div className="progress-thirds">
        <UsualLengths rows={byName(data.usual, i18n.language)} />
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
  const planned = items.some((item) => item.target !== undefined);
  return (
    <div className="time-chart">
      <Columns
        title={t(planned ? "progress.length_chart" : "progress.length_chart_unplanned")}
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
