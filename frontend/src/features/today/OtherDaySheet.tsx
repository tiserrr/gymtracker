// Other day (spec redesign §3, picture today-other-day-phone): every workout of the plan with
// where it stands this week; choosing one starts it. The workout on Today has a tick.
// `WorkoutChoices` is the list alone, which Today shows on a later day without signal.
import { useTranslation } from "react-i18next";

import type { Today } from "../../api/queries";
import { Icon } from "../../components/Icon";
import { Row } from "../../components/Row";
import { Sheet } from "../../components/Sheet";
import { roundedMinutes } from "../../lib/time";
import { dayName, weekdayName } from "./weekLine";

type WeekWorkout = Today["week"][number];

/** What can be done first comes first: today's, then waiting, then later, then done. */
const ORDER: Record<WeekWorkout["state"], number> = {
  today: 0,
  waiting: 1,
  upcoming: 2,
  open: 3,
  done: 4,
};

interface WorkoutChoicesProps {
  week: WeekWorkout[];
  /** The workout Today shows, if any. */
  current: string | null;
  locale: string;
  /** A workout is being started: further choices are ignored. */
  busy: boolean;
  onStart: (workoutId: string) => void;
}

export function WorkoutChoices({ week, current, locale, busy, onStart }: WorkoutChoicesProps) {
  const { t } = useTranslation();

  const stateOf = (w: WeekWorkout): string | null => {
    switch (w.state) {
      case "today":
        return t("today.other_day.today");
      case "waiting":
        return t("today.other_day.waiting");
      case "done":
        return w.done_on ? t("today.other_day.done", { day: dayName(w.done_on, locale) }) : null;
      default:
        return w.weekday === null ? null : weekdayName(w.weekday, locale);
    }
  };

  const sorted = [...week].sort((a, b) => ORDER[a.state] - ORDER[b.state]);
  return (
    <ul className="other-day" aria-busy={busy || undefined}>
      {sorted.map((w) => {
        const minutes = t("today.other_day.minutes", { count: roundedMinutes(w.predicted_s) });
        const state = stateOf(w);
        return (
          <li key={w.workout_id}>
            <Row
              title={w.name}
              detail={state ? t("today.other_day.detail", { state, minutes }) : minutes}
              trailing={w.workout_id === current ? <Icon name="tick" /> : undefined}
              current={w.workout_id === current}
              onClick={() => {
                if (!busy) onStart(w.workout_id);
              }}
            />
          </li>
        );
      })}
    </ul>
  );
}

export function OtherDaySheet({
  onClose,
  ...choices
}: WorkoutChoicesProps & { onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <Sheet title={t("today.other_day.title")} onClose={onClose}>
      <WorkoutChoices {...choices} />
    </Sheet>
  );
}
