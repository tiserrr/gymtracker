// What agents changed, to look at and to answer (redesign spec §8.1; pictures change-review-*): why,
// what is different now, Undo and Keep. A sheet over Today and the phone's week (`ReviewSheet`);
// beside the week on a computer (`ReviewWeek`). An agent's name and its reason are a stranger's
// words: they stand here as text and nothing else.
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { type AgentChange, planQuery } from "../../api/queries";
import { Button } from "../../components/Button";
import { Photo } from "../../components/Photo";
import { photoSrc } from "../../components/photoCrops";
import { Sheet } from "../../components/Sheet";
import { useReader } from "../agents/parts";
import { exerciseIn, moment } from "../agents/words";
import { joinNames } from "../workout/format";
import { type ChangeRow, changesSentence, groupsOf } from "./agentChanges";
import { type ChangeWords, lineUnderName, placeNames } from "./changeWords";
import { describeId } from "./format";
import { useExercises } from "./planContext";
import { UndoConflict } from "./UndoConflict";
import { type Outcome, useChangeReview, useFollowedBefore } from "./useChangeReview";

export type Review = ReturnType<typeof useChangeReview>;

/**
 * Where the focus goes once a review is gone: back to the line it was opened from, or, when that
 * was answered and is gone too, to the page's title.
 */
export function useAfterReview() {
  const [gone, setGone] = useState<{ how: "closed" | "answered" } | null>(null);
  useEffect(() => {
    if (!gone) return;
    const line = gone.how === "closed" && document.querySelector<HTMLElement>(".agent-line__open");
    const target = line || document.querySelector<HTMLElement>("h1");
    if (target && !line) target.tabIndex = -1;
    target?.focus({ preventScroll: true });
  }, [gone]);
  return (how: "closed" | "answered") => setGone({ how });
}

/** The picture, the exercise and what is different about it. */
function Row({ row, words, change }: { row: ChangeRow; words: ChangeWords; change: AgentChange }) {
  const { t } = useTranslation();
  const said = row.lines.map((line) => lineUnderName(line, words));
  const [slug] = row.slugs;
  if (!slug)
    return (
      <li className="review__row review__row--plain">
        {said.map((text) => (
          <p key={text}>{text}</p>
        ))}
      </li>
    );
  const names = row.slugs.map((one) => words.exercise(one).name);
  const images = change.exercises.find((exercise) => exercise.slug === slug)?.images ?? [];
  return (
    <li className="review__row">
      <Photo slug={slug} name={names[0]!} src={photoSrc(slug, images)} size={48} />
      <div className="review__text">
        <p className="review__name">{joinNames(t, names)}</p>
        {said.map((text) => (
          <p key={text} className="review__detail">
            {text}
          </p>
        ))}
      </div>
    </li>
  );
}

/** What is different, by workout. One workout has its name above it already when `named`. */
function Lines({ change, level, named }: { change: AgentChange; level: 3 | 4; named: boolean }) {
  const { t } = useTranslation();
  const { units, locale } = useReader();
  const words = { t, exercise: exerciseIn(change.exercises), units, locale };
  const groups = groupsOf(change.lines);
  const Heading = `h${level}` as const;
  if (groups.length === 0) {
    return change.kind === "made" ? null : <p className="review__quiet">{t("review.no_details")}</p>;
  }
  return groups.map(({ workout, more, rows }) => (
    <div key={`${workout}-${more}`} className="review__group">
      {!more && !(named && groups.length === 1) && (
        <Heading className="review__workout">{workout ?? t("review.the_plan")}</Heading>
      )}
      {/* Safari drops the list role from a list without list styles, so it is restated. */}
      {/* eslint-disable-next-line jsx-a11y/no-redundant-roles */}
      <ul role="list" className="review__rows">
        {rows.map((row) => (
          <Row
            key={row.slugs.join() || row.lines[0]!.key}
            row={row}
            words={words}
            change={change}
          />
        ))}
      </ul>
    </div>
  ));
}

function Reason({ change }: { change: AgentChange }) {
  const { t } = useTranslation();
  if (!change.reason) return null;
  return <p className="review__reason">{t("review.reason", { reason: change.reason })}</p>;
}

function Problem({ review, about }: { review: Review; about: string }) {
  if (review.problem?.about !== about) return null;
  return (
    <p role="alert" className="review__problem">
      {review.problem.text}
    </p>
  );
}

/** What became of one while the others still wait. */
function Answered({ change, outcome, review }: { change: AgentChange; outcome: Outcome; review: Review }) {
  const { t } = useTranslation();
  const said = useRef<HTMLParagraphElement>(null);
  // The button that had the focus is gone.
  useEffect(() => {
    if (document.activeElement === document.body) said.current?.focus();
  }, [outcome]);
  return (
    <div className="review__answered">
      <p ref={said} role="status" tabIndex={-1}>
        {outcome.said}
      </p>
      {outcome.undoneBy && (
        <Button
          size="small"
          busy={review.busy === change.revision_id}
          onClick={() => void review.putBackHere(change)}
        >
          {t("review.put_back")}
        </Button>
      )}
      <Problem review={review} about={change.revision_id} />
    </div>
  );
}

/** One of several, with its own Undo. */
function Entry({ change, review, agents }: { change: AgentChange; review: Review; agents: boolean }) {
  const { t } = useTranslation();
  const reader = useReader();
  const made = change.kind === "made";
  const place = placeNames(change, reader.locale);
  const title = made ? t("review.new_plan") : (place ?? t("review.your_plan"));
  const [only] = change.workouts;
  const day = !made && place && change.workouts.length === 1 && only!.name !== place ? only!.name : null;
  const about = [agents && change.agent, day, moment(change.at, reader)].filter((part) => !!part);
  const outcome = review.outcomes.get(change.revision_id);
  return (
    <section className="review__entry">
      <div className="review__entry-head">
        <div className="review__entry-title">
          <h3 className="t-3">{title}</h3>
          <p className="review__when">
            {about.reduce((a, b) => t("agents.sentences", { a, b }))}
          </p>
        </div>
        {!made && !outcome && (
          <Button
            size="small"
            aria-label={t("review.undo_named", { what: place ?? t("agents.line.your_plan") })}
            busy={review.busy === change.revision_id}
            onClick={() => void review.undoChange(change)}
          >
            {t("review.undo")}
          </Button>
        )}
      </div>
      {outcome ? (
        <Answered change={change} outcome={outcome} review={review} />
      ) : (
        <>
          <Problem review={review} about={change.revision_id} />
          <Reason change={change} />
          <Lines change={change} level={4} named={day !== null || place !== null} />
        </>
      )}
    </section>
  );
}

interface BodyProps {
  planId: string;
  changes: AgentChange[];
  review: Review;
}

/** Everything under the title. */
export function ReviewBody({ planId, changes, review }: BodyProps) {
  const { t } = useTranslation();
  const reader = useReader();
  const plan = useQuery(planQuery(planId)).data;
  const made = changes.some((change) => change.kind === "made");
  const before = useFollowedBefore(plan, made);
  const [only] = changes;
  const single = changes.length === 1;

  let follows: ReactNode = null;
  if (made && plan) {
    let text = t("review.not_followed");
    if (plan.is_active)
      text = before
        ? t("review.followed_before", { name: before.document.name })
        : t("review.follows");
    follows = <p className="review__follows">{text}</p>;
  }

  const keep = (
    <Button variant="primary" block busy={review.busy === "keep"} onClick={() => void review.keep()}>
      {t(changes.length - review.outcomes.size === 1 ? "review.keep" : "review.keep_all")}
    </Button>
  );
  return (
    <div className="review">
      {single ? (
        <>
          <p className="review__when">{moment(only!.at, reader)}</p>
          <Reason change={only!} />
          <Lines change={only!} level={3} named={false} />
        </>
      ) : (
        <>
          <p className="review__when">{t("review.newest_first")}</p>
          {changes.map((change) => (
            <Entry
              key={change.revision_id}
              change={change}
              review={review}
              agents={changes.some(({ agent }) => agent !== only!.agent)}
            />
          ))}
        </>
      )}
      {follows}
      {single && <Problem review={review} about={only!.revision_id} />}
      <Problem review={review} about="keep" />
      <div className={single && !made ? "review__answer" : "review__answer review__answer--one"}>
        {single && !made && (
          <Button
            block
            busy={review.busy === only!.revision_id}
            onClick={() => void review.undoChange(only!)}
          >
            {t("review.undo")}
          </Button>
        )}
        {before && (
          <Button block onClick={() => void review.followAgain(before)}>
            {t("review.follow_again", { name: before.document.name })}
          </Button>
        )}
        {keep}
      </div>
    </div>
  );
}

/** Later changes touched the same things: the question the plan's history asks too. */
export function ReviewConflict({ planId, review }: { planId: string; review: Review }) {
  const { t } = useTranslation();
  const doc = useQuery(planQuery(planId)).data?.document;
  const { nameOf } = useExercises(doc);
  const { change, ids } = review.conflict!;
  const named = ids.map((id) => (doc && describeId(t, doc, id, nameOf)) || t("history.removed_later"));
  return (
    <UndoConflict
      conflicts={[...new Set(named)]}
      onChoose={(mode) => void review.undoChange(change, mode)}
      onCancel={review.cancelConflict}
    />
  );
}

interface ReviewSheetProps {
  planId: string;
  changes: AgentChange[];
  onClose: () => void;
  onAnswered: () => void;
}

export function ReviewSheet({ planId, changes, onClose, onAnswered }: ReviewSheetProps) {
  const { t, i18n } = useTranslation();
  const review = useChangeReview(planId, changes, onAnswered);
  // One question at a time, in the sheet's place.
  if (review.conflict) return <ReviewConflict planId={planId} review={review} />;
  return (
    <Sheet title={changesSentence(t, changes, i18n.language)} onClose={onClose} largeTitle>
      <ReviewBody planId={planId} changes={changes} review={review} />
    </Sheet>
  );
}
