// Swap the current exercise for one of its substitutes (spec §9.3). Sets already logged keep
// their exercise; the rest of the exercise is done as the substitute.
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";

import type { components } from "../../api/schema";
import { Button } from "../../components/Button";

type ExerciseSummary = components["schemas"]["ExerciseSummary"];

interface SwapSheetProps {
  name: string;
  substitutes: ExerciseSummary[];
  onPick: (slug: string) => void;
  onCancel: () => void;
}

export function SwapSheet({ name, substitutes, onPick, onCancel }: SwapSheetProps) {
  const { t } = useTranslation();
  const heading = useRef<HTMLHeadingElement>(null);
  // The sheet replaces what was there: move focus to it so keyboard and screen reader follow.
  useEffect(() => heading.current?.focus(), []);

  return (
    <div className="swap">
      <h2 ref={heading} tabIndex={-1} className="swap__heading">
        {t("workout.swap_heading", { name })}
      </h2>
      {substitutes.length === 0 ? (
        <p className="mute">{t("workout.swap_none")}</p>
      ) : (
        <ul className="swap__list">
          {substitutes.map((substitute) => (
            <li key={substitute.slug}>
              <Button block onClick={() => onPick(substitute.slug)}>
                {substitute.name}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <Button variant="secondary" onClick={onCancel}>
        {t("workout.cancel")}
      </Button>
    </div>
  );
}
