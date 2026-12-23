// The words of the open plan's week (weekWords.ts), with today and the user's zone filled in.
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import { meQuery } from "../../api/queries";
import { useUserDate } from "../today/useUserDate";
import { usePlan } from "./planContext";
import type { Workout } from "./ops";
import { useTodaysAnswer } from "./useTodaysAnswer";
import { dayStates, dayWords, weekWords } from "./weekWords";

export function useWeekWords(long: boolean) {
  const { t, i18n } = useTranslation();
  const { plan } = usePlan();
  const { data: me } = useQuery(meQuery);
  const { today } = useTodaysAnswer();
  const date = useUserDate();
  const states = dayStates(today, plan.id);
  const doc = plan.document;
  return {
    subtitle: weekWords(
      t,
      {
        is_active: plan.is_active,
        followed_since: plan.followed_since,
        schedule: doc.schedule,
        workouts: (doc.workouts ?? []).length,
      },
      date,
      me?.settings.timezone ?? "UTC",
      i18n.language,
    ),
    lineOf: (workout: Workout) =>
      dayWords(
        t,
        {
          weekday: doc.schedule === "weekdays" ? workout.weekday : null,
          state: states.get(workout.id),
          seconds: plan.prediction.workouts[workout.id]?.total_s ?? 0,
        },
        i18n.language,
        long,
      ),
  };
}
