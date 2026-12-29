// /plans (plans-*, spec §7): the followed plan with its days, the other plans below. A plan's "…"
// menu follows or deletes it; deleting asks first and keeps the workouts logged with it. With no
// plan yet (where Today's "Build my own" lands), one button makes an empty plan and opens it.
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  activatePlan,
  createPlan,
  deletePlan,
  meQuery,
  type PlanOut,
  plansQuery,
} from "../../api/queries";
import { Button, buttonClass, IconButton } from "../../components/Button";
import { ConfirmDelete, DeletedNote } from "../../components/ConfirmDelete";
import { WIDE } from "../../components/Dialog";
import { EmptyState } from "../../components/EmptyState";
import { ErrorState } from "../../components/ErrorState";
import { Icon } from "../../components/Icon";
import { Menu, type MenuItem } from "../../components/Menu";
import { Photo } from "../../components/Photo";
import { photoSrc } from "../../components/photoCrops";
import { useMediaQuery } from "../../lib/useMediaQuery";
import { Page } from "../placeholders/Page";
import { useUserDate } from "../today/useUserDate";
import { capitalised, dayLine, exercisesOf } from "../today/workoutList";
import { weekdayName } from "./format";
import { type PlanDocument, sectionsOf, type Workout } from "./ops";
import { useExercises } from "./planContext";
import { planWeek } from "./planWeek";
import { Unreachable } from "./Unreachable";

/** How many photos stand for another plan on a computer. */
const PLAN_PHOTOS = 4;

export function PlanList() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const wide = useMediaQuery(WIDE);
  const plans = useQuery(plansQuery);
  const creating = useRef(false);
  const create = useMutation({
    mutationFn: () =>
      createPlan({ name: t("plan.new_name"), notes: "", schedule: "weekdays", workouts: [] }),
    onSuccess: (plan) => navigate({ to: "/plan/$planId", params: { planId: plan.id } }),
    onSettled: () => {
      creating.current = false;
    },
  });
  const following = useRef(false);
  const activate = useMutation({
    mutationFn: activatePlan,
    onSettled: () => {
      following.current = false;
    },
  });
  const [asking, setAsking] = useState<PlanOut | null>(null);
  const [deleted, setDeleted] = useState<PlanOut | null>(null);

  const followed = plans.data?.find((plan) => plan.is_active);
  const others = plans.data?.filter((plan) => !plan.is_active) ?? [];

  // The menu that was pressed leaves with the plan's old row, so the focus goes to where the plan
  // is now, unless the person has moved on meanwhile.
  const heading = useRef<HTMLHeadingElement>(null);
  const wanted = useRef<string | null>(null);
  useEffect(() => {
    if (!followed || wanted.current !== followed.id) return;
    wanted.current = null;
    if (document.activeElement === document.body) heading.current?.focus();
  }, [followed]);

  const newPlan = () => {
    if (creating.current) return; // two quick presses make one plan
    creating.current = true;
    create.mutate();
  };
  const follow = (planId: string) => {
    if (following.current) return; // two quick presses do one thing
    following.current = true;
    wanted.current = planId;
    activate.mutate(planId);
  };
  const askDelete = (plan: PlanOut) => {
    setDeleted(null);
    setAsking(plan);
  };

  if (!plans.data && (plans.isError || plans.fetchStatus === "paused")) {
    return <Unreachable error={plans.error} onRetry={() => void plans.refetch()} />;
  }

  const some = (plans.data?.length ?? 0) > 0;
  let tools = null;
  if (some && wide) {
    tools = (
      <>
        <Button size="small" busy={create.isPending} onClick={newPlan}>
          {t("plan.new_plan")}
        </Button>
        {followed && (
          <Link to="/plan" className={buttonClass("primary", "small")}>
            {t("plan.open_week")}
          </Link>
        )}
      </>
    );
  } else if (some) {
    tools = <IconButton icon="plus" label={t("plan.new_plan")} onClick={newPlan} />;
  }

  return (
    <Page title={t("plan.plans")} tools={tools} loading={!plans.data}>
      {create.isError && <ErrorState body={t("plan.create_failed")} />}
      {deleted && <DeletedNote key={deleted.id} name={deleted.document.name} />}
      {plans.data?.length === 0 && (
        <EmptyState
          title={t("today.no_plan")}
          body={t("plan.first_body")}
          action={
            <Button variant="primary" busy={create.isPending} onClick={newPlan}>
              {t("plan.create")}
            </Button>
          }
        />
      )}
      {followed && (
        <FollowedPlan
          key={followed.id}
          plan={followed}
          wide={wide}
          headingRef={heading}
          onDelete={() => askDelete(followed)}
        />
      )}
      {others.length > 0 && (
        <section aria-labelledby="plans-others">
          <h2 id="plans-others" className="plans-others__title">
            {t(followed ? "plan.other" : "plan.yours")}
          </h2>
          <ul className="plans-others__list">
            {others.map((plan) => (
              <OtherPlan
                key={plan.id}
                plan={plan}
                wide={wide}
                failed={activate.isError && activate.variables === plan.id}
                busy={activate.isPending && activate.variables === plan.id}
                held={activate.isPending}
                onFollow={() => follow(plan.id)}
                onDelete={() => askDelete(plan)}
              />
            ))}
          </ul>
        </section>
      )}
      {asking && (
        <ConfirmDelete
          question={t("plan.delete_question", { name: asking.document.name })}
          body={t(asking.is_active ? "plan.delete_active_body" : "plan.delete_body")}
          confirmLabel={t("plan.delete_confirm")}
          remove={() => deletePlan(asking.id)}
          onClose={() => setAsking(null)}
          onDeleted={() => {
            setDeleted(asking);
            setAsking(null);
          }}
        />
      )}
    </Page>
  );
}

const workoutsOf = (doc: PlanDocument) => doc.workouts ?? [];
const exercisesIn = (workout: Workout) => sectionsOf(workout).flatMap(exercisesOf);

function PlanMenu({
  plan,
  held,
  onFollow,
  onDelete,
}: {
  plan: PlanOut;
  /** Another follow is on its way: this one cannot be chosen. */
  held?: boolean;
  onFollow?: () => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation();
  const items: MenuItem[] = [{ label: t("delete.button"), onSelect: onDelete }];
  if (onFollow) {
    items.unshift({ label: t("plan.follow_this"), onSelect: onFollow, disabled: held });
  }
  return (
    <div className="plans-menu">
      <Menu
        label={t("plan.more_for", { name: plan.document.name })}
        items={items}
        trigger={<span aria-hidden="true">…</span>}
      />
    </div>
  );
}

/** "You follow this plan. Week 12, 32 workouts done", leaving out what is not known. */
function useFollowedLine(plan: PlanOut): string {
  const { t } = useTranslation();
  const today = useUserDate();
  const zone = useQuery(meQuery).data?.settings.timezone ?? "UTC";
  const week = planWeek(plan.followed_since, today, zone);
  const parts = [
    week === null ? null : t("plan.week_n", { week }),
    plan.workouts_done > 0 ? t("plan.done_count", { count: plan.workouts_done }) : null,
  ].filter((part) => part !== null);
  const following = t("plan.following");
  if (parts.length === 0) return following;
  return `${following} ${parts.reduce((a, b) => t("today.week.comma", { a, b }))}`;
}

function FollowedPlan({
  plan,
  wide,
  headingRef,
  onDelete,
}: {
  plan: PlanOut;
  wide: boolean;
  headingRef: React.Ref<HTMLHeadingElement>;
  onDelete: () => void;
}) {
  const { t } = useTranslation();
  const line = useFollowedLine(plan);
  const doc = plan.document;
  return (
    <section className="plans-followed" aria-labelledby="plans-followed">
      <div className="plans-followed__head">
        <h2 id="plans-followed" ref={headingRef} tabIndex={-1} className="plans-followed__title">
          {doc.name}
        </h2>
        <PlanMenu plan={plan} onDelete={onDelete} />
      </div>
      <p className="plans-followed__line">{line}</p>
      {workoutsOf(doc).length === 0 ? (
        <p className="mute">{t("plan.no_workouts_title")}</p>
      ) : (
        <Days planId={plan.id} doc={doc} wide={wide} />
      )}
      {!wide && (
        <Link to="/plan" className={buttonClass("primary", "regular", true)}>
          {t("plan.open_week")}
        </Link>
      )}
    </section>
  );
}

/** The followed plan's days: rows of photos on the phone, columns of rows on a computer. */
function Days({ planId, doc, wide }: { planId: string; doc: PlanDocument; wide: boolean }) {
  const { t, i18n } = useTranslation();
  const { nameOf, exerciseOf } = useExercises(doc);
  const photo = (slug: string, size: number) => (
    <Photo
      slug={slug}
      name={nameOf(slug)}
      src={photoSrc(slug, exerciseOf(slug)?.images ?? [])}
      size={size}
    />
  );
  const lineOf = (workout: Workout) => {
    const short = dayLine(t, workout, ({ slug }) => ({
      name: nameOf(slug),
      mobility: exerciseOf(slug)?.pattern === "mobility",
    }));
    const day = doc.schedule === "weekdays" ? workout.weekday : null;
    if (day === null || day === undefined) return capitalised(short);
    const weekday = weekdayName(day, i18n.language);
    return short ? t("plan.day_line", { day: weekday, rest: capitalised(short) }) : weekday;
  };
  return (
    <ul className="plans-days">
      {workoutsOf(doc).map((workout) => {
        const open = {
          to: "/plan/$planId",
          params: { planId },
          search: { day: workout.id },
        } as const;
        const title = (
          <div className="plans-day__text">
            <h3 className="plans-day__name">{workout.name}</h3>
            <span className="plans-day__line">{lineOf(workout)}</span>
          </div>
        );
        const exercises = exercisesIn(workout);
        return (
          <li key={workout.id} className="plans-day">
            {wide ? (
              <>
                <Link {...open} className="plans-day__link">
                  {title}
                </Link>
                <ul className="plans-day__rows" aria-label={workout.name}>
                  {exercises.map(({ id, slug }) => (
                    <li key={id} className="plans-day__row">
                      {photo(slug, 36)}
                      <span>{nameOf(slug)}</span>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <Link {...open} className="plans-day__link plans-day__link--row">
                {title}
                <span className="plans-day__photos">
                  {exercises.map(({ id, slug }) => (
                    <span key={id}>{photo(slug, 36)}</span>
                  ))}
                </span>
                <Icon name="chevron-right" />
              </Link>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function OtherPlan({
  plan,
  wide,
  failed,
  busy,
  held,
  onFollow,
  onDelete,
}: {
  plan: PlanOut;
  wide: boolean;
  failed: boolean;
  busy: boolean;
  held: boolean;
  onFollow: () => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation();
  const { nameOf, exerciseOf } = useExercises(wide ? plan.document : undefined);
  const workouts = workoutsOf(plan.document);
  const slugs = [...new Set(workouts.flatMap(exercisesIn).map((e) => e.slug))];
  const size = t(plan.document.schedule === "weekdays" ? "plan.a_week" : "plan.in_rotation", {
    count: workouts.length,
  });
  const fresh = (plan.unseen_agent_changes ?? []).length > 0;
  const about = fresh ? t("agents.sentences", { a: size, b: t("review.in_list") }) : size;
  return (
    <li className="plans-other" aria-busy={busy || undefined}>
      <Link to="/plan/$planId" params={{ planId: plan.id }} className="plans-other__link">
        <span className="plans-other__text">
          <span className="plans-other__name">{plan.document.name}</span>
          <span className="plans-other__detail">
            {busy ? t("plan.follow_busy") : about}
          </span>
        </span>
        {wide && (
          <span className="plans-other__photos">
            {slugs.slice(0, PLAN_PHOTOS).map((slug) => (
              <Photo
                key={slug}
                slug={slug}
                name={nameOf(slug)}
                src={photoSrc(slug, exerciseOf(slug)?.images ?? [])}
                size={36}
              />
            ))}
          </span>
        )}
      </Link>
      <PlanMenu plan={plan} held={held} onFollow={onFollow} onDelete={onDelete} />
      <Icon name="chevron-right" />
      {failed && (
        <p className="plans-other__failed" role="alert">
          {t("plan.follow_failed")}
        </p>
      )}
    </li>
  );
}
