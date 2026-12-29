// The week with a review beside it, from 1100 px (pictures change-review-desktop and
// change-review-several-desktop): every workout to read, what changed marked in it, and the answer
// at the right, where the selected exercise is otherwise.
import { Link } from "@tanstack/react-router";
import { type ReactNode, useEffect, useId, useRef } from "react";
import { useTranslation } from "react-i18next";

import type { AgentChange } from "../../api/queries";
import { buttonClass } from "../../components/Button";
import { Photo } from "../../components/Photo";
import { photoSrc } from "../../components/photoCrops";
import { Page } from "../placeholders/Page";
import { changesSentence, marksOf } from "./agentChanges";
import { ReviewBody, ReviewConflict } from "./ChangeReview";
import { itemWords, memberWords } from "./figures";
import { MutationError } from "./MutationError";
import { itemsOf, type PlanItem, sectionsOf } from "./ops";
import { usePlan } from "./planContext";
import { StartWorkout } from "./StartWorkout";
import { useChangeReview } from "./useChangeReview";
import { useWeekWords } from "./useWeekWords";

interface ReviewWeekProps {
  changes: AgentChange[];
  /** The line of a change that came while this is open. */
  notice?: ReactNode;
  onClose: () => void;
  onAnswered: () => void;
}

export function ReviewWeek({ changes, notice, onClose, onAnswered }: ReviewWeekProps) {
  const { t, i18n } = useTranslation();
  const { plan } = usePlan();
  const { subtitle, lineOf } = useWeekWords(false);
  const review = useChangeReview(plan.id, changes, onAnswered);
  const isMarked = marksOf(review.waiting);
  const id = useId();
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => title.current?.focus({ preventScroll: true }), []);

  return (
    <Page
      title={plan.document.name}
      subtitle={subtitle}
      notice={notice}
      back={
        <Link to="/plans" className={buttonClass("secondary", "small")}>
          {t("plan.all_plans")}
        </Link>
      }
      tools={<StartWorkout quiet />}
    >
      <MutationError />
      <div className="review-week">
        <div className="review-week__days">
          {(plan.document.workouts ?? []).map((workout) => (
            <section key={workout.id} className="review-week__day" aria-label={workout.name}>
              <h2 className="t-3">{workout.name}</h2>
              <p className="week-column__line">{lineOf(workout)}</p>
              <ul>
                {sectionsOf(workout)
                  .flatMap(itemsOf)
                  .map((item) => (
                    <DayRows key={item.id} item={item} isMarked={(slug) => isMarked(workout.name, slug)} />
                  ))}
              </ul>
            </section>
          ))}
        </div>
        <section className="review-week__review" aria-labelledby={id}>
          <div className="review-week__head">
            <h2 id={id} ref={title} tabIndex={-1} className="t-2">
              {changesSentence(t, changes, i18n.language)}
            </h2>
            <button type="button" className="review-week__close" onClick={onClose}>
              {t("controls.close")}
            </button>
          </div>
          <ReviewBody planId={plan.id} changes={changes} review={review} />
        </section>
      </div>
      {review.conflict && <ReviewConflict planId={plan.id} review={review} />}
    </Page>
  );
}

/** An exercise, or each one of a superset. */
function DayRows({ item, isMarked }: { item: PlanItem; isMarked: (slug: string) => boolean }) {
  const { t, i18n } = useTranslation();
  const { nameOf, exerciseOf, figures, units } = usePlan();
  const rows =
    item.type === "exercise"
      ? [{ id: item.id, slug: item.exercise, words: [itemWords(t, item, figures, units, i18n.language)] }]
      : item.members.map((member) => ({
          id: member.id,
          slug: member.exercise,
          words: [
            memberWords(t, item, member, figures, units, i18n.language),
            t(item.kind === "superset" ? "today.superset" : "today.circuit"),
          ],
        }));
  return rows.map(({ id, slug, words }) => {
    const marked = isMarked(slug);
    return (
      <li key={id} className={marked ? "review-day-row review-day-row--marked" : "review-day-row"}>
        <Photo
          slug={slug}
          name={nameOf(slug)}
          src={photoSrc(slug, exerciseOf(slug)?.images ?? [])}
          size={44}
        />
        <div className="review-day-row__text">
          <p className="week-item__name">
            {nameOf(slug)}
            {marked && <span className="visually-hidden">{t("review.marked")}</span>}
          </p>
          {words.map((text) => (
            <p key={text} className="week-item__words">
              {text}
            </p>
          ))}
        </div>
      </li>
    );
  });
}
