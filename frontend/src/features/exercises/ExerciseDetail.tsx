// /exercises/$slug: one exercise (spec §9.1, §9.7). Your progress with it comes first, then how
// to do it: pictures, cues, instructions, and what to do instead (with the reason).
// On a computer the two sit side by side.
import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { type ExerciseDetail as Detail, exerciseQuery } from "../../api/queries";
import { ApiErrorClass } from "../../api/client";
import { EmptyState } from "../../components/EmptyState";
import { ErrorState } from "../../components/ErrorState";
import { Page } from "../placeholders/Page";
import { muscleName, slugWords } from "../plan/format";
import { ExerciseProgress } from "../progress/ExerciseProgress";
import { equipmentName } from "./equipment";

export function ExerciseDetail() {
  const { t } = useTranslation();
  const { slug } = useParams({ strict: false }) as { slug: string };
  const exercise = useQuery(exerciseQuery(slug));
  // A deleted custom exercise has no library row, but its history is still served.
  const gone = exercise.error instanceof ApiErrorClass && exercise.error.status === 404;
  const name = exercise.data?.name ?? slugWords(slug);

  return (
    <Page title={name}>
      <div className="exercise">
        <section className="exercise__progress" aria-labelledby="progress-heading">
          <h2 id="progress-heading" className="visually-hidden">
            {t("exercises.progress_heading")}
          </h2>
          <ExerciseProgress slug={slug} name={name} />
        </section>
        <div className="exercise__about">
          {exercise.data && <About exercise={exercise.data} />}
          {exercise.isError && !gone && (
            <ErrorState body={t("errors.network")} onRetry={() => void exercise.refetch()} />
          )}
          {gone && <EmptyState title={t("errors.not_found")} />}
          <Link to="/exercises" className="settings__link">
            {t("exercises.back")}
          </Link>
        </div>
      </div>
    </Page>
  );
}

function About({ exercise }: { exercise: Detail }) {
  const { t } = useTranslation();
  return (
    <>
      <dl className="exercise__facts">
        <div>
          <dt>{t("exercises.primary")}</dt>
          <dd>{exercise.primary_muscles.map(muscleName).join(", ")}</dd>
        </div>
        {exercise.secondary_muscles.length > 0 && (
          <div>
            <dt>{t("exercises.secondary")}</dt>
            <dd>{exercise.secondary_muscles.map(muscleName).join(", ")}</dd>
          </div>
        )}
        <div>
          <dt>{t("exercises.equipment")}</dt>
          <dd>{equipmentName(t, exercise.equipment)}</dd>
        </div>
      </dl>
      {exercise.is_unilateral && <p className="mute">{t("exercises.one_sided")}</p>}
      <Pictures exercise={exercise} />
      {exercise.cues.length > 0 && (
        <section>
          <h2 className="section-title">{t("exercises.cues_heading")}</h2>
          <ul className="exercise__list">
            {exercise.cues.map((cue) => (
              <li key={cue}>{cue}</li>
            ))}
          </ul>
        </section>
      )}
      {exercise.instructions.length > 0 && (
        <section>
          <h2 className="section-title">{t("exercises.instructions_heading")}</h2>
          <ol className="exercise__list">
            {exercise.instructions.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
        </section>
      )}
      {exercise.substitutions.length > 0 && (
        <section>
          <h2 className="section-title">{t("exercises.substitutes_heading")}</h2>
          <ul className="exercise__subs">
            {exercise.substitutions.map((sub) => (
              <li key={sub.slug}>
                <Link to="/exercises/$slug" params={{ slug: sub.slug }} className="settings__link">
                  {sub.name}
                </Link>
                {sub.reason && <p className="mute">{sub.reason}</p>}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

/** Library pictures, served from /media/. One that fails to load is left out. */
function Pictures({ exercise }: { exercise: Detail }) {
  const { t } = useTranslation();
  const [failed, setFailed] = useState<string[]>([]);
  const shown = exercise.images.filter((path) => !failed.includes(path));
  if (shown.length === 0) return null;
  return (
    <div className="exercise__pictures">
      {shown.map((path, index) => (
        <img
          key={path}
          src={`/media/${path}`}
          alt={t("exercises.image_alt", { name: exercise.name, n: index + 1 })}
          loading="lazy"
          onError={() => setFailed((list) => [...list, path])}
        />
      ))}
    </div>
  );
}
