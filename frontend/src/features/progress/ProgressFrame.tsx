// The frame of the six Progress views (spec §6, pictures progress-* and first-weeks-*): the title,
// the views, the period and, for Strength, Wall and Plates, the lifts. From 1100 px the lifts are a
// column beside the view; below that a row opens them as a sheet. The view, the period and the
// lift are in the address, so Back returns to what was on screen.
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";

import { strengthQuery } from "../../api/progress";
import { exerciseQuery, meQuery } from "../../api/queries";
import { Icon } from "../../components/Icon";
import { Segmented } from "../../components/Segmented";
import { Sheet } from "../../components/Sheet";
import { useMediaQuery } from "../../lib/useMediaQuery";
import type { Units } from "../../lib/units";
import { Page } from "../placeholders/Page";
import { slugWords } from "../plan/format";
import { Unreachable } from "../plan/Unreachable";
import { LiftList } from "./LiftList";
import { isOffline } from "./parts";
import { PeriodMenu } from "./PeriodMenu";
import { LIST_VIEWS, type ProgressSearch, useProgressSearch, type View, VIEWS } from "./search";
import { SpanMenu } from "./SpanMenu";

/** From this width the lifts have a column of their own (spec §2.3). */
export const WORKSPACE = "(min-width: 1100px)";

/** The list and the phone's row stand from the fourth workout on (first-weeks-1, -3). */
const ROW_FROM = 4;

/** The lift's name as the library has it; its slug as words until then, and once it is gone. */
export function useLiftName(slug: string): string {
  return useQuery(exerciseQuery(slug)).data?.name ?? slugWords(slug);
}

export function ProgressFrame({ view, children }: { view: View; children: ReactNode }) {
  const { t } = useTranslation();
  const search = { ...useProgressSearch(), view };
  const wide = useMediaQuery(WORKSPACE);
  const units: Units = useQuery(meQuery).data?.settings.units === "lb" ? "lb" : "kg";
  const listed = LIST_VIEWS.includes(view);
  const strength = useQuery({ ...strengthQuery(search.period), enabled: listed });

  // Nothing to show without a connection (spec §8, no-connection-phone).
  if (listed && !strength.data && isOffline(strength)) {
    return <Unreachable error={strength.error} onRetry={() => void strength.refetch()} />;
  }

  const views = (
    <Segmented
      label={t("progress.views")}
      scroll={!wide}
      value={view}
      options={VIEWS.map((value) => ({ value, label: t(`progress.view.${value}`) }))}
      linkFor={(value) => ({ to: "/progress", search: { ...search, view: value } })}
    />
  );
  // Compare has its own choice, and nothing on Records follows a period.
  const period =
    view === "records" ? null : view === "compare" ? (
      <SpanMenu search={search} />
    ) : (
      <PeriodMenu search={search} />
    );
  // With a lift chosen the list stands even without its rows: it is the way back to all of them.
  const chosen = listed && search.lift !== undefined;
  const lifts = listed ? (strength.data?.lifts ?? (chosen ? [] : null)) : null;

  if (wide) {
    return (
      <div className="frame progress-desk">
        <header className="progress-bar">
          <h1 className="t-2">{t("nav.progress")}</h1>
          {views}
          {period}
        </header>
        <div className={listed ? "progress-columns" : undefined}>
          {listed && <div>{lifts && <LiftList lifts={lifts} search={search} units={units} />}</div>}
          <div className="progress-view">{children}</div>
        </div>
      </div>
    );
  }

  const row = lifts && (chosen || strength.data!.workouts >= ROW_FROM);
  return (
    <Page title={t("nav.progress")} tools={period}>
      <div className="progress-view">
        {views}
        {row && <LiftRowButton lifts={lifts} search={search} units={units} />}
        {children}
      </div>
    </Page>
  );
}

/** "All lifts" or the chosen one; it opens the list. */
function LiftRowButton(props: {
  lifts: Parameters<typeof LiftList>[0]["lifts"];
  search: ProgressSearch;
  units: Units;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const { lift } = props.search;
  return (
    <>
      <button type="button" className="lift-row" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        {lift ? <ChosenName slug={lift} lifts={props.lifts} /> : t("progress.all_lifts")}
        <Icon name="chevron-right" />
      </button>
      {open && (
        <Sheet title={t("progress.choose_lift")} onClose={() => setOpen(false)}>
          <LiftList {...props} onChoose={() => setOpen(false)} />
        </Sheet>
      )}
    </>
  );
}

function ChosenName({ slug, lifts }: { slug: string; lifts: { slug: string; name: string | null }[] }) {
  const listed = lifts.find((lift) => lift.slug === slug)?.name;
  const asked = useLiftName(slug);
  return <span>{listed ?? asked}</span>;
}
