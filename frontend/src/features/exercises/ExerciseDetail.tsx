// /exercises/$slug: one exercise (exercise-*, spec §9.1, §9.7). On the phone the photos come
// first, then your progress with it, then how to do it: cues, steps, details and what to do
// instead. On a computer the progress is the left column and the rest the right. (Plan 4 puts
// the exercise's plate beside the progress.)
import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { ApiErrorClass, NETWORK_ERROR } from "../../api/client";
import { type ExerciseDetail as Detail, exerciseQuery } from "../../api/queries";
import { buttonClass } from "../../components/Button";
import { WIDE } from "../../components/Dialog";
import { EmptyState } from "../../components/EmptyState";
import { ErrorState } from "../../components/ErrorState";
import { Icon } from "../../components/Icon";
import { MAX_PHOTO, Photo } from "../../components/Photo";
import { mediaUrl, photoSrc } from "../../components/photoCrops";
import { Row } from "../../components/Row";
import { useMediaQuery } from "../../lib/useMediaQuery";
import { Page } from "../placeholders/Page";
import { muscleList, slugWords } from "../plan/format";
import { ExerciseProgress } from "../progress/ExerciseProgress";
import { equipmentName } from "./equipment";

export function ExerciseDetail() {
  const { t } = useTranslation();
  const wide = useMediaQuery(WIDE);
  const { slug } = useParams({ strict: false }) as { slug: string };
  const exercise = useQuery(exerciseQuery(slug));
  const code = exercise.error instanceof ApiErrorClass ? exercise.error : null;
  // A deleted custom exercise has no library row, but its history is still served.
  const gone = code?.status === 404;
  const offline = code?.code === NETWORK_ERROR;
  const name = exercise.data?.name ?? slugWords(slug);

  // Without a connection and nothing kept, the whole screen says so (no-connection-phone).
  if (offline && !exercise.data) {
    return (
      <div className="frame frame--whole">
        <ErrorState
          whole
          headingLevel={1}
          title={t("errors.offline_title")}
          body={t("errors.offline_body")}
          onRetry={() => void exercise.refetch()}
        />
      </div>
    );
  }

  const back = wide ? (
    <Link to="/exercises" className={buttonClass("secondary", "small")}>
      {t("exercises.back")}
    </Link>
  ) : (
    <Link to="/exercises" className="icon-button" aria-label={t("exercises.back")}>
      <Icon name="back" />
    </Link>
  );

  return (
    <Page title={name} back={back}>
      <div className="exercise">
        {exercise.data && <Photos exercise={exercise.data} />}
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
        </div>
      </div>
    </Page>
  );
}

/** A section of the right column: a Title 3 heading and its content. */
function Part({ heading, children }: { heading: string; children: ReactNode }) {
  return (
    <section className="exercise__part">
      <h2 className="t-3">{heading}</h2>
      <div className="exercise__part-body">{children}</div>
    </section>
  );
}

function About({ exercise }: { exercise: Detail }) {
  const { t } = useTranslation();
  const details: [string, string][] = [
    [t("exercises.primary"), muscleList(exercise.primary_muscles)],
    ...(exercise.secondary_muscles.length > 0
      ? [[t("exercises.secondary"), muscleList(exercise.secondary_muscles)] as [string, string]]
      : []),
    [t("exercises.equipment"), equipmentName(t, exercise.equipment)],
  ];
  return (
    <>
      {exercise.cues.length > 0 && (
        <Part heading={t("exercises.cues_heading")}>
          <ul className="exercise__cues">
            {exercise.cues.map((cue) => (
              <li key={cue}>{cue}</li>
            ))}
          </ul>
        </Part>
      )}
      {exercise.instructions.length > 0 && (
        <Part heading={t("exercises.instructions_heading")}>
          <ol className="exercise__steps">
            {exercise.instructions.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
        </Part>
      )}
      <Part heading={t("exercises.details_heading")}>
        <dl className="exercise__details">
          {details.map(([term, value]) => (
            <div key={term}>
              <dt>{term}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        {exercise.is_unilateral && <p className="exercise__note">{t("exercises.one_sided")}</p>}
      </Part>
      {exercise.substitutions.length > 0 && (
        <Part heading={t("exercises.substitutes_heading")}>
          <ul className="exercise__instead">
            {exercise.substitutions.map((sub) => (
              <li key={sub.slug}>
                <Substitute slug={sub.slug} name={sub.name} reason={sub.reason} />
              </li>
            ))}
          </ul>
        </Part>
      )}
    </>
  );
}

/** A substitute with its photo, which comes with its own library row (kept for the session). */
function Substitute({ slug, name, reason }: { slug: string; name: string; reason: string | null }) {
  const images = useQuery(exerciseQuery(slug)).data?.images ?? [];
  return (
    <Row
      to={{ to: "/exercises/$slug", params: { slug } }}
      leading={<Photo slug={slug} name={name} src={photoSrc(slug, images)} size={44} />}
      title={name}
      detail={reason ?? undefined}
      trailing={<Icon name="chevron-right" />}
    />
  );
}

/** The library pictures, black and white squares. One that fails to load shows the disc. */
function Photos({ exercise }: { exercise: Detail }) {
  const { t } = useTranslation();
  if (exercise.images.length === 0) return null;
  return (
    <div className="exercise__photos">
      {exercise.images.map((path, index) => (
        <Photo
          key={path}
          // Both pictures, each centred at full height: here the scene matters, not one detail.
          slug={null}
          src={mediaUrl(path)}
          name={exercise.name}
          size={MAX_PHOTO}
          alt={t("exercises.image_alt", { name: exercise.name, n: index + 1 })}
        />
      ))}
    </div>
  );
}
