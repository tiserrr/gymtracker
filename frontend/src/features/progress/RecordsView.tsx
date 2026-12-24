// Records (spec §6, pictures progress-records-* and first-weeks-1-records-phone): the newest
// personal best on its plate, every one in the hall, the last month, three highlights and a page
// for each earlier month.
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { recordsQuery } from "../../api/progress";
import type { components } from "../../api/schema";
import { meQuery } from "../../api/queries";
import { WIDE } from "../../components/Dialog";
import { Icon } from "../../components/Icon";
import { Plate } from "../../components/Plate";
import { useMediaQuery } from "../../lib/useMediaQuery";
import type { Units } from "../../lib/units";
import { formatWeight } from "../workout/format";
import { fullSet, liftedAmount, liftedWords, monthName, shortDay } from "./format";
import { MonthRecap } from "./MonthRecap";
import { useDeletedWorkouts, useOpenWorkout } from "./PastWorkoutSheet";
import { Answer, DataTable, Headline, rowName, Section } from "./parts";
import { WORKSPACE } from "./ProgressFrame";

type Schemas = components["schemas"];
type RecordRow = Schemas["RecordRow"];
type Highlights = Schemas["Highlights"];

/** Rows of the hall before "All records". */
const ROWS = { phone: 8, computer: 12 };
/** Earlier months before "All months". */
const MONTHS = 3;
/** A Monday, to name the weekdays from. */
const A_MONDAY = Date.UTC(2024, 0, 1);

export function RecordsView() {
  const records = useQuery(recordsQuery);
  return <Answer query={records}>{(data) => <Records data={data} />}</Answer>;
}

function useUnits(): Units {
  return useQuery(meQuery).data?.settings.units === "lb" ? "lb" : "kg";
}

function Records({ data }: { data: Schemas["RecordsView"] }) {
  const { t } = useTranslation();
  const deleted = useDeletedWorkouts();
  const columns = useMediaQuery(WORKSPACE);
  const records = data.records.filter((record) => !deleted.has(record.session_id));
  const [month, ...before] = data.months;
  const newest = records[0];
  const recap = month && <MonthRecap month={month} />;
  const earlier = before.length > 0 && <EarlierMonths months={before} />;
  if (!newest) {
    return (
      <>
        <Headline title={t("progress.record_early")}>{t("progress.record_early_say")}</Headline>
        {recap}
        {earlier}
      </>
    );
  }
  const hall = <Hall records={records} />;
  const side = (
    <>
      {recap}
      <HighlightList highlights={data.highlights} />
      {columns && earlier}
    </>
  );
  return (
    <>
      <Newest record={newest} count={records.length} />
      {columns ? (
        <div className="records-columns">
          <div>{hall}</div>
          <div>{side}</div>
        </div>
      ) : (
        <>
          {side}
          {hall}
          {earlier}
        </>
      )}
    </>
  );
}

/**
 * A record as its heading says it, and as its plate is lettered: the weight if it has one (a
 * stored 0 is none), else the same words. Both from one place, so the two cannot differ.
 */
function recordWords(t: TFunction, figures: RecordRow["figures"], units: Units, locale: string) {
  const set = fullSet(t, figures, units, locale);
  const weighted = figures.kg !== null && Number(figures.kg) > 0;
  return { set, lettered: weighted ? formatWeight(figures.kg!, units, locale) : set };
}

function Newest({ record, count }: { record: RecordRow; count: number }) {
  const { t, i18n } = useTranslation();
  const units = useUnits();
  const locale = i18n.language;
  const { set, lettered } = recordWords(t, record.figures, units, locale);
  const plate = useMediaQuery(WIDE) ? 160 : 112;
  // The sentence cut where the figures go, so they stay together.
  const [before, after] = t("progress.lift_headline", { name: rowName(record), range: "\u0000" }).split(
    "\u0000",
  );
  return (
    <div className="record-top">
      {/* The heading says it all. */}
      <Plate size={plate} state="won" value={lettered} label="" />
      <Headline
        title={
          <>
            {before}
            <span className="progress-lead__figures">{set}</span>
            {after}
          </>
        }
      >
        {t("progress.record_say", { date: shortDay(record.day, locale), count })}
      </Headline>
    </div>
  );
}

function Hall({ records }: { records: RecordRow[] }) {
  const { t, i18n } = useTranslation();
  const units = useUnits();
  const openWorkout = useOpenWorkout();
  const [all, setAll] = useState(false);
  const rows = useMediaQuery(WIDE) ? ROWS.computer : ROWS.phone;
  const title = t("progress.hall");
  return (
    <Section title={title}>
      <div className="progress-names">
        <DataTable
          title={title}
          columns={[t("progress.col_lift"), t("progress.col_set"), t("chart.date")]}
          rows={(all ? records : records.slice(0, rows)).map((record) => {
            const day = shortDay(record.day, i18n.language);
            const name = rowName(record);
            return [
              name,
              fullSet(t, record.figures, units, i18n.language),
              <button
                key="open"
                type="button"
                className="progress-table__open"
                // One workout can hold records of several lifts.
                aria-label={t("progress.open_record", { name, day })}
                onClick={() => openWorkout({ id: record.session_id, date: record.day })}
              >
                {day}
              </button>,
            ];
          })}
        />
      </div>
      {records.length > rows && (
        <button type="button" className="chart__toggle" onClick={() => setAll(!all)}>
          {all ? t("progress.show_fewer") : t("progress.all_records", { count: records.length })}
          <Icon name="chevron-right" />
        </button>
      )}
    </Section>
  );
}

/** Each one that has something to say; with none, no heading. */
function HighlightList({ highlights }: { highlights: Highlights }) {
  const { t, i18n } = useTranslation();
  const units = useUnits();
  const locale = i18n.language;
  const { heaviest_day: day, most_sets_week: week, strongest_weekday: weekday } = highlights;
  const amount = day ? liftedAmount(day.volume_kg, units) : 0;
  const rows: [string, string][] = [];
  if (day && amount > 0) {
    const value = `${shortDay(day.day, locale)}, ${liftedWords(t, amount, units, locale)}`;
    rows.push([t("progress.heaviest_day"), value]);
  }
  if (week) rows.push([t("progress.most_sets_week"), t("wall.sets", { count: week.sets })]);
  if (weekday !== null) {
    const name = new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" }).format(
      A_MONDAY + weekday * 86_400_000,
    );
    rows.push([t("progress.strongest_weekday"), name]);
  }
  if (rows.length === 0) return null;
  return (
    <Section title={t("progress.highlights")}>
      {/* eslint-disable-next-line jsx-a11y/no-redundant-roles */}
      <ul className="highlights" role="list">
        {rows.map(([label, value]) => (
          <li key={label}>
            <span>{label}</span>
            <b>{value}</b>
          </li>
        ))}
      </ul>
    </Section>
  );
}

/** A page for each month before the one above, newest first. */
function EarlierMonths({ months }: { months: Schemas["MonthLine"][] }) {
  const { t, i18n } = useTranslation();
  const [all, setAll] = useState(false);
  return (
    <Section title={t("progress.earlier_months")}>
      {/* eslint-disable-next-line jsx-a11y/no-redundant-roles */}
      <ul className="earlier-months" role="list">
        {(all ? months : months.slice(0, MONTHS)).map(({ month, workouts }) => (
          <li key={month}>
            <Link to="/progress/months/$month" params={{ month }}>
              <span>{monthName(month, i18n.language)}</span>
              <span className="earlier-months__count">{t("reward.workouts", { count: workouts })}</span>
              <Icon name="chevron-right" />
            </Link>
          </li>
        ))}
      </ul>
      {months.length > MONTHS && (
        <button type="button" className="chart__toggle" onClick={() => setAll(!all)}>
          {all ? t("progress.show_fewer") : t("progress.all_months", { count: months.length })}
          <Icon name="chevron-right" />
        </button>
      )}
    </Section>
  );
}
