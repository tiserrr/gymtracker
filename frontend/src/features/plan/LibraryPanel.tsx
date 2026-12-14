// The exercise library beside the week (mockup desktop-workspace.html, Plan, left panel): search,
// muscle filter chips, and a list where each exercise can be dragged into a workout or added
// with its button (the keyboard way). On the phone the same panel opens from "Add exercise".
import { useQuery } from "@tanstack/react-query";
import { useDeferredValue, useState } from "react";
import { useTranslation } from "react-i18next";

import { exerciseSearchQuery, type ExerciseSummary, musclesQuery } from "../../api/queries";
import { muscleName } from "./format";

/** The drag type for a library exercise (its slug). */
export const EXERCISE_DRAG = "application/x-gymtracker-exercise";

interface LibraryPanelProps {
  /** Where "Add" puts the exercise, in words ("Monday"), for the buttons' names. */
  targetName: string | null;
  onAdd: (exercise: ExerciseSummary) => void;
  /** Why adding is not possible right now (no workout yet, a group is full). */
  disabledReason?: string | null;
  className?: string;
}

export function LibraryPanel({
  targetName,
  onAdd,
  disabledReason = null,
  className,
}: LibraryPanelProps) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const [muscle, setMuscle] = useState<string | null>(null);
  const deferredQuery = useDeferredValue(query);
  const muscles = useQuery(musclesQuery);
  const results = useQuery(exerciseSearchQuery(deferredQuery, muscle));
  const disabled = disabledReason !== null || targetName === null;

  return (
    <section className={["library", className].filter(Boolean).join(" ")} aria-label={t("plan.library")}>
      <input
        type="search"
        className="library__search"
        placeholder={t("plan.search")}
        aria-label={t("plan.search")}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      <div className="library__chips" role="group" aria-label={t("plan.muscle_filter")}>
        {[null, ...(muscles.data ?? [])].map((m) => (
          <button
            key={m ?? "all"}
            type="button"
            aria-pressed={muscle === m}
            onClick={() => setMuscle(m)}
          >
            {m === null ? t("plan.all_muscles") : muscleName(m)}
          </button>
        ))}
      </div>
      {disabledReason && <p className="library__reason">{disabledReason}</p>}
      <ul className="library__list" aria-label={t("plan.results")} aria-busy={results.isFetching}>
        {(results.data ?? []).map((exercise) => (
          <li
            key={exercise.slug}
            draggable={!disabled}
            onDragStart={(event) => {
              event.dataTransfer.setData(EXERCISE_DRAG, exercise.slug);
              event.dataTransfer.effectAllowed = "copy";
            }}
          >
            <button
              type="button"
              className="library__item"
              disabled={disabled}
              aria-label={
                targetName
                  ? t("plan.add_to", { name: exercise.name, target: targetName })
                  : exercise.name
              }
              onClick={() => onAdd(exercise)}
            >
              <span>{exercise.name}</span>
              <span className="mute" aria-hidden="true">
                {"+"}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {results.data?.length === 0 && <p className="library__empty mute">{t("plan.no_match")}</p>}
      {results.isError && <p className="library__empty">{t("errors.network")}</p>}
    </section>
  );
}
