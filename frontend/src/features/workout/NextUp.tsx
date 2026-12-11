// The tucked layer under the sheet: what comes next, and when opened, everything still to come
// and the way to finish early (mockup: "Next: Seated cable row · 11 min").
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "../../components/Button";
import { roundedMinutes } from "../../lib/time";
import { upcomingBlocks, type WorkoutState } from "./workoutMachine";

interface NextUpProps {
  state: WorkoutState;
  onFinish: () => void;
}

export function NextUp({ state, onFinish }: NextUpProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const upcoming = upcomingBlocks(state).map(({ block }) => ({
    id: block.id,
    name: block.members.map((m) => m.name).join(" + "),
    minutes: roundedMinutes(state.prepared.prediction.by_item[block.id] ?? 0),
  }));
  const first = upcoming[0];

  return (
    <aside className="next" aria-label={t("workout.coming_up")}>
      <button
        type="button"
        className="next__toggle"
        aria-expanded={open}
        aria-controls="next-list"
        onClick={() => setOpen(!open)}
      >
        <span>{first ? t("workout.next", { name: first.name }) : t("workout.last_exercise")}</span>
        {first && first.minutes > 0 && (
          <span className="num">{t("figures.minutes", { count: first.minutes })}</span>
        )}
      </button>
      <div id="next-list" className="next__body" hidden={!open}>
        {upcoming.length > 0 && (
          <ol className="next__list">
            {upcoming.map((item) => (
              <li key={item.id}>
                <span>{item.name}</span>
                {item.minutes > 0 && (
                  <span className="num mute">{t("figures.minutes", { count: item.minutes })}</span>
                )}
              </li>
            ))}
          </ol>
        )}
        <Button block onClick={onFinish}>
          {t("workout.finish")}
        </Button>
      </div>
    </aside>
  );
}
