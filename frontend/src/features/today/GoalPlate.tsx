// The big plate on Today (spec redesign §3): the lift of today nearest its next plate, else the
// next "workouts done" plate. Its words and weights are those of the plate on Lift.
import { useTranslation } from "react-i18next";

import type { Board } from "../../api/queries";
import { Plate } from "../../components/Plate";
import type { Units } from "../../lib/units";
import { formatPlateWeight } from "../workout/format";
import { readableSlug } from "./workoutList";

type Goal = Board["goal"];

/** A lift's name as stored; one deleted from the library has only its slug. */
export function liftName(lift: { name: string | null; slug: string | null }): string {
  return lift.name ?? readableSlug(lift.slug ?? "");
}

interface GoalPlateProps {
  goal: Goal;
  units: Units;
  large: boolean;
  /** Instead of Today's own size. */
  size?: number;
  /** The plate alone, without the words under it (the first day). */
  bare?: boolean;
}

export function GoalPlate({ goal, units, large, size, bare = false }: GoalPlateProps) {
  const { t, i18n } = useTranslation();
  const lift = goal.family === "weight";
  const number = (value: string) =>
    new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 2 }).format(Number(value));
  const weight = (value: string) => formatPlateWeight(Number(value), units, i18n.language);

  // The first plate of all has its own name (picture new-account-phone).
  const first = !lift && Number(goal.next) === 1;
  const name = lift
    ? liftName(goal)
    : t(first ? "today.first_workout" : "today.workouts_plate");
  const left = lift ? weight(goal.to_go) : t("reward.workouts", { count: Number(goal.to_go) });
  const value = lift ? weight(goal.next) : number(goal.next);
  const label = lift
    ? t("plate.to_go_label", { name, weight: value, left })
    : t("today.milestone_label", {
        name: first ? name : t("reward.workouts", { count: Number(goal.next) }),
        left,
      });
  // Nothing done yet is not said (spec §1: no zero).
  const now =
    Number(goal.now) > 0
      ? lift
        ? weight(goal.now)
        : t("reward.workouts", { count: Number(goal.now) })
      : null;

  return (
    <>
      <Plate
        size={size ?? (large ? 400 : 236)}
        state="next"
        name={name}
        value={value}
        fraction={goal.fraction}
        label={label}
      />
      {!bare && <p className="today__to-go">{t("today.to_go", { left })}</p>}
      {!bare && now && (
        <p className="today__now">
          {large
            ? t("today.now_reach", { now, next: number(goal.next) })
            : t("today.now", { now })}
        </p>
      )}
    </>
  );
}
