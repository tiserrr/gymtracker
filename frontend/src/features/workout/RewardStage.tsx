// The reward on Rest (spec §4.2, pictures rest-phone and rest-won-phone): the plate the round
// just done won, or the ring of the next plate grown by it, with one line under it. A round
// without a goal (no weight, a held lift, totals not known yet) shows the sets done instead.
// While `landing`, the ring lands from where it stood before the round (800 ms, spec §2.8);
// the caller decides when that is, so it plays once per rest.
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";

import { Plate } from "../../components/Plate";
import type { Goal } from "../../lib/plates";
import type { Units } from "../../lib/units";
import { formatPlateWeight } from "./format";
import type { Plate as WonPlate, Reward } from "./rewards";

/** As drawn on a phone; on the desktop CSS draws it at 360 (picture rest-desktop). */
const PHONE_PLATE = 164;

interface RewardStageProps {
  reward: Reward;
  /** Working sets done and to do in the whole workout, for a round without a goal. */
  work: { done: number; total: number };
  units: Units;
  landing: boolean;
}

/** How a plate's value is written: "80 kg"; "25 workouts"; "10 tonnes" (on the plate "10 t"). */
export function plateWords(
  t: TFunction,
  family: Goal["family"],
  value: number,
  units: Units,
  locale: string,
): { said: string; lettered: string } {
  if (family === "weight") {
    const weight = formatPlateWeight(value, units, locale);
    return { said: weight, lettered: weight };
  }
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(value);
  if (family === "workouts") {
    return { said: t("reward.workouts", { count: value }), lettered: number };
  }
  const said = t(units === "kg" ? "reward.lifted_kg" : "reward.lifted_lb", { count: number });
  return { said, lettered: units === "kg" ? t("reward.lifted_short_kg", { count: number }) : said };
}

/** A won plate's text equivalent: "Romanian deadlift, 80 kg plate, won", "25 workouts plate, won". */
export function wonLabel(t: TFunction, plate: WonPlate, said: string): string {
  return plate.name
    ? t("plate.won_label", { name: plate.name, weight: said })
    : t("reward.milestone_won_label", { name: said });
}

/** Where the ring stood before the round, if it is the same goal; else it grows from empty. */
export function before(goalBefore: Goal | null, next: number): number {
  return goalBefore !== null && goalBefore.next === next ? goalBefore.fraction : 0;
}

/** The highest plate won is drawn large; any others of the round are named under it. */
function WonStage({ plate, reward, units, landing }: { plate: WonPlate } & RewardStageProps) {
  const others = reward.plates.slice(1);
  const { t, i18n } = useTranslation();
  const words = plateWords(t, plate.family, plate.value, units, i18n.language);
  // A weight plate carries its lift's name; a milestone its own ("25 workouts").
  const name = plate.name ?? words.said;
  return (
    <>
      <Plate
        size={PHONE_PLATE}
        state="won"
        name={name}
        value={words.lettered}
        from={landing ? before(reward.goalBefore, plate.value) : undefined}
        label={wonLabel(t, plate, words.said)}
      />
      <p className="rest__caption">{t("reward.won", { weight: words.said })}</p>
      {others.length > 0 && (
        <p className="rest__also">
          {t("reward.also", {
            plates: others
              .map((other) => {
                const said = plateWords(t, other.family, other.value, units, i18n.language).said;
                return other.name ? t("reward.lift_plate", { name: other.name, weight: said }) : said;
              })
              .join(t("reward.list_joiner")),
          })}
        </p>
      )}
    </>
  );
}

export function RewardStage(props: RewardStageProps) {
  const { reward, work, units, landing } = props;
  const { t, i18n } = useTranslation();
  const won = reward.plates[0];
  let stage;
  if (won) {
    stage = <WonStage plate={won} {...props} />;
  } else if (reward.goal) {
    const goal = reward.goal;
    const weight = plateWords(t, goal.family, goal.next, units, i18n.language).said;
    const left = plateWords(t, goal.family, goal.toGo, units, i18n.language).said;
    stage = (
      <>
        <Plate
          size={PHONE_PLATE}
          state="next"
          top={t("plate.next_plate")}
          value={plateWords(t, goal.family, goal.next, units, i18n.language).lettered}
          fraction={goal.fraction}
          from={landing ? before(reward.goalBefore, goal.next) : undefined}
          label={t("reward.to_go_label", { weight, left })}
        />
        <p className="rest__caption">{t("reward.to_go", { weight, left })}</p>
      </>
    );
  } else {
    const share = (done: number) => (work.total > 0 ? done / work.total : 0);
    const counts = { done: work.done, total: work.total };
    stage = (
      <Plate
        size={PHONE_PLATE}
        state="work"
        top={t("plate.sets_done")}
        value={t("plate.sets_done_value", counts)}
        fraction={share(work.done)}
        from={landing ? share(work.done - reward.blocks.length) : undefined}
        label={t("plate.sets_done_label", counts)}
      />
    );
  }
  return <div className="rest__reward">{stage}</div>;
}
