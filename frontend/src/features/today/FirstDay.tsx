// Today without a plan (spec redesign §3 "New account", pictures new-account-*). With no finished
// workout the first plate waits; with history, what was earned stays and a plan is to be chosen.
//
// Which of the two it is comes from the figures. Until they answer no title is claimed, and if
// they cannot be had it is the second one: a person with history is never told the first plate
// is waiting. The buttons wait for none of this.
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { type Board, boardQuery, plansQuery, todayQuery, tryReferencePlan } from "../../api/queries";
import { useSavedHere } from "../../api/savedHere";
import { Button, buttonClass } from "../../components/Button";
import { WIDE } from "../../components/Dialog";
import { ErrorState } from "../../components/ErrorState";
import { useMediaQuery } from "../../lib/useMediaQuery";
import { Loading, Page } from "../placeholders/Page";
import { GoalPlate } from "./GoalPlate";
import { LastWorkouts } from "./LastWorkouts";
import { PlatesWon } from "./PlatesWon";
import { useUnits } from "../../lib/useUnits";

/** From this width the words and buttons stand left of the large plate. */
const COLUMNS = "(min-width: 1100px)";
/** A phone this low needs a smaller plate to stay clear of the buttons (styles/today.css too). */
const SHORT = "(max-height: 800px)";

/** Whether any workout was finished. The stacks are of late weeks only: the count says more. */
function hasHistory({ goal, stacks, plates }: Board): boolean {
  return goal.family !== "workouts" || Number(goal.now) > 0 || stacks.length + plates.length > 0;
}

interface FirstDayProps {
  /** A workout still going on, though its plan is gone. */
  active: string | null;
  tools: ReactNode;
}

export function FirstDay({ active, tools }: FirstDayProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const units = useUnits();
  const wide = useMediaQuery(WIDE);
  const large = useMediaQuery(COLUMNS);
  const short = useMediaQuery(SHORT);
  const board = useQuery(boardQuery(null));
  const hasPlans = (useQuery(plansQuery).data?.length ?? 0) > 0;
  const tryIt = useMutation({ mutationFn: tryReferencePlan });

  const figures = board.data;
  // Paused for lack of signal, they may not come at all.
  const failed = !figures && (board.isError || board.fetchStatus === "paused");
  const pending = !figures && !failed;
  const trained = figures !== undefined && hasHistory(figures);
  const savedHere = useSavedHere(todayQuery.queryKey, figures && boardQuery(null).queryKey);

  let title: ReactNode = <span className="visually-hidden">{t("nav.today")}</span>;
  if (failed || trained) title = t("today.choose_plan");
  else if (figures) title = t("today.first_plate");
  // "Finish one workout and it's yours" is for who has finished none.
  let line;
  if (!pending) line = t(failed || trained ? "today.choose_plan_body" : "today.first_plate_body");

  // On a low phone a message above the floating buttons would lie on the plate's words, so there
  // it takes the line under the title.
  const low = short && !wide;
  const failure = tryIt.isError && (
    <span className="today__start-failed" role="alert">
      {t("today.sample_failed")}
    </span>
  );
  if (low && failure) line = failure;

  let phoneSize = trained ? 236 : 264;
  // Smaller still where Resume makes a third button under the words of the plate.
  if (low) phoneSize = active && trained ? 160 : 200;
  const plate = (
    <div
      key="plate"
      className={pending ? "today__plate first-day__plate--pending" : "today__plate"}
    >
      {pending && <Loading />}
      {failed && (
        <ErrorState body={t("today.figures_failed")} onRetry={() => void board.refetch()} />
      )}
      {figures && (
        <GoalPlate
          goal={figures.goal}
          units={units}
          large={large}
          size={large ? 400 : phoneSize}
          bare={!trained}
        />
      )}
    </div>
  );

  const buttons = (
    <>
      {!low && failure}
      {active && (
        <Button
          variant="primary"
          block={!wide}
          onClick={() => navigate({ to: "/workout/$sessionId", params: { sessionId: active } })}
        >
          {t("today.resume")}
        </Button>
      )}
      <Button
        variant={active ? "secondary" : "primary"}
        block={!wide}
        busy={tryIt.isPending}
        onClick={() => tryIt.mutate()}
      >
        {t("today.use_sample")}
      </Button>
      <Link
        to={hasPlans && !tryIt.isPending ? "/plans" : "/plan"}
        className={buttonClass("secondary", "regular", !wide)}
      >
        {t(hasPlans && !tryIt.isPending ? "today.see_plans" : "today.build_own")}
      </Link>
    </>
  );
  // On the phone they float above the tab bar, as Start does.
  let dock = "today__dock first-day__dock";
  if (active) dock += " first-day__dock--three";
  const actions = (
    <div key="actions" className={wide ? "first-day__actions" : dock}>
      {buttons}
    </div>
  );

  return (
    <Page
      title={title}
      subtitle={line}
      note={savedHere ? t("today.offline") : undefined}
      tools={tools}
    >
      <div className={pending ? "first-day first-day--pending" : "first-day"}>
        {/* In the order the eye reads: beside the plate on a wide screen, else under it. */}
        {large ? [actions, plate] : [plate, actions]}
        {trained && figures.stacks.length > 0 && (
          <LastWorkouts stacks={figures.stacks} large={large} />
        )}
        {trained && figures.plates.length > 0 && (
          <PlatesWon
            plates={figures.plates}
            total={figures.plates_total}
            units={units}
            large={large}
          />
        )}
      </div>
    </Page>
  );
}
