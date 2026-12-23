// "Nearly yours" (spec redesign §3): up to three lifts at least half way to their next plate.
import { useId } from "react";
import { useTranslation } from "react-i18next";

import type { Board } from "../../api/queries";
import { Plate } from "../../components/Plate";
import type { Units } from "../../lib/units";
import { formatPlateWeight } from "../workout/format";
import { liftName } from "./GoalPlate";

export function NearlyYours({ lifts, units }: { lifts: Board["nearly"]; units: Units }) {
  const { t, i18n } = useTranslation();
  const heading = useId();
  const weight = (value: string) => formatPlateWeight(Number(value), units, i18n.language);
  return (
    <section className="today__section today__nearly" aria-labelledby={heading}>
      <h2 id={heading} className="t-3">
        {t("today.nearly")}
      </h2>
      {/* Safari drops the list role from a list without bullets, so it is restated. */}
      {/* eslint-disable-next-line jsx-a11y/no-redundant-roles */}
      <ul className="today__nearly-list" role="list">
        {lifts.map((lift) => {
          const name = liftName(lift);
          const left = weight(lift.to_go);
          return (
            <li key={lift.slug} className="today-plate">
              <Plate
                size={84}
                state="next"
                value={new Intl.NumberFormat(i18n.language).format(Number(lift.next))}
                fraction={lift.fraction}
                label={t("plate.to_go_label", { name, weight: weight(lift.next), left })}
              />
              {/* The plate's text says both already. */}
              <span className="today-plate__name" aria-hidden="true">
                {name}
              </span>
              <span className="today-plate__note">{t("today.to_go", { left })}</span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
