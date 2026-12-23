// The exercise library beside the week (picture week-desktop, left): search, one muscle at a time,
// and a list where each exercise can be dragged into a workout or added by pressing it. On the
// phone the same panel opens from "Add exercise".
import { useQuery } from "@tanstack/react-query";
import { type Ref, useDeferredValue, useState } from "react";
import { useTranslation } from "react-i18next";

import { exerciseSearchQuery, type ExerciseSummary, musclesQuery } from "../../api/queries";
import { Icon } from "../../components/Icon";
import { Menu } from "../../components/Menu";
import { Photo } from "../../components/Photo";
import { photoSrc } from "../../components/photoCrops";
import { muscleName } from "./format";

/** The drag type for a library exercise (its slug). */
export const EXERCISE_DRAG = "application/x-gymtracker-exercise";
const PHOTO = 36;

interface LibraryPanelProps {
  /** Where an exercise goes, in words ("Monday"), for the buttons' names. */
  targetName: string | null;
  onAdd: (exercise: ExerciseSummary) => void;
  /** Why adding is not possible right now (no workout yet, a group is full). */
  disabledReason?: string | null;
  search?: Ref<HTMLInputElement>;
  /** The column's heading; in a sheet the title says it. */
  heading?: string;
}

export function LibraryPanel({
  targetName,
  onAdd,
  disabledReason = null,
  search,
  heading,
}: LibraryPanelProps) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const [muscle, setMuscle] = useState<string | null>(null);
  const deferredQuery = useDeferredValue(query);
  const muscles = useQuery(musclesQuery);
  const results = useQuery(exerciseSearchQuery(deferredQuery, muscle));
  const disabled = disabledReason !== null || targetName === null;

  return (
    <section className="library" aria-label={t("plan.library")}>
      <div className="library__head">
        {heading && <h2 className="week-column__title">{heading}</h2>}
        <Menu
          label={t("plan.muscle_filter")}
          trigger={muscle === null ? t("plan.all_muscles") : muscleName(muscle)}
          items={[null, ...(muscles.data ?? [])].map((m) => ({
            label: m === null ? t("plan.all_muscles") : muscleName(m),
            checked: m === muscle,
            onSelect: () => setMuscle(m),
          }))}
        />
      </div>
      <div className="library__search">
        <Icon name="search" />
        <input
          ref={search}
          type="search"
          className="library__input"
          placeholder={t("plan.search_short")}
          aria-label={t("plan.search")}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
      {disabledReason && <p className="library__note">{disabledReason}</p>}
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
              onClick={() => onAdd(exercise)}
            >
              <Photo
                slug={exercise.slug}
                name={exercise.name}
                src={photoSrc(exercise.slug, exercise.images)}
                size={PHOTO}
              />
              <span className="library__name" aria-hidden={targetName ? true : undefined}>
                {exercise.name}
              </span>
              {targetName && (
                <span className="visually-hidden">
                  {t("plan.add_to", { name: exercise.name, target: targetName })}
                </span>
              )}
            </button>
          </li>
        ))}
      </ul>
      {results.data?.length === 0 && <p className="library__note">{t("plan.no_match")}</p>}
      {results.isError && <p className="library__note">{t("errors.network")}</p>}
    </section>
  );
}
