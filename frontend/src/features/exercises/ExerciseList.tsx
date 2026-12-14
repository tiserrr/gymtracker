// /exercises: the library (spec §9.1). Search by name, filter by muscle, open an exercise for
// its cues, pictures and progress; or create a private one.
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useDeferredValue, useState } from "react";
import { useTranslation } from "react-i18next";

import { exerciseSearchQuery, musclesQuery } from "../../api/queries";
import { Button } from "../../components/Button";
import { ErrorState } from "../../components/ErrorState";
import { Page } from "../placeholders/Page";
import { muscleName } from "../plan/format";
import { CustomExerciseForm } from "./CustomExerciseForm";

export function ExerciseList() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [muscle, setMuscle] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const deferredQuery = useDeferredValue(query);
  const muscles = useQuery(musclesQuery);
  const results = useQuery(exerciseSearchQuery(deferredQuery, muscle));

  return (
    <Page title={t("exercises.heading")}>
      <div className="exercises">
        <div className="exercises__tools">
          <input
            type="search"
            className="library__search"
            placeholder={t("exercises.search")}
            aria-label={t("exercises.search")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <Button onClick={() => setCreating(true)}>{t("exercises.create")}</Button>
        </div>
        <div className="library__chips" role="group" aria-label={t("exercises.muscle_filter")}>
          {[null, ...(muscles.data ?? [])].map((m) => (
            <button key={m ?? "all"} type="button" aria-pressed={muscle === m} onClick={() => setMuscle(m)}>
              {m === null ? t("exercises.all_muscles") : muscleName(m)}
            </button>
          ))}
        </div>
        {results.isError && <ErrorState body={t("errors.network")} onRetry={() => void results.refetch()} />}
        <ul className="exercises__list" aria-label={t("exercises.results")} aria-busy={results.isFetching}>
          {(results.data ?? []).map((exercise) => (
            <li key={exercise.slug}>
              <Link to="/exercises/$slug" params={{ slug: exercise.slug }} className="exercises__link">
                <b>{exercise.name}</b>
                <span className="mute">
                  {[exercise.primary_muscles.map(muscleName).join(", "), exercise.is_custom ? t("exercises.custom") : ""]
                    .filter(Boolean)
                    .join(", ")}
                </span>
              </Link>
            </li>
          ))}
        </ul>
        {results.data?.length === 0 && <p className="mute">{t("exercises.no_match")}</p>}
      </div>
      {creating && (
        <CustomExerciseForm
          initialName={query.trim()}
          onClose={() => setCreating(false)}
          onCreated={(slug) => void navigate({ to: "/exercises/$slug", params: { slug } })}
        />
      )}
    </Page>
  );
}
