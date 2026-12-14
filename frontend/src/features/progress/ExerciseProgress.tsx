// One exercise's progress (spec §9.7, mockup phone-core-screens.html "Progress"): the latest
// value as a headline with a sentence comparing it to about 8 weeks earlier, a measure switch,
// the chart, and every session set by set.
//
// Review Focus 5: a set without weight (bodyweight, or weight 0) has no kilograms, so such an
// exercise is measured in reps, time or distance and never shows "0 kg"; no history shows
// "No sessions yet"; comparisons are differences, never ratios, so nothing divides by zero.
import { useQuery } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { type ExerciseProgress as Progress, exerciseProgressQuery, meQuery } from "../../api/queries";
import { calendarDay, formatChartDate } from "../../components/charts/dates";
import { type ChartPoint, LineChart } from "../../components/charts/LineChart";
import { ErrorState } from "../../components/ErrorState";
import { toDisplay, type Units } from "../../lib/units";
import { formatSet } from "../workout/format";

type Point = Progress["points"][number];
type Measure = "heaviest" | "e1rm" | "volume" | "reps" | "time" | "distance";

const WEIGHTED: Measure[] = ["heaviest", "e1rm", "volume"];
const COMPARE_DAYS = 56; // "compared with 8 weeks earlier"
const RECENT_SESSIONS = 5; // the set history starts with these; the rest on request

/** A point's value for a measure, in the unit shown; null when it does not apply. */
function valueOf(point: Point, measure: Measure, units: Units): number | null {
  const kg = (value: string | null) => (value !== null && Number(value) > 0 ? toDisplay(value, units) : null);
  switch (measure) {
    case "heaviest":
      return kg(point.heaviest_kg);
    case "e1rm":
      return kg(point.e1rm_kg);
    case "volume":
      return kg(point.volume_kg);
    case "reps":
      return point.best_reps;
    case "time":
      return point.best_time_s;
    case "distance":
      return point.best_distance_m;
  }
}

/**
 * The measures worth a switch: heaviest, estimated max and total when any set had weight;
 * otherwise reps, time or distance, whichever was logged (the exercise's own measure first).
 */
export function measuresFor(points: Point[], exerciseMeasure: string): Measure[] {
  const logged = (m: Measure) => points.some((p) => valueOf(p, m, "kg") !== null);
  if (logged("heaviest")) return WEIGHTED;
  const preferred: Measure[] =
    exerciseMeasure === "time" || exerciseMeasure === "intervals"
      ? ["time", "reps", "distance"]
      : exerciseMeasure === "distance"
        ? ["distance", "time", "reps"]
        : ["reps", "time", "distance"];
  return preferred.filter(logged);
}

function unitOf(t: TFunction, measure: Measure, units: Units): string {
  if (WEIGHTED.includes(measure)) return units;
  if (measure === "reps") return t("progress.unit_reps");
  return measure === "time" ? t("progress.unit_seconds") : t("progress.unit_metres");
}

function formatterFor(t: TFunction, measure: Measure, units: Units, locale: string) {
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 3 });
  return (value: number): string => {
    if (WEIGHTED.includes(measure)) return `${number.format(value)} ${units}`;
    if (measure === "reps") return t("figures.reps", { count: value });
    const n = number.format(value);
    return measure === "time" ? t("figures.seconds", { n }) : t("figures.metres", { n });
  };
}

/** "10 kg more than in September": the latest value against the newest one ≥ 8 weeks older. */
function comparison(
  t: TFunction,
  points: ChartPoint[],
  format: (value: number) => string,
  locale: string,
): string | null {
  const latest = points.at(-1);
  if (!latest || points.length < 2) return null;
  const cutoff = latest.x.getTime() - COMPARE_DAYS * 86_400_000;
  // A shorter history compares with its first session.
  const before = points.filter((p) => p.x.getTime() <= cutoff).at(-1) ?? points[0]!;
  const difference = Math.round((latest.y - before.y) * 1000) / 1000;

  const sameYear = before.x.getUTCFullYear() === latest.x.getUTCFullYear();
  const sameMonth = sameYear && before.x.getUTCMonth() === latest.x.getUTCMonth();
  const when = sameMonth
    ? formatChartDate(before.x, locale)
    : new Intl.DateTimeFormat(locale, {
        month: "long",
        year: sameYear ? undefined : "numeric",
        timeZone: "UTC",
      }).format(before.x);
  const amount = format(Math.abs(difference));
  if (difference === 0) return t(sameMonth ? "progress.same_on" : "progress.same_in", { when });
  if (difference > 0) return t(sameMonth ? "progress.more_on" : "progress.more_in", { amount, when });
  return t(sameMonth ? "progress.less_on" : "progress.less_in", { amount, when });
}

interface ExerciseProgressProps {
  slug: string;
  /** The exercise's name, for the chart's title. */
  name: string;
}

export function ExerciseProgress({ slug, name }: ExerciseProgressProps) {
  const { t } = useTranslation();
  const progress = useQuery(exerciseProgressQuery(slug));

  if (progress.isError) {
    return <ErrorState body={t("errors.network")} onRetry={() => void progress.refetch()} />;
  }
  if (!progress.data) return <div className="progress" aria-busy="true" />;
  return <ProgressView data={progress.data} name={name} />;
}

function ProgressView({ data, name }: { data: Progress; name: string }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const units: Units = useQuery(meQuery).data?.settings.units === "lb" ? "lb" : "kg";

  const sides = data.unilateral
    ? (["left", "right"] as const).filter((s) => data.points.some((p) => p.side === s))
    : [];
  const [chosenSide, setSide] = useState<"left" | "right" | null>(null);
  const side = chosenSide ?? sides[0] ?? null;
  const points = side ? data.points.filter((p) => p.side === side) : data.points;

  const measures = measuresFor(points, data.measure);
  const [chosen, setChosen] = useState<Measure | null>(null);
  const measure = chosen && measures.includes(chosen) ? chosen : (measures[0] ?? null);

  const format = measure ? formatterFor(t, measure, units, locale) : String;
  const series: ChartPoint[] = measure
    ? points.flatMap((p) => {
        const y = valueOf(p, measure, units);
        return y === null
          ? []
          : [{ x: calendarDay(p.date), y, record: (p.records as string[]).includes(measure) }];
      })
    : [];
  const latest = series.at(-1);
  const sentence = measure ? comparison(t, series, format, locale) : null;
  const measureName = measure ? t(`progress.measure.${measure}`) : "";
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 3 });

  return (
    <div className="progress">
      {latest && measure && (
        <div className="progress__head">
          <p className="progress__figure">
            <b className="num">{number.format(latest.y)}</b>
            <span>{unitOf(t, measure, units)}</span>
          </p>
          <p className="progress__say">{sentence ?? t("progress.first_session")}</p>
        </div>
      )}

      {series.length > 0 && (
        <div className="progress__switches">
          <div className="switch-group" role="group" aria-label={t("progress.measure_label")}>
            {measures.map((m) => (
              <button key={m} type="button" aria-pressed={m === measure} onClick={() => setChosen(m)}>
                {t(`progress.measure.${m}`)}
              </button>
            ))}
          </div>
          {sides.length > 1 && (
            <div className="switch-group" role="group" aria-label={t("progress.side_label")}>
              {sides.map((s) => (
                <button key={s} type="button" aria-pressed={s === side} onClick={() => setSide(s)}>
                  {t(s === "left" ? "progress.left" : "progress.right")}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      <LineChart
        title={t("progress.chart_title", { name, measure: measureName })}
        points={series}
        yLabel={
          measure ? t("progress.y_label", { measure: measureName, unit: unitOf(t, measure, units) }) : ""
        }
        format={format}
      />

      {data.sessions.length > 0 && <SetHistory sessions={data.sessions} units={units} />}
    </div>
  );
}

/**
 * Every session, newest first, with each working set as done (and its pain score, if any).
 * The newest few show first; the whole history is one button away.
 */
function SetHistory({ sessions, units }: { sessions: Progress["sessions"]; units: Units }) {
  const { t, i18n } = useTranslation();
  const [all, setAll] = useState(false);
  const newestFirst = [...sessions].reverse();
  const shown = all ? newestFirst : newestFirst.slice(0, RECENT_SESSIONS);
  return (
    <section className="set-history" aria-labelledby="set-history-heading">
      <h2 id="set-history-heading" className="section-title">
        {t("progress.history_heading")}
      </h2>
      {shown.map((session) => (
        <section key={session.session_id} className="set-history__session">
          <h3 className="set-history__date">
            {formatChartDate(calendarDay(session.date), i18n.language)}
          </h3>
          <ol className="set-history__sets">
            {session.sets.map((set) => (
              // Left and right of one set share its number (set_index), as logged.
              <li key={`${set.set_index}-${set.side ?? ""}`}>
                <span className="mute">
                  {set.side
                    ? t("workout.with_side", {
                        set: t("progress.set_number", { n: set.set_index + 1 }),
                        side: t(set.side === "right" ? "workout.side_right" : "workout.side_left"),
                      })
                    : t("progress.set_number", { n: set.set_index + 1 })}
                </span>
                <span className="num">
                  {formatSet(
                    t,
                    {
                      kg: set.weight_kg,
                      reps: set.reps,
                      duration_s: set.duration_s,
                      distance_m: set.distance_m,
                    },
                    units,
                    i18n.language,
                  )}
                </span>
                {set.pain !== null && (
                  <span className="mute">{t("progress.pain", { n: set.pain })}</span>
                )}
              </li>
            ))}
          </ol>
        </section>
      ))}
      {shown.length < newestFirst.length && (
        <button type="button" className="chart__toggle" onClick={() => setAll(true)}>
          {t("progress.show_all", { count: newestFirst.length })}
        </button>
      )}
    </section>
  );
}
