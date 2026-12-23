// One lift in Strength (pictures progress-strength-lift-*): where its heaviest set went, its line
// by estimated max, heaviest or total, the next plate, the best weight for each rep count and the
// recent sessions. The last two also stand under All lifts, for its summary lift. A lift without
// weight is measured in reps, seconds or metres, and never shows "0 kg".
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";

import { ApiErrorClass } from "../../api/client";
import {
  type ExerciseProgress,
  exerciseProgressQuery,
  type PeriodKey,
  type Strength,
} from "../../api/progress";
import { exerciseQuery, meQuery } from "../../api/queries";
import { buttonClass } from "../../components/Button";
import { calendarDay } from "../../components/charts/dates";
import { type ChartPoint, LineChart } from "../../components/charts/LineChart";
import { Photo } from "../../components/Photo";
import { photoSrc } from "../../components/photoCrops";
import { Plate } from "../../components/Plate";
import { Segmented } from "../../components/Segmented";
import { useMediaQuery } from "../../lib/useMediaQuery";
import { toDisplay, type Units } from "../../lib/units";
import { slugWords } from "../plan/format";
import { formatPlateWeight } from "../workout/format";
import { bestSet } from "../workout/rewards";
import { shortDay, shortSet } from "./format";
import { formatterFor, type Measure, plainMeasures, valueOf, WEIGHTED } from "./measures";
import { Answer, DataTable, Headline, Nothing, Section, ShowAll, useInPeriod } from "./parts";
import { useLiftName, WORKSPACE } from "./ProgressFrame";

const RECENT_SESSIONS = 6;
/** A lift that is not there is not asked again; a dropped request is, as other queries do. */
const unlessMissing = (failed: number, error: Error) =>
  !(error instanceof ApiErrorClass && error.status === 404) && failed < 3;
/** The order of the switch; other lifts keep the order of `measuresFor`. */
const SWITCH: Measure[] = ["e1rm", "heaviest", "volume"];

function useMe() {
  const me = useQuery(meQuery).data;
  const units: Units = me?.settings.units === "lb" ? "lb" : "kg";
  return { units, pain: me?.health_consent === true };
}

export function LiftStrength({ slug, period }: { slug: string; period: PeriodKey }) {
  const { t } = useTranslation();
  const name = useLiftName(slug);
  const query = useQuery({ ...exerciseProgressQuery(slug, period), retry: unlessMissing });
  const allLifts = (
    <Link to="/progress" search={{ view: "strength", period }} className={buttonClass("secondary")}>
      {t("progress.all_lifts")}
    </Link>
  );
  return (
    <Answer query={query} gone={<Nothing title={t("progress.not_found")} action={allLifts} />}>
      {(data) =>
        data.sessions.length === 0 ? (
          <NotTrained slug={slug} name={name} period={data.period ?? period} allLifts={allLifts} />
        ) : (
          <Lift slug={slug} name={name} data={data} />
        )
      }
    </Answer>
  );
}

/** Nothing of this lift in the period: all of time says whether there is any at all. */
function NotTrained(props: { slug: string; name: string; period: PeriodKey; allLifts: ReactNode }) {
  const { slug, name, period, allLifts } = props;
  const { t } = useTranslation();
  const inPeriod = useInPeriod(period);
  const ever = useQuery({ ...exerciseProgressQuery(slug, "all"), retry: unlessMissing });
  return (
    <Answer query={ever}>
      {(all) =>
        period === "all" || all.sessions.length === 0 ? (
          <Nothing title={t("progress.never", { name })} action={allLifts} />
        ) : (
          <Nothing
            title={t("progress.not_trained", { name, when: inPeriod })}
            action={<ShowAll lift={slug} />}
          />
        )
      }
    </Answer>
  );
}

type SessionSets = ExerciseProgress["sessions"][number];

/**
 * One value a session, where it has one. Estimated max and heaviest are the server's (the weaker
 * side's for a one-sided lift). A total adds every set; reps, time and distance are the session's
 * best, as records count them.
 */
function series(data: ExerciseProgress, measure: Measure, units: Units): ChartPoint[] {
  return data.sessions.flatMap((session) => {
    const x = calendarDay(session.date);
    if (measure === "e1rm" || measure === "heaviest") {
      const kg = session[`${measure}_kg`];
      return kg === null ? [] : [{ x, y: toDisplay(kg, units), record: session.best }];
    }
    const values = data.points
      .filter((point) => point.session_id === session.session_id)
      .flatMap((point) => valueOf(point, measure, units) ?? []);
    if (values.length === 0) return [];
    if (measure !== "volume") return [{ x, y: Math.max(...values), record: session.record }];
    const total = values.reduce((sum, value) => sum + value, 0);
    return [{ x, y: Math.round(total * 1000) / 1000, record: false }];
  });
}

function Lift({ slug, name, data }: { slug: string; name: string; data: ExerciseProgress }) {
  const { t, i18n } = useTranslation();
  const { units } = useMe();
  const wide = useMediaQuery(WORKSPACE);
  const images = useQuery(exerciseQuery(slug)).data?.images ?? [];
  const locale = i18n.language;
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 3 });

  // Weighted: some set had weight and reps, so it has an estimated max (not weight and time).
  const weighted = data.points.some((point) => point.e1rm_kg !== null);
  // A figure without a value in the period is left out; with none there is no chart.
  const measures = (weighted ? SWITCH : plainMeasures(data.points, data.measure)).filter(
    (value) => series(data, value, units).length > 0,
  );
  const [chosen, setChosen] = useState<Measure | null>(null);
  const measure = chosen && measures.includes(chosen) ? chosen : measures[0];

  // The headline: the heaviest of the first session and of the latest (or the most reps, ...).
  const main = weighted ? "heaviest" : measures[0];
  const heaviest = main ? series(data, main, units) : [];
  const first = heaviest[0]?.y;
  const last = heaviest.at(-1)?.y;
  let title: ReactNode = name;
  if (main && first !== undefined && last !== undefined) {
    const to = formatterFor(t, main, units, locale)(last);
    const range =
      first === last ? to : t("progress.lift_range", { from: number.format(first), to });
    // The range stands in a span of its own, so the sentence is cut where it goes.
    const [before, after] = t("progress.lift_headline", { name, range: "\u0000" }).split("\u0000");
    title = (
      <>
        {before}
        <span className="progress-lead__figures">{range}</span>
        {after}
      </>
    );
  }
  const sessions = t("progress.sessions", { count: data.sessions.length });
  const counted =
    data.records_count > 0
      ? `${sessions}, ${t("progress.bests", { count: data.records_count })}`
      : sessions;

  const points = measure ? series(data, measure, units) : [];
  const label = (m: Measure) =>
    WEIGHTED.includes(m)
      ? t(`progress.switch.${m as "e1rm" | "heaviest" | "volume"}`)
      : t(`progress.measure.${m}`);

  return (
    <>
      <Headline
        title={title}
        aside={
          wide && (
            <Photo slug={slug} name={name} src={photoSrc(slug, images)} size={120} />
          )
        }
      >
        {t("progress.lift_since", { date: shortDay(data.sessions[0]!.date, locale), counted })}
      </Headline>
      {measure && measures.length > 1 && (
        <div className="progress-switch">
          <Segmented
            label={t("progress.measure_label")}
            value={measure}
            onChange={setChosen}
            options={measures.map((value) => ({ value, label: label(value) }))}
          />
        </div>
      )}
      {measure && (
        <LineChart
          title={t("progress.chart_title", { name, measure: t(`progress.measure.${measure}`) })}
          points={points}
          format={formatterFor(t, measure, units, locale)}
          formatAxis={number.format}
        />
      )}
      <Columns
        left={<NextPlate name={name} data={data} units={units} />}
        right={<RepBests data={data} units={units} />}
      />
      <Recent data={data} />
    </>
  );
}

/** Two sections side by side on a computer; one alone takes the left place. */
function Columns({ left, right }: { left: ReactNode; right: ReactNode }) {
  return (
    <div className="progress-cols">
      {left}
      {right}
    </div>
  );
}

/** The next plate of the whole history; a held lift has none (spec §5.3). */
function NextPlate({ name, data, units }: { name: string; data: ExerciseProgress; units: Units }) {
  const { t, i18n } = useTranslation();
  const { goal, pace_weeks } = data;
  if (!goal) return null;
  const weight = (value: string) => formatPlateWeight(Number(value), units, i18n.language);
  const number = new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 2 }).format(
    Number(goal.next),
  );
  return (
    <Section title={t("progress.next_plate")}>
      <div className="progress-plate">
        <Plate
          size={96}
          state="next"
          value={number}
          fraction={goal.fraction}
          label={t("plate.to_go_label", { name, weight: weight(goal.next), left: weight(goal.to_go) })}
        />
        <div>
          <p className="progress-plate__to-go">
            {t("progress.to_the", { left: weight(goal.to_go), next: number })}
          </p>
          {pace_weeks !== null && (
            <p className="progress-plate__pace">{t("progress.pace", { count: pace_weeks })}</p>
          )}
        </div>
      </div>
    </Section>
  );
}

function RepBests({ data, units, note }: { data: ExerciseProgress; units: Units; note?: string }) {
  const { t, i18n } = useTranslation();
  if (data.rep_bests.length === 0) return null;
  const number = new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 3 });
  return (
    <Section title={t("progress.rep_bests")} note={note}>
      <DataTable
        title={t("progress.rep_bests")}
        columns={[t("progress.col_reps"), t("progress.col_weight")]}
        rows={data.rep_bests.map((best) => [
          t("progress.or_more", { n: best.reps }),
          `${number.format(toDisplay(best.kg, units))} ${units}`,
        ])}
      />
    </Section>
  );
}

/** The best set of a session's sets (spec §5.5). */
function bestOf(sets: SessionSets["sets"]) {
  return bestSet(
    sets.map((set) => ({
      kg: set.weight_kg,
      reps: set.reps,
      duration_s: set.duration_s,
      distance_m: set.distance_m,
    })),
  )!;
}

/** The last sessions of the period, newest first. */
function Recent({ data, note }: { data: ExerciseProgress; note?: string }) {
  const { t, i18n } = useTranslation();
  const { units, pain } = useMe();
  const locale = i18n.language;
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 3 });
  const estimates = data.sessions.some((session) => session.e1rm_kg !== null);

  const bestSets = (session: SessionSets) => {
    if (!data.unilateral) return shortSet(t, bestOf(session.sets), units, locale);
    // Each side its own; a set without a side counts for both.
    return (["left", "right"] as const).map((side) => {
      const sets = session.sets.filter((set) => set.side === side || set.side === null);
      return (
        sets.length > 0 && (
          <span key={side} className="progress-table__side">
            {t(`progress.${side}`)} {shortSet(t, bestOf(sets), units, locale)}
          </span>
        )
      );
    });
  };

  const rows = data.sessions
    .map((session, i) => ({ session, result: data.results[i]! }))
    .slice(-RECENT_SESSIONS)
    .reverse()
    .map(({ session, result }) => {
      const e1rm = session.e1rm_kg;
      const sore = session.sets.flatMap((set) => set.pain ?? []);
      return [
        shortDay(session.date, locale),
        bestSets(session),
        ...(estimates ? [e1rm === null ? "" : `${number.format(toDisplay(e1rm, units))} ${units}`] : []),
        ...(pain ? [sore.length > 0 ? t("progress.pain_of", { n: Math.max(...sore) }) : ""] : []),
        session.record ? (
          <span key="best" className="progress-best">
            {t("chart.personal_best")}
          </span>
        ) : (
          t(`progress.result.${result}`)
        ),
      ];
    });

  return (
    <Section title={t("progress.recent")} note={note}>
      <DataTable
        title={t("progress.recent")}
        columns={[
          t("chart.date"),
          t("progress.col_best"),
          ...(estimates ? [t("progress.switch.e1rm")] : []),
          ...(pain ? [t("progress.col_pain")] : []),
          t("progress.col_against"),
        ]}
        rows={rows}
      />
    </Section>
  );
}

/** Under All lifts: the summary lift's rep counts beside `improved`, then its sessions. */
export function SummarySections({
  data,
  units,
  improved,
}: {
  data: Strength & { period: PeriodKey };
  units: Units;
  improved: ReactNode;
}) {
  const slug = data.summary_lift;
  if (slug === null) return <Columns left={improved} right={null} />;
  return <Summary slug={slug} data={data} units={units} improved={improved} />;
}

function Summary(props: {
  slug: string;
  data: Strength;
  units: Units;
  improved: ReactNode;
}) {
  const { slug, data, units, improved } = props;
  const listed = data.lifts.find((lift) => lift.slug === slug)?.name;
  const name = listed ?? slugWords(slug);
  const lift = useQuery(exerciseProgressQuery(slug, data.period));
  return (
    <>
      <Columns
        left={improved}
        right={lift.data && <RepBests data={lift.data} units={units} note={name} />}
      />
      <Answer query={lift}>{(answer) => <Recent data={answer} note={name} />}</Answer>
    </>
  );
}
