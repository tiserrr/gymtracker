// The plates won, newest first (spec redesign §3): a row to scroll on the phone, a grid on the
// desktop, with "See all" to Progress.
import { Link } from "@tanstack/react-router";
import { useId } from "react";
import { useTranslation } from "react-i18next";

import type { Board } from "../../api/queries";
import { Icon } from "../../components/Icon";
import { Plate } from "../../components/Plate";
import type { Units } from "../../lib/units";
import { plateWords, wonLabel } from "../workout/RewardStage";
import { liftName } from "./GoalPlate";

/** The phone's row holds the newest few; the grid all that were sent. */
const PHONE_PLATES = 5;

interface PlatesWonProps {
  plates: Board["plates"];
  total: number;
  units: Units;
  large: boolean;
}

export function PlatesWon({ plates, total, units, large }: PlatesWonProps) {
  const { t, i18n } = useTranslation();
  const heading = useId();
  return (
    <section className="today__section today__won" aria-labelledby={heading}>
      <div className="today__section-head">
        <h2 id={heading} className="t-3">
          {t("today.plates_won", { count: total })}
        </h2>
        <Link to="/progress" search={{ view: "plates" }} className="today__all">
          {t("today.see_all")}
          <Icon name="chevron-right" />
        </Link>
      </div>
      {/* A row that scrolls must take the focus, for the keyboard. Safari drops the list role
          from a list without bullets, so it is restated. */}
      {/* eslint-disable-next-line jsx-a11y/no-redundant-roles */}
      <ul
        className="today__won-list"
        role="list"
        tabIndex={large ? undefined : 0}
        aria-labelledby={heading}
      >
        {(large ? plates : plates.slice(0, PHONE_PLATES)).map((plate) => {
          const value = Number(plate.value);
          const words = plateWords(t, plate.family, value, units, i18n.language);
          const name = plate.family === "weight" ? liftName(plate) : null;
          const caption =
            name ??
            (plate.family === "workouts" && value === 1 ? t("today.first_workout") : words.said);
          return (
            <li key={`${plate.family}|${plate.slug}|${plate.value}`} className="today-plate">
              <Plate
                size={84}
                state="won"
                value={new Intl.NumberFormat(i18n.language).format(value)}
                label={wonLabel(t, { ...plate, value, name }, name ? words.said : caption)}
              />
              <span className="today-plate__name" aria-hidden="true">
                {caption}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
