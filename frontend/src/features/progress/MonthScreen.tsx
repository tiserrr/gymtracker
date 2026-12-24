// The page of one past month (spec §6, pictures month-*): what it held in a sentence, the plates
// won, its wall, the lifts that grew the most and the heaviest day. Worked out by the server when
// opened. A section with nothing to say is left out with its heading.
import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";

import { monthQuery, noSuchMonth } from "../../api/progress";
import { meQuery } from "../../api/queries";
import type { components } from "../../api/schema";
import { buttonClass } from "../../components/Button";
import { WIDE } from "../../components/Dialog";
import { Icon } from "../../components/Icon";
import { Wall } from "../../components/Wall";
import { useMediaQuery } from "../../lib/useMediaQuery";
import { userDate } from "../../offline/today";
import { useUnits } from "../../lib/useUnits";
import { Page } from "../placeholders/Page";
import { gainWords, liftedAmount, liftedWords, monthName, monthTotals, shortDay } from "./format";
import { lastMonth, markMonthSeen } from "./monthSeen";
import { PastWorkouts, useDeletedWorkouts, useOpenWorkout } from "./PastWorkoutSheet";
import { Answer, Nothing, rowName, Section } from "./parts";
import { Collection } from "./PlatesView";

type MonthPage = components["schemas"]["MonthPage"];

const A_MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

export function MonthScreen() {
  const { t, i18n } = useTranslation();
  const { month = "" } = useParams({ strict: false });
  const units = useUnits();
  const user = useQuery(meQuery).data?.id;
  const page = useQuery(monthQuery(month));
  // A month deleted down to nothing has no page any more, whatever was shown before.
  const gone = noSuchMonth(page.error);
  const data = gone ? undefined : page.data;

  // Opened from anywhere, last month's page need not be announced on Today.
  useEffect(() => {
    if (user && data && data.month === lastMonth(userDate())) markMonthSeen(user, data.month);
  }, [user, data]);

  const back = (
    <Link
      to="/progress"
      search={{ view: "records" }}
      className="icon-button"
      aria-label={t("progress.back_records")}
    >
      <Icon name="back" />
    </Link>
  );
  let say: string | undefined;
  if (data) {
    const totals = monthTotals(t, data, units, i18n.language);
    const [most] = data.improved;
    say = most
      ? t("progress.month_grew", { totals, name: rowName(most) })
      : t("progress.month_say", { totals });
  }
  return (
    <Page
      title={!gone && A_MONTH.test(month) ? monthName(month, i18n.language) : t("nav.progress")}
      subtitle={say}
      back={back}
    >
      <div className="month-page">
        <PastWorkouts>
          {gone ? (
            <Nothing
              title={t("progress.no_month")}
              action={
                <Link to="/progress" search={{ view: "records" }} className={buttonClass("secondary")}>
                  {t("progress.to_records")}
                </Link>
              }
            />
          ) : (
            <Answer query={page}>{(data) => <Month data={data} />}</Answer>
          )}
        </PastWorkouts>
      </div>
    </Page>
  );
}

function Month({ data }: { data: MonthPage }) {
  const { t } = useTranslation();
  const units = useUnits();
  return (
    <>
      {data.plates.length > 0 && (
        <Section level={2} title={t("today.plates_won", { count: data.plates.length })}>
          <Collection plates={data.plates} units={units} />
        </Section>
      )}
      <MonthWall data={data} />
      <Improved lifts={data.improved} />
      <Heaviest day={data.heaviest} />
    </>
  );
}

function MonthWall({ data }: { data: MonthPage }) {
  const { t } = useTranslation();
  const wide = useMediaQuery(WIDE);
  const openWorkout = useOpenWorkout();
  const deleted = useDeletedWorkouts();
  const stacks = data.stacks.filter((stack) => !deleted.has(stack.session_id));
  if (stacks.length === 0) return null;
  const gone = data.stacks.filter((stack) => deleted.has(stack.session_id));
  const sets = gone.reduce((left, stack) => left - stack.blocks.length, data.sets);
  return (
    <Section level={2} title={t("progress.the_wall")} note={t("wall.sets", { count: sets })}>
      <div className="month-wall">
        <Wall
          stacks={stacks}
          block={wide ? 12 : 10}
          perRow={4}
          onOpen={(id) => {
            const { workout_name: name, date } = stacks.find((stack) => stack.session_id === id)!;
            openWorkout({ id, name, date });
          }}
        />
      </div>
    </Section>
  );
}

function Improved({ lifts }: { lifts: MonthPage["improved"] }) {
  const { t, i18n } = useTranslation();
  const units = useUnits();
  if (lifts.length === 0) return null;
  const title = t("progress.most_improved");
  // Whole percents; under a half, one decimal and 0.1 at least, so that a lift that went up never
  // reads "+0%".
  const percent = (value: number) =>
    new Intl.NumberFormat(i18n.language, { maximumFractionDigits: value < 0.5 ? 1 : 0 }).format(
      Math.max(value, 0.1),
    );
  return (
    <Section level={2} title={title}>
      {/* eslint-disable-next-line jsx-a11y/no-redundant-roles */}
      <ul className="compare-lifts month-improved" role="list" aria-label={title}>
        {lifts.map((lift) => (
          <li key={lift.slug}>
            <span className="compare-lifts__name">{rowName(lift)}</span>
            <span className="compare-lifts__range">
              {gainWords(t, lift.first, lift.now, units, i18n.language)}
            </span>
            <span className="compare-lifts__change">
              <b>+{percent(lift.percent)}%</b>
            </span>
          </li>
        ))}
      </ul>
    </Section>
  );
}

function Heaviest({ day }: { day: MonthPage["heaviest"] }) {
  const { t, i18n } = useTranslation();
  const units = useUnits();
  const deleted = useDeletedWorkouts();
  const amount = day ? liftedAmount(day.volume_kg, units) : 0;
  if (!day || amount === 0 || deleted.has(day.session_id)) return null;
  return (
    <Section level={2} title={t("progress.heaviest_day")}>
      <p>
        {t("progress.month_heaviest", {
          day: shortDay(day.day, i18n.language),
          name: day.workout_name,
          lifted: liftedWords(t, amount, units, i18n.language),
          sets: t("wall.sets", { count: day.sets }),
        })}
      </p>
    </Section>
  );
}
