// The person's own history with one exercise, on its page (spec §9.7, pictures exercise-*): the
// next plate and the best set, the heaviest set over all time and a way to Progress. A lift never
// done has none of it.
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

import { type ExerciseProgress, exerciseProgressQuery } from "../../api/progress";
import { meQuery } from "../../api/queries";
import { LineChart } from "../../components/charts/LineChart";
import { WIDE } from "../../components/Dialog";
import { Icon } from "../../components/Icon";
import { Plate } from "../../components/Plate";
import { useMediaQuery } from "../../lib/useMediaQuery";
import type { Units } from "../../lib/units";
import { formatPlateWeight } from "../workout/format";
import { fullSet, heldSentence, plateNumber } from "./format";
import { series } from "./LiftStrength";
import { formatterFor, plainMeasures } from "./measures";
import { Answer } from "./parts";

export function ExerciseSummary({ slug, name }: { slug: string; name: string }) {
  const { t } = useTranslation();
  const query = useQuery(exerciseProgressQuery(slug));
  if (query.data?.sessions.length === 0) return null;
  return (
    <section className="exercise__progress" aria-labelledby="progress-heading">
      <h2 id="progress-heading" className="visually-hidden">
        {t("exercises.progress_heading")}
      </h2>
      <Answer query={query}>{(data) => <Summary slug={slug} name={name} data={data} />}</Answer>
    </section>
  );
}

function Summary({ slug, name, data }: { slug: string; name: string; data: ExerciseProgress }) {
  const { t } = useTranslation();
  const me = useQuery(meQuery).data;
  const units: Units = me?.settings.units === "lb" ? "lb" : "kg";
  return (
    <>
      <NextAndBest name={name} data={data} units={units} consent={me?.health_consent === true} />
      <Chart name={name} data={data} units={units} />
      <Link to="/progress" search={{ view: "strength", period: "all", lift: slug }} className="exercise__open">
        {t("exercises.open_in_progress")}
        <Icon name="chevron-right" />
      </Link>
    </>
  );
}

interface PartProps {
  name: string;
  data: ExerciseProgress;
  units: Units;
}

/** The plate and, beside it, how far it is; else the best set says it. */
function NextAndBest({ name, data, units, consent }: PartProps & { consent: boolean }) {
  const { t, i18n } = useTranslation();
  const wide = useMediaQuery(WIDE);
  const locale = i18n.language;
  const { goal, held, has_plate, best, records_count } = data;
  const size = wide ? 126 : 96;
  const weight = (value: string) => formatPlateWeight(Number(value), units, locale);
  const bestSet = t("exercises.best_set", { best: fullSet(t, best!, units, locale) });
  const bests = records_count > 0 ? t("progress.bests", { count: records_count }) : null;
  // Held: the best set heads, and under it why the weight stays.
  const under = goal
    ? [bestSet, bests]
    : held && has_plate
      ? [heldSentence(t, held, consent)]
      : [bests];
  const said = under
    .flatMap((line) => (line ? [line.endsWith(".") ? line : `${line}.`] : []))
    .join(" ");
  return (
    <div className="exercise__next">
      {goal ? (
        <Plate
          size={size}
          state="next"
          name={name}
          value={wide ? weight(goal.next) : plateNumber(goal.next, locale)}
          fraction={goal.fraction}
          label={t("plate.to_go_label", { name, weight: weight(goal.next), left: weight(goal.to_go) })}
        />
      ) : (
        has_plate && <Plate size={size} state="plain" label={t("plate.held_label")} />
      )}
      <div>
        <h3 className="t-3">
          {goal ? t("progress.to_the", { left: weight(goal.to_go), next: plateNumber(goal.next, locale) }) : bestSet}
        </h3>
        {said && <p className="exercise__said">{said}</p>}
      </div>
    </div>
  );
}

/** The heaviest set over all time (reps, seconds or metres without weight), from two sessions. */
function Chart({ name, data, units }: PartProps) {
  const { t, i18n } = useTranslation();
  const weighted = data.sessions.some((session) => session.heaviest_kg !== null);
  const measure = weighted ? "heaviest" : plainMeasures(data.points, data.measure)[0];
  if (!measure) return null;
  const points = series(data, measure, units);
  if (points.length < 2) return null;
  const number = new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 3 });
  const measureName = t(`progress.measure.${measure}`);
  return (
    <div className="exercise__chart">
      <h3 className="t-3">{measureName}</h3>
      <LineChart
        title={t("progress.chart_title", { name, measure: measureName })}
        points={points}
        format={formatterFor(t, measure, units, i18n.language)}
        formatAxis={number.format}
      />
    </div>
  );
}
