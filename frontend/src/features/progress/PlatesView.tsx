// Plates (spec §6, pictures progress-plates-* and first-weeks-*-plates-*): the road to one lift's
// next plate, that lift against its plates, every plate won, the plates of each month and the
// other plates coming. A held lift keeps its road, without a goal or a pace (spec §5.3).
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import { type PeriodKey, platesQuery, type Strength, strengthQuery } from "../../api/progress";
import type { components } from "../../api/schema";
import { meQuery } from "../../api/queries";
import { Columns } from "../../components/charts/Columns";
import { calendarDay } from "../../components/charts/dates";
import { LineChart } from "../../components/charts/LineChart";
import { WIDE } from "../../components/Dialog";
import { Plate } from "../../components/Plate";
import { useMediaQuery } from "../../lib/useMediaQuery";
import { toDisplay, type Units } from "../../lib/units";
import { slugWords } from "../plan/format";
import { liftName } from "../today/GoalPlate";
import { formatPlateWeight } from "../workout/format";
import { plateWords, wonLabel } from "../workout/RewardStage";
import { heldSentence, liftedWords, plateNumber, shortDay } from "./format";
import { AllLifts, Answer, Headline, Nothing, NoWorkoutYet, Section, ShowAll, useInPeriod } from "./parts";
import { useLiftName } from "./ProgressFrame";
import type { ViewProps } from "./search";

type Schemas = components["schemas"];
type PlatesData = Schemas["PlatesView"] & { period: PeriodKey };
type Road = Schemas["Road"];
type WonPlate = Schemas["WonPlate"];

/** The lift's line against its plates comes with its fourth session (first-weeks-3, -8). */
const LINE_FROM = 4;
/** From this many workouts all time the months are worth comparing (first-weeks-8). */
const MONTHS_FROM = 8;

export function PlatesView({ period, lift }: ViewProps) {
  const { t } = useTranslation();
  const plates = useQuery(platesQuery(period, lift));
  const strength = useQuery(strengthQuery(period));
  const gone = lift && <Nothing title={t("progress.not_found")} action={<AllLifts period={period} />} />;
  return (
    <Answer query={strength}>
      {(overall) =>
        overall.workouts === 0 ? (
          <NoWorkoutYet title={t("progress.plates_nothing_yet")} />
        ) : (
          <Answer query={plates} gone={gone}>
            {(data) => <Plates data={data} overall={overall} lift={lift} />}
          </Answer>
        )
      }
    </Answer>
  );
}

function Plates({ data, overall, lift }: { data: PlatesData; overall: Strength & { period: PeriodKey }; lift?: string }) {
  const { t, i18n } = useTranslation();
  const units: Units = useQuery(meQuery).data?.settings.units === "lb" ? "lb" : "kg";
  const { road } = data;
  const months = overall.workouts >= MONTHS_FROM && data.months.length > 0;
  return (
    <>
      {road ? (
        <RoadAhead road={road} units={units} />
      ) : lift ? (
        <NoRoad slug={lift} why={data.no_road} />
      ) : (
        <Headline title={t("progress.collection", { count: data.plates.length })}>
          {t("progress.newest_first")}
        </Headline>
      )}
      {road && <Against data={data} road={road} overall={overall} units={units} chosen={lift !== undefined} />}
      {road || lift ? (
        <Section title={t("progress.collection", { count: data.plates.length })} note={t("progress.newest_first")}>
          <Collection plates={data.plates} units={units} />
        </Section>
      ) : (
        <Collection plates={data.plates} units={units} />
      )}
      <div className="progress-cols">
        {months && <Months months={data.months} locale={i18n.language} />}
        <Coming coming={data.coming} units={units} />
      </div>
    </>
  );
}

/** The next plate in words, or for a held lift why the weight stays; then the road. */
function RoadAhead({ road, units }: { road: Road; units: Units }) {
  const { t, i18n } = useTranslation();
  const consent = useQuery(meQuery).data?.health_consent === true;
  const name = liftName(road);
  const { goal, held } = road;
  return (
    <>
      {goal ? (
        <Headline
          title={t("progress.road_headline", {
            name,
            left: weightWords(goal.to_go, units, i18n.language),
            next: plateNumber(goal.next, i18n.language),
          })}
        >
          {road.pace_weeks === null ? t("progress.reach") : t("progress.pace", { count: road.pace_weeks })}
        </Headline>
      ) : (
        <Headline title={name}>{held && heldSentence(t, held, consent)}</Headline>
      )}
      <RoadPlates road={road} name={name} units={units} />
    </>
  );
}

const weightWords = (value: string, units: Units, locale: string) =>
  formatPlateWeight(Number(value), units, locale);

/** Sizes as drawn (source/progress.js): the won one, the next, the one after. */
const ROAD = { wide: [130, 220, 130], phone: [84, 168, 84] } as const;

function RoadPlates({ road, name, units }: { road: Road; name: string; units: Units }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const [small, large, after] = useMediaQuery(WIDE) ? ROAD.wide : ROAD.phone;
  const { goal, last } = road;
  const weight = (value: string) => weightWords(value, units, locale);
  // Under 110 px only the number is lettered (spec §2.5).
  const lettered = (value: string, size: number) => (size < 110 ? plateNumber(value, locale) : weight(value));
  const ahead = (value: string, size: number) => (
    <Plate
      size={size}
      state="far"
      value={lettered(value, size)}
      bare
      label={t("plate.ahead_label", { name, weight: weight(value) })}
    />
  );
  const now = <p className="plate-caption">{t("progress.youre_at", { now: weight(road.now) })}</p>;
  return (
    <>
      {/* Safari drops the list role from a list without bullets, so it is restated. */}
      {/* eslint-disable-next-line jsx-a11y/no-redundant-roles */}
      <ol
        className={last ? "road road--won" : "road"}
        role="list"
        aria-label={t("progress.road_label", { name })}
      >
        {last && (
          <li>
            <Plate
              size={small}
              state="won"
              value={lettered(last.value, small)}
              label={t("plate.won_label", { name, weight: weight(last.value) })}
            />
            <p className="plate-caption">{t("progress.won")}</p>
            <p className="plate-sub">{shortDay(last.won_on, locale)}</p>
          </li>
        )}
        <li className={goal ? "road__next" : undefined}>
          {goal ? (
            <>
              <Plate
                size={large}
                state="next"
                top={t("progress.next_plate")}
                value={weight(goal.next)}
                fraction={goal.fraction}
                label={t("plate.to_go_label", { name, weight: weight(goal.next), left: weight(goal.to_go) })}
              />
              {now}
            </>
          ) : (
            // Held: both weights ahead stand alike, neither one a goal.
            <>
              {ahead(road.next, small)}
              <p className="plate-caption">{weight(road.next)}</p>
            </>
          )}
        </li>
        <li>
          {ahead(road.far, after)}
          <p className="plate-caption">{weight(road.far)}</p>
          {goal && <p className="plate-sub">{t("progress.after_that")}</p>}
        </li>
      </ol>
      {!goal && now}
    </>
  );
}

/** A chosen lift with no road: why, in a sentence. */
function NoRoad({ slug, why }: { slug: string; why: PlatesData["no_road"] }) {
  const { t } = useTranslation();
  const name = useLiftName(slug);
  return (
    <Headline title={name}>
      {why === null
        ? t("progress.never", { name })
        : t(why === "one_side" ? "progress.one_side" : "progress.no_weight_plates")}
    </Headline>
  );
}

interface AgainstProps {
  data: PlatesData;
  road: Road;
  overall: Strength & { period: PeriodKey };
  units: Units;
  chosen: boolean;
}

/** The lift's heaviest set of each session against the height of each plate. */
function Against({ data, road, overall, units, chosen }: AgainstProps) {
  const { t, i18n } = useTranslation();
  const inPeriod = useInPeriod(data.period);
  const name = road.name ?? slugWords(road.slug);
  // The list of the period before stays while the next loads: it says nothing about this one.
  const absent = overall.period === data.period && !overall.lifts.some((x) => x.slug === road.slug);
  if (chosen && absent) {
    return (
      <Nothing
        title={t("progress.not_trained", { name, when: inPeriod })}
        action={<ShowAll lift={road.slug} />}
      />
    );
  }
  if (data.points.length < LINE_FROM) return null;
  return (
    <Section title={name} note={t("progress.against_plates")}>
      <LineChart
        title={t("progress.chart_title", { name, measure: t("progress.measure.heaviest") })}
        points={data.points.map((point) => ({
          x: calendarDay(point.day),
          y: toDisplay(point.kg, units),
          record: point.record,
        }))}
        format={(y) => formatPlateWeight(y, units, i18n.language)}
        // The ladder ends with the next plate; all below it are won.
        levels={data.ladder.map((value, i) => ({
          y: Number(value),
          label: weightWords(value, units, i18n.language),
          won: i < data.ladder.length - 1,
        }))}
        height={230}
      />
    </Section>
  );
}

function Collection({ plates, units }: { plates: WonPlate[]; units: Units }) {
  const { t, i18n } = useTranslation();
  return (
    // eslint-disable-next-line jsx-a11y/no-redundant-roles
    <ul className="collection" role="list">
      {plates.map((plate) => {
        const value = Number(plate.value);
        const { said } = plateWords(t, plate.family, value, units, i18n.language);
        const name = plate.family === "weight" ? liftName(plate) : null;
        const caption =
          name ?? (plate.family === "workouts" && value === 1 ? t("today.first_workout") : said);
        return (
          <li key={`${plate.family}|${plate.slug}|${plate.value}`}>
            <Plate
              size={84}
              state="won"
              value={plateNumber(plate.value, i18n.language)}
              label={wonLabel(t, { ...plate, value, name }, name ? said : caption)}
            />
            <p className="collection__caption">
              <span aria-hidden="true">{caption}</span>
              <span className="plate-sub">{shortDay(plate.won_on, i18n.language)}</span>
            </p>
          </li>
        );
      })}
    </ul>
  );
}

function Months({ months, locale }: { months: PlatesData["months"]; locale: string }) {
  const { t } = useTranslation();
  const thisYear = new Date().getFullYear();
  const title = t("progress.by_month");
  const items = months.map(({ month, count }) => {
    const day = calendarDay(`${month}-01`);
    const year = day.getUTCFullYear() === thisYear ? undefined : "numeric";
    const said = (width: "short" | "long") =>
      new Intl.DateTimeFormat(locale, { month: width, year, timeZone: "UTC" }).format(day);
    return {
      label: said("short"),
      name: said("long"),
      value: count,
      detail: t("progress.month_plates", { month: said("long"), count }),
    };
  });
  return (
    <Section title={title}>
      <Columns
        title={title}
        items={items}
        format={String}
        heads={[t("progress.col_month"), t("progress.col_plates")]}
      />
    </Section>
  );
}

/** The next "workouts done" and "weight lifted" plates, each with what is left. */
function Coming({ coming, units }: { coming: PlatesData["coming"]; units: Units }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  return (
    <Section title={t("progress.also_coming")}>
      <ul className="coming">
        {coming.map((goal) => {
          // Whole ones still to go: 36.6 tonnes are 37.
          const count = Math.ceil(Number(goal.to_go));
          const left =
            goal.family === "workouts"
              ? t("reward.workouts", { count })
              : liftedWords(t, count, units, locale);
          const { said } = plateWords(t, goal.family, Number(goal.next), units, locale);
          return (
            <li key={goal.family}>
              <Plate
                size={72}
                state="next"
                value={plateNumber(goal.next, locale)}
                fraction={goal.fraction}
                label={t("today.milestone_label", { name: said, left })}
              />
              <span>{t("progress.to_next", { left, next: plateNumber(goal.next, locale) })}</span>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}
