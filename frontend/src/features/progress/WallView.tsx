// The Wall (spec §6, pictures progress-wall-* and first-weeks-*-wall-*): every set of the period
// as a block, one stack per workout, and under it the weight lifted each week, the sets per muscle
// and the balance. A chosen lift changes the headline and the blocks only.
import { useQuery } from "@tanstack/react-query";
import { startTransition, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { type PeriodKey, strengthQuery, wallQuery } from "../../api/progress";
import type { components } from "../../api/schema";
import { meQuery } from "../../api/queries";
import { Columns } from "../../components/charts/Columns";
import { calendarDay, formatDayMonth, formatShortDay, notThisYear } from "../../components/charts/dates";
import { HorizontalBars } from "../../components/charts/HorizontalBars";
import { Split } from "../../components/charts/Split";
import { WIDE } from "../../components/Dialog";
import { Icon } from "../../components/Icon";
import { Wall } from "../../components/Wall";
import { lifted } from "../../lib/plates";
import { useMediaQuery } from "../../lib/useMediaQuery";
import type { Units } from "../../lib/units";
import { muscleName } from "../plan/format";
import { liftedWords, roundLifted } from "./format";
import { NotTrained } from "./LiftStrength";
import { Answer, Headline, LiftNotFound, Nothing, NoWorkoutYet, Section, ShowAll, useInPeriod } from "./parts";
import { useLiftName } from "./ProgressFrame";
import { useDeletedWorkouts, useOpenWorkout } from "./PastWorkoutSheet";
import type { ViewProps } from "./search";

type WallData = components["schemas"]["WallView"] & { period: PeriodKey };
type WallStack = components["schemas"]["WallStack"];

/** A phone shows so many workouts, and so many more each time. */
const PAGE = 12;
/** A computer with more workouts than this draws the newest first, then the rest. */
const AT_ONCE = 400;
const NEWEST = 100;
/** From this many workouts all time the weeks are worth comparing (first-weeks-8). */
const WEEKS_FROM = 4;
const MUSCLES = 6;

export function WallView({ period, lift }: ViewProps) {
  const { t } = useTranslation();
  const wall = useQuery(wallQuery(period, lift));
  const strength = useQuery(strengthQuery(period));
  return (
    <Answer query={strength}>
      {({ workouts }) =>
        workouts === 0 ? (
          <NoWorkoutYet title={t("progress.wall_nothing_yet")} />
        ) : (
          <Answer query={wall} gone={lift && <LiftNotFound period={period} />}>
            {(data) =>
              lift ? (
                <OneLift data={data} workouts={workouts} lift={lift} />
              ) : (
                // A new period starts over: the newest page of stacks, the six first muscles.
                <Everything key={data.period} data={data} workouts={workouts} />
              )
            }
          </Answer>
        )
      }
    </Answer>
  );
}

function Everything({ data, workouts }: { data: WallData; workouts: number }) {
  const { t, i18n } = useTranslation();
  const units = useUnits();
  const inPeriod = useInPeriod(data.period);
  if (data.stacks.length === 0) {
    return <Nothing title={t("progress.no_workouts", { when: inPeriod })} action={<ShowAll />} />;
  }
  const sets = t("wall.sets", { count: data.sets });
  const amount = roundLifted(lifted(Number(data.volume_kg).toFixed(3), units));
  const title =
    amount > 0
      ? t("progress.sets_and", { sets, lifted: liftedWords(t, amount, units, i18n.language) })
      : sets;
  return <Body data={data} workouts={workouts} title={title} />;
}

function OneLift({ data, workouts, lift }: { data: WallData; workouts: number; lift: string }) {
  const { t } = useTranslation();
  const name = useLiftName(lift);
  if (!data.lift_sets) return <NotTrained slug={lift} name={name} period={data.period} />;
  const title = t("progress.sets_of", { count: data.lift_sets, name });
  const chosen = { slug: lift, name };
  return <Body key={`${data.period}|${lift}`} data={data} workouts={workouts} title={title} lift={chosen} />;
}

interface BodyProps {
  data: WallData;
  workouts: number;
  title: string;
  lift?: { slug: string; name: string };
}

function Body({ data, workouts, title, lift }: BodyProps) {
  const { t } = useTranslation();
  const units = useUnits();
  const say =
    workouts === 1 ? "progress.wall_starts" : lift ? "progress.steps_back" : "progress.each_block";
  return (
    <>
      <Headline title={title}>{t(say)}</Headline>
      <Stacks stacks={data.stacks} lift={lift} />
      <div className="progress-thirds">
        {workouts >= WEEKS_FROM && data.weeks.length > 0 && <Weeks weeks={data.weeks} units={units} />}
        {data.muscles.length > 0 && <Muscles muscles={data.muscles} />}
        <Balance balance={data.balance} />
      </div>
    </>
  );
}

function useUnits(): Units {
  return useQuery(meQuery).data?.settings.units === "lb" ? "lb" : "kg";
}

/** The newest workouts at once and, after the first paint, the older ones above them. */
function useOlderLater(many: boolean): boolean {
  const [all, setAll] = useState(!many);
  useEffect(() => {
    if (all) return;
    // A transition: drawing hundreds of stacks gives way to what the person does meanwhile.
    const frame = requestAnimationFrame(() => startTransition(() => setAll(true)));
    return () => cancelAnimationFrame(frame);
  }, [all]);
  return all;
}

/** A block's side (spec §2.6): large while there are few workouts, 10 on the full wall. */
function blockSide(workouts: number, wide: boolean): number {
  if (workouts === 1) return 24;
  if (workouts <= 3) return 20;
  if (workouts < PAGE) return wide ? 14 : 16;
  return 10;
}

function Stacks({ stacks: all, lift }: { stacks: WallStack[]; lift?: BodyProps["lift"] }) {
  const { t } = useTranslation();
  const openWorkout = useOpenWorkout();
  const deleted = useDeletedWorkouts();
  const stacks = deleted.size > 0 ? all.filter((stack) => !deleted.has(stack.session_id)) : all;
  const wide = useMediaQuery(WIDE);
  const [shown, setShown] = useState(PAGE);
  const rest = useOlderLater(wide && stacks.length > AT_ONCE);
  const holder = useRef<HTMLDivElement>(null);
  const visible = wide ? (rest ? stacks : stacks.slice(-NEWEST)) : stacks.slice(-shown);
  const older = !wide && stacks.length > shown;

  // "Show older" puts workouts above: the focus, and the page with it, goes to the first of them.
  useEffect(() => {
    if (shown === PAGE) return;
    holder.current!.querySelector<HTMLElement>(".wall__open")!.focus();
  }, [shown]);

  const few = stacks.length < PAGE;
  const ofLift = (stack: WallStack) => stack.lifts.filter((slug) => slug === lift!.slug).length;
  return (
    <div ref={holder} className={few ? "progress-wall progress-wall--few" : "progress-wall"}>
      <Wall
        stacks={visible}
        block={blockSide(stacks.length, wide)}
        perRow={4}
        months
        onOpen={(id) => {
          const { workout_name: name, date } = stacks.find((stack) => stack.session_id === id)!;
          openWorkout({ id, name, date });
        }}
        stepsBack={lift && ((stack, i) => (stack as WallStack).lifts[i] !== lift.slug)}
        also={
          lift &&
          ((stack) => t("progress.sets_of", { count: ofLift(stack as WallStack), name: lift.name }))
        }
      />
      {older && (
        <button type="button" className="chart__toggle" onClick={() => setShown(shown + PAGE)}>
          {t("progress.show_older")}
          <Icon name="chevron-right" />
        </button>
      )}
    </div>
  );
}

function Weeks({ weeks, units }: { weeks: WallData["weeks"]; units: Units }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const title = t(`progress.each_week_${units}`);
  // A week trained without weight is left blank, as one without training is: never "0 tonnes".
  const items = weeks.flatMap((week) => {
    const day = calendarDay(week.week);
    const value = roundWeek(lifted(Number(week.volume_kg).toFixed(3), units));
    if (value === 0) return [];
    return {
      label: formatShortDay(day, locale, notThisYear(day)),
      value,
      detail: t("progress.week_lifted", {
        day: formatDayMonth(day, locale, notThisYear(day)),
        lifted: liftedWords(t, value, units, locale),
      }),
    };
  });
  if (items.length === 0) return null;
  return (
    <Section title={title}>
      <Columns
        title={title}
        items={items}
        format={number.format}
        heads={[t("progress.col_week"), t(`progress.col_lifted_${units}`)]}
      />
    </Section>
  );
}

/** A week's weight keeps its decimal also from 10, as the picture has it ("16.8"). */
const roundWeek = (amount: number) => Math.round(amount * 10) / 10;

/** The six muscles with the most sets; the rest on request. */
function Muscles({ muscles }: { muscles: WallData["muscles"] }) {
  const { t, i18n } = useTranslation();
  const [all, setAll] = useState(false);
  const number = new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 1 });
  return (
    <Section title={t("progress.per_muscle")}>
      <HorizontalBars
        title={t("progress.per_muscle")}
        items={(all ? muscles : muscles.slice(0, MUSCLES)).map(({ muscle, sets }) => ({
          label: muscleName(muscle),
          value: Number(sets),
        }))}
        format={number.format}
      />
      {muscles.length > MUSCLES && (
        <button type="button" className="chart__toggle" onClick={() => setAll(!all)}>
          {all ? t("progress.show_fewer") : t("progress.all_muscles", { count: muscles.length })}
          <Icon name="chevron-right" />
        </button>
      )}
    </Section>
  );
}

/** A pair with nothing on one side compares nothing and is left out. */
function Balance({ balance }: { balance: WallData["balance"] }) {
  const { t } = useTranslation();
  const pairs = [
    ["push", "pull"],
    ["front", "back"],
  ] as const;
  const both = pairs.filter(([left, right]) => balance[left] > 0 && balance[right] > 0);
  if (both.length === 0) return null;
  return (
    <Section title={t("progress.balance")}>
      {both.map(([left, right]) => (
        <Split
          key={left}
          left={{ label: t(`progress.pair.${left}`), value: balance[left] }}
          right={{ label: t(`progress.pair.${right}`), value: balance[right] }}
        />
      ))}
    </Section>
  );
}
