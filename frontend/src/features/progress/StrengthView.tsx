// Strength (spec §6, pictures progress-strength-* and first-weeks-*-strength-*). For all lifts:
// how much stronger, one line, what improved most and the summary lift's figures. Before there is
// a percent: first against now. A chosen lift has a view of its own (LiftStrength).
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

import { type PeriodKey, type Strength, strengthQuery, wallQuery } from "../../api/progress";
import { meQuery } from "../../api/queries";
import { buttonClass } from "../../components/Button";
import { calendarDay, formatDayMonth } from "../../components/charts/dates";
import { LineChart } from "../../components/charts/LineChart";
import { useMediaQuery } from "../../lib/useMediaQuery";
import type { Units } from "../../lib/units";
import { slugWords } from "../plan/format";
import { changeWords, fullSet, setValues, shortDay, shortSet } from "./format";
import { LiftStrength, SummarySections } from "./LiftStrength";
import { Answer, DataTable, Headline, Nothing, Section, ShowAll, useInPeriod } from "./parts";
import { WORKSPACE } from "./ProgressFrame";
import type { ViewProps } from "./search";

export function StrengthView({ period, lift }: ViewProps) {
  return lift ? (
    <LiftStrength key={lift} slug={lift} period={period} />
  ) : (
    <AllLifts period={period} />
  );
}

function AllLifts({ period }: { period: PeriodKey }) {
  const units: Units = useQuery(meQuery).data?.settings.units === "lb" ? "lb" : "kg";
  return (
    <Answer query={useQuery(strengthQuery(period))}>
      {(data) => <Overall data={data} units={units} />}
    </Answer>
  );
}

function Overall({ data, units }: { data: Strength; units: Units }) {
  const { t } = useTranslation();
  const inPeriod = useInPeriod(data.period);
  if (data.workouts === 0) {
    return (
      <Nothing
        title={t("progress.nothing_yet")}
        action={
          <Link to="/" className={buttonClass("secondary")}>
            {t("progress.to_today")}
          </Link>
        }
      />
    );
  }
  if (data.lifts.length === 0) {
    return <Nothing title={t("progress.no_workouts", { when: inPeriod })} action={<ShowAll />} />;
  }
  if (data.line.percent !== null) return <Line data={data} percent={data.line.percent} units={units} />;
  if (data.first_latest.every((lift) => lift.sessions < 2)) return <ToBeat data={data} units={units} />;
  return <FirstAndNow data={data} units={units} />;
}

/** The percent and its line, and the sections under it. */
function Line({ data, percent, units }: { data: Strength; percent: number; units: Units }) {
  const { t, i18n } = useTranslation();
  const wide = useMediaQuery(WORKSPACE);
  const locale = i18n.language;
  const whole = Math.round(percent);
  const lifts = data.line.lifts.length;
  const points = data.line.points.map((point) => {
    const day = calendarDay(point.week);
    return {
      x: day,
      y: point.percent,
      label: t("progress.week_of", { day: formatDayMonth(day, locale) }),
    };
  });
  const since = data.since === null ? "" : shortDay(data.since, locale);
  return (
    <>
      <Headline
        title={
          whole === 0
            ? t("progress.level")
            : t(whole > 0 ? "progress.stronger" : "progress.down", { percent: Math.abs(whole) })
        }
      >
        {t(`progress.average.${lifts as 1 | 2 | 3 | 4}`, { date: since })}
      </Headline>
      <LineChart
        title={t("progress.line_title")}
        points={points}
        format={(y) => {
          const n = Math.round(y);
          return n < 0 ? `${t("progress.minus", { amount: -n })}%` : `${n + 0}%`;
        }}
        zero
        height={wide ? 298 : undefined}
      />
      <SummarySections data={data} units={units} improved={<MostImproved data={data} />} />
    </>
  );
}

/** Each lift that went up, with a small line as long as its percent. */
function MostImproved({ data }: { data: Strength }) {
  const { t, i18n } = useTranslation();
  const wide = useMediaQuery(WORKSPACE);
  if (data.improved.length === 0) return null;
  const most = Math.max(...data.improved.map((lift) => lift.percent));
  // Whole percents; under one, one decimal, so that a lift that went up never reads "+0%".
  const number = (percent: number) =>
    new Intl.NumberFormat(i18n.language, { maximumFractionDigits: percent < 1 ? 1 : 0 }).format(percent);
  return (
    <Section title={t("progress.most_improved")} note={t("progress.first_to_latest")}>
      <ul className="improved">
        {data.improved.map((lift) => (
          <li key={lift.slug}>
            <span className="improved__name">{lift.name ?? slugWords(lift.slug)}</span>
            <Dots share={lift.percent / most} width={wide ? 150 : 120} />
            <span className="improved__percent">+{number(lift.percent)}%</span>
          </li>
        ))}
      </ul>
    </Section>
  );
}

/** An open dot where it started, a line, a filled dot where it is. Decoration. */
function Dots({ share, width }: { share: number; width: number }) {
  const end = 6 + share * (width - 14);
  return (
    <svg className="improved__line" width={width} height="14" viewBox={`0 0 ${width} 14`} aria-hidden="true">
      <line x1="6" x2={end} y1="7" y2="7" />
      <circle className="improved__from" cx="6" cy="7" r="4" />
      <circle className="improved__to" cx={end} cy="7" r="5" />
    </svg>
  );
}

/** One workout of each lift: nothing to compare yet. */
function ToBeat({ data, units }: { data: Strength; units: Units }) {
  const { t, i18n } = useTranslation();
  return (
    <>
      <Headline title={t("progress.to_beat")}>{t("progress.to_beat_say")}</Headline>
      <DataTable
        title={t("progress.to_beat_table")}
        columns={[t("progress.col_lift"), t("progress.col_best")]}
        rows={data.lifts.map((lift) => [
          lift.name ?? slugWords(lift.slug),
          fullSet(t, lift.best, units, i18n.language),
        ])}
      />
    </>
  );
}

/**
 * Whether the period holds the first workout: it then has a stack for every workout there is.
 * Undefined until that is known.
 */
function useFromTheStart(data: Strength): boolean | undefined {
  const all = data.period === "all";
  const wall = useQuery({ ...wallQuery(data.period), enabled: !all });
  if (all) return true;
  // The answer of the period before stays while the next one loads: it says nothing about this.
  if (wall.data?.period !== data.period) return undefined;
  return wall.data.stacks.length >= data.workouts;
}

/** Before the percent: the first and the latest best set of each lift done twice or more. */
function FirstAndNow({ data, units }: { data: Strength; units: Units }) {
  const { t, i18n } = useTranslation();
  const wide = useMediaQuery(WORKSPACE);
  const locale = i18n.language;
  const fromTheStart = useFromTheStart(data);
  const rows = data.first_latest.filter((lift) => lift.sessions > 1);
  // Without a lift with weight there will never be a line, so none is promised.
  const say =
    data.line.lifts.length === 0
      ? t("progress.no_line")
      : `${t("progress.line_starts")} ${t("progress.missing", { count: data.line.sessions_missing })}`;
  const name = (lift: Strength["first_latest"][number]) => lift.name ?? slugWords(lift.slug);

  return (
    <>
      <Headline
        title={
          // Until it is known, the date is true either way.
          fromTheStart || data.since === null
            ? t("progress.since_first")
            : t("progress.since", { date: shortDay(data.since, locale) })
        }
      >
        {say}
      </Headline>
      <DataTable
        title={t("progress.first_now_table")}
        quiet={!wide}
        columns={[
          t("progress.col_lift"),
          t("progress.col_first"),
          t("progress.col_now"),
          ...(wide ? [t("progress.col_change")] : []),
        ]}
        rows={rows.map((lift) =>
          wide
            ? [
                name(lift),
                fullSet(t, lift.first, units, locale),
                fullSet(t, lift.now, units, locale),
                changeWords(t, lift.first, lift.now, units, locale),
              ]
            : [
                name(lift),
                <span key="first" className="progress-table__before">
                  {shortSet(t, setValues(lift.first), units, locale)}
                </span>,
                <b key="now">{shortSet(t, setValues(lift.now), units, locale)}</b>,
              ],
        )}
      />
    </>
  );
}
