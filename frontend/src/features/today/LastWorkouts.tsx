// "Last two weeks" (spec redesign §3, §2.6): the last workouts as stacks of blocks.
import { useId } from "react";
import { useTranslation } from "react-i18next";

import type { Board } from "../../api/queries";
import { Wall } from "../../components/Wall";
import { useMediaQuery } from "../../lib/useMediaQuery";

/** From this width the left column takes six stacks of the larger blocks. */
const ROOMY = "(min-width: 1340px)";
/** The phone shows one stack fewer. */
const PHONE_STACKS = 5;

export function LastWorkouts({ stacks, large }: { stacks: Board["stacks"]; large: boolean }) {
  const { t } = useTranslation();
  const heading = useId();
  const roomy = useMediaQuery(ROOMY);
  return (
    <section className="today__section today__weeks" aria-labelledby={heading}>
      <h2 id={heading} className="t-3">
        {t("today.two_weeks")}
      </h2>
      <p className="today__section-note">{t("today.two_weeks_body")}</p>
      <Wall
        stacks={large ? stacks : stacks.slice(-PHONE_STACKS)}
        block={roomy ? 14 : 12}
        perRow={roomy ? 5 : 4}
      />
    </section>
  );
}
