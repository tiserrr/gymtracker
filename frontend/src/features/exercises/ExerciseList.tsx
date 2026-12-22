// /exercises: the library (exercises-*, spec §9.1). Search by name, filter by muscle, open an
// exercise for its cues, pictures and progress; or create a private one. Rows have the photo,
// the name and the main muscle; two columns on a computer.
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useDeferredValue, useState } from "react";
import { useTranslation } from "react-i18next";

import { ApiErrorClass, NETWORK_ERROR } from "../../api/client";
import { exerciseSearchQuery, type ExerciseSummary, musclesQuery } from "../../api/queries";
import { Button, IconButton } from "../../components/Button";
import { WIDE } from "../../components/Dialog";
import { ErrorState } from "../../components/ErrorState";
import { Icon } from "../../components/Icon";
import { Photo } from "../../components/Photo";
import { photoSrc } from "../../components/photoCrops";
import { Row } from "../../components/Row";
import { Segmented } from "../../components/Segmented";
import { useMediaQuery } from "../../lib/useMediaQuery";
import { Page } from "../placeholders/Page";
import { muscleList, muscleName } from "../plan/format";
import { CustomExerciseForm } from "./CustomExerciseForm";

const ALL = "all";

export function ExerciseList() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const wide = useMediaQuery(WIDE);
  const [query, setQuery] = useState("");
  const [muscle, setMuscle] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const deferredQuery = useDeferredValue(query);
  const muscles = useQuery(musclesQuery);
  // A new search keeps the rows it had until its answer comes.
  const results = useQuery({
    ...exerciseSearchQuery(deferredQuery, muscle),
    placeholderData: keepPreviousData,
  });

  // Nothing to show at all: the whole screen says so (no-connection-phone when it is the
  // connection, a plain "something went wrong" otherwise).
  if (results.isError && !results.data) {
    const offline = results.error instanceof ApiErrorClass && results.error.code === NETWORK_ERROR;
    return (
      <div className="frame frame--whole">
        <ErrorState
          whole
          headingLevel={1}
          title={t(offline ? "errors.offline_title" : "errors.heading")}
          body={t(offline ? "errors.offline_body" : "errors.unknown")}
          onRetry={() => void results.refetch()}
        />
      </div>
    );
  }

  const create = () => setCreating(true);
  const list = results.data ?? [];
  // On a computer the rows fill the first column, then the second.
  const half = Math.ceil(list.length / 2);

  return (
    <Page
      title={t("exercises.heading")}
      tools={
        wide ? (
          <Button size="small" onClick={create}>
            {t("exercises.create")}
          </Button>
        ) : (
          <IconButton icon="plus" label={t("exercises.create")} onClick={create} />
        )
      }
    >
      <div className="library-tools">
        <label className="search">
          <Icon name="search" />
          <input
            type="search"
            className="search__input"
            placeholder={t("exercises.search")}
            aria-label={t("exercises.search")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <Segmented
          scroll
          label={t("exercises.muscle_filter")}
          value={muscle ?? ALL}
          onChange={(value) => setMuscle(value === ALL ? null : value)}
          options={[
            { value: ALL, label: t("exercises.all_muscles") },
            ...(muscles.data ?? []).map((m) => ({ value: m, label: muscleName(m) })),
          ]}
        />
      </div>
      {results.isError && (
        <ErrorState body={t("errors.network")} onRetry={() => void results.refetch()} />
      )}
      <ul
        className="exercise-rows"
        aria-label={t("exercises.results")}
        aria-busy={results.isFetching}
        style={{ gridTemplateRows: `repeat(${Math.max(half, 1)}, auto)` }}
      >
        {list.map((exercise, index) => (
          <li key={exercise.slug} className={index === half ? "exercise-rows__top" : undefined}>
            <ExerciseRow exercise={exercise} />
          </li>
        ))}
      </ul>
      {results.data?.length === 0 && <p className="exercise-rows__none">{t("exercises.no_match")}</p>}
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

function ExerciseRow({ exercise }: { exercise: ExerciseSummary }) {
  const { t } = useTranslation();
  const muscles = muscleList(exercise.primary_muscles);
  return (
    <Row
      to={{ to: "/exercises/$slug", params: { slug: exercise.slug } }}
      leading={
        <Photo slug={exercise.slug} name={exercise.name} src={photoSrc(exercise.slug, exercise.images)} size={44} />
      }
      title={exercise.name}
      detail={[muscles, exercise.is_custom ? t("exercises.custom") : ""].filter(Boolean).join(", ")}
      trailing={<Icon name="chevron-right" />}
    />
  );
}
