// Compare (spec §6, pictures progress-compare-* and first-weeks-1-compare-phone): a stretch of
// days against the one before it, as four numbers and the lifts done in both. Fewer is stated as
// plainly as more: no colour and no warning.
import { useQuery } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";

import { type Comparison, compareQuery } from "../../api/progress";
import type { components } from "../../api/schema";
import { meQuery } from "../../api/queries";
import { calendarDay, formatDayMonth, notThisYear } from "../../components/charts/dates";
import { WIDE } from "../../components/Dialog";
import { lifted } from "../../lib/plates";
import { useMediaQuery } from "../../lib/useMediaQuery";
import { toDisplay, type Units } from "../../lib/units";
import { changeWords, fullSet } from "./format";
import { Answer, DataTable, Headline, rowName, Section } from "./parts";
import { useProgressSearch } from "./search";

type Range = components["schemas"]["Range"];
type Totals = components["schemas"]["Totals4"];
type LiftChange = components["schemas"]["LiftChange"];
type Figures = components["schemas"]["SetFigures"];

export function CompareView() {
  const { span = "month" } = useProgressSearch();
  const comparison = useQuery(compareQuery(span));
  return <Answer query={comparison}>{(data) => <Compared data={data} />}</Answer>;
}

function Compared({ data }: { data: Comparison }) {
  const { t, i18n } = useTranslation();
  if (!data.ready) return <NotYet data={data} />;
  const days = [data.now.first, data.now.last, data.before.first, data.before.last].map(calendarDay);
  const withYear = days.some(notThisYear);
  const said = (range: Range) => rangeWords(t, range, i18n.language, withYear);
  const title = data.lifts.length
    ? t("progress.went_up", { up: data.went_up, count: data.lifts.length })
    : t("progress.no_lift_both");
  return (
    <>
      <Headline title={title}>
        {t("progress.against", { now: said(data.now), before: said(data.before) })}
      </Headline>
      <Numbers data={data} />
      {data.lifts.length > 0 && <Lifts data={data} />}
    </>
  );
}

/** "1 to 16 December"; a single day, and a range over two months, say each day in full. */
function rangeWords(t: TFunction, range: Range, locale: string, withYear: boolean): string {
  const first = calendarDay(range.first);
  const last = calendarDay(range.last);
  const end = formatDayMonth(last, locale, withYear);
  if (range.first === range.last) return end;
  const oneMonth = range.first.slice(0, 7) === range.last.slice(0, 7);
  const oneYear = range.first.slice(0, 4) === range.last.slice(0, 4);
  const from = oneMonth ? String(first.getUTCDate()) : formatDayMonth(first, locale, withYear && !oneYear);
  return t("progress.lift_range", { from, to: end });
}

/** Too early to compare, or one of the two ranges is empty after a pause. */
function NotYet({ data }: { data: Comparison }) {
  const { t, i18n } = useTranslation();
  const { since, now, before, totals_now, totals_before } = data;
  // Nothing before this month: there is no second month yet, whatever the span.
  if (since === null || since.slice(0, 7) === now.last.slice(0, 7)) {
    return <Headline title={t("progress.compare_early")}>{t("progress.compare_early_say")}</Headline>;
  }
  const empty = [before, now].filter((range) => (range === now ? totals_now : totals_before).workouts === 0);
  let say = t("progress.empty_both");
  if (empty.length === 1) {
    const range = empty[0]!;
    const words = rangeWords(t, range, i18n.language, notThisYear(calendarDay(range.first)));
    say = t(range.first === range.last ? "progress.empty_on" : "progress.empty_from", { range: words });
  }
  return <Headline title={t("progress.nothing_to_compare")}>{say}</Headline>;
}

/** What the earlier side is called: its month, or for the other spans "Before". */
function useSides({ span, now, before }: Comparison) {
  const { t, i18n } = useTranslation();
  const month = (range: Range) =>
    new Intl.DateTimeFormat(i18n.language, { month: "long", timeZone: "UTC" }).format(
      calendarDay(range.last),
    );
  return span === "month"
    ? { earlier: month(before), later: month(now) }
    : { earlier: t("progress.before"), later: t("progress.now") };
}

function Numbers({ data }: { data: Comparison }) {
  const { t, i18n } = useTranslation();
  const units = useUnits();
  const { earlier } = useSides(data);
  const whole = new Intl.NumberFormat(i18n.language);
  const tenths = new Intl.NumberFormat(i18n.language, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const amount = (totals: Totals) =>
    Math.round(lifted(Number(totals.volume_kg).toFixed(3), units) * 10) / 10;
  const figures = [
    ["workouts", t("progress.col_workouts"), (x: Totals) => x.workouts, whole],
    ["sets", t("progress.col_sets"), (x: Totals) => x.sets, whole],
    ["lifted", t(`progress.col_lifted_${units}`), amount, tenths],
    ["bests", t("progress.col_bests"), (x: Totals) => x.personal_bests, whole],
  ] as const;
  return (
    <dl className="compare-four">
      {figures.map(([key, label, of, number]) => {
        const [now, before] = [of(data.totals_now), of(data.totals_before)];
        // From the numbers shown, so that they add up on screen.
        const change = Math.round((now - before) * 10) / 10;
        const words = { side: earlier, value: number.format(before), by: number.format(Math.abs(change)) };
        return (
          <div key={key}>
            <dt className="compare-four__label">{label}</dt>
            <dd className="compare-four__value">{number.format(now)}</dd>
            <dd className="compare-four__was">
              {t(change > 0 ? "progress.was_more" : change < 0 ? "progress.was_fewer" : "progress.was_same", words)}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

function useUnits(): Units {
  return useQuery(meQuery).data?.settings.units === "lb" ? "lb" : "kg";
}

/** A lift's figure as a number: the one of the four that is set. */
function amountOf(figures: Figures, units: Units): number {
  if (figures.kg !== null) return toDisplay(figures.kg, units);
  return (figures.reps ?? figures.seconds ?? figures.meters)!;
}

function Lifts({ data }: { data: Comparison }) {
  const { t, i18n } = useTranslation();
  const units = useUnits();
  const wide = useMediaQuery(WIDE);
  const { earlier, later } = useSides(data);
  const locale = i18n.language;
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 3 });
  // "Heaviest" only when every lift is measured by its weight.
  const title = t(data.lifts.every((lift) => lift.now.kg !== null) ? "progress.heaviest_each" : "progress.best_each");
  const set = (figures: Figures) => fullSet(t, figures, units, locale);
  const range = (lift: LiftChange) => {
    const [from, to] = [amountOf(lift.before, units), amountOf(lift.now, units)];
    // Unchanged is said once, as a lift's headline on Strength does.
    return from === to ? set(lift.now) : t("progress.lift_range", { from: number.format(from), to: set(lift.now) });
  };
  const change = (lift: LiftChange) => {
    const words = changeWords(t, lift.before, lift.now, units, locale);
    return words === t("progress.same") ? words : <b>{words}</b>;
  };

  if (!wide) {
    return (
      <Section title={title}>
        {/* Safari drops the list role from a list without bullets, so it is restated. */}
        {/* eslint-disable-next-line jsx-a11y/no-redundant-roles */}
        <ul className="compare-lifts" role="list" aria-label={title}>
          {data.lifts.map((lift) => (
            <li key={lift.slug}>
              <span className="compare-lifts__name">{rowName(lift)}</span>
              <span className="compare-lifts__range">{range(lift)}</span>
              <span className="compare-lifts__change">{change(lift)}</span>
            </li>
          ))}
        </ul>
      </Section>
    );
  }

  // One scale for all rows: before as a share of now, which stands at 1.
  const shares = data.lifts.map((lift) => amountOf(lift.before, units) / amountOf(lift.now, units));
  const low = Math.min(0.8, ...shares);
  const high = Math.max(1, ...shares);
  return (
    <Section title={title}>
      <div className="progress-names">
        <DataTable
          title={title}
          columns={[
            t("progress.col_lift"),
            <span key="line" className="visually-hidden">
              {t("progress.col_line")}
            </span>,
            earlier,
            later,
            t("progress.col_change"),
          ]}
          rows={data.lifts.map((lift, i) => [
            rowName(lift),
            <Dots key="line" from={(shares[i]! - low) / (high - low)} to={(1 - low) / (high - low)} />,
            set(lift.before),
            set(lift.now),
            change(lift),
          ])}
        />
      </div>
    </Section>
  );
}

const LINE = { width: 240, height: 14, left: 6, right: 8 };

/** An open dot for before and a filled one for now, on a scale from 0 to 1. Decoration. */
function Dots({ from, to }: { from: number; to: number }) {
  const at = (share: number) => LINE.left + share * (LINE.width - LINE.left - LINE.right);
  return (
    <svg className="compare-dots" viewBox={`0 0 ${LINE.width} ${LINE.height}`} width={LINE.width} aria-hidden="true">
      <line x1={at(from)} x2={at(to)} y1="7" y2="7" />
      <circle className="compare-dots__before" cx={at(from)} cy="7" r="4" />
      <circle className="compare-dots__now" cx={at(to)} cy="7" r="5" />
    </svg>
  );
}
