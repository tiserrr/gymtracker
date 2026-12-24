// The pieces the Progress views are built of: a headline with its sentence, a section, a table
// that shows as the pictures draw it, one sentence for an empty view, and what stands in place of
// an answer that has not come.
import type { UseQueryResult } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { ApiErrorClass, isNetworkError } from "../../api/client";
import type { PeriodKey } from "../../api/progress";
import type { components } from "../../api/schema";
import { buttonClass } from "../../components/Button";
import { ChartTable, type ChartTableProps } from "../../components/charts/ChartTable";
import { EmptyState } from "../../components/EmptyState";
import { ErrorState } from "../../components/ErrorState";
import type { Units } from "../../lib/units";
import { Loading } from "../placeholders/Page";
import { slugWords } from "../plan/format";
import { liftName } from "../today/GoalPlate";
import { plateWords, wonLabel } from "../workout/RewardStage";
import { useProgressSearch } from "./search";

type WonPlate = components["schemas"]["WonPlate"];

/** The lift in the address is not one the server knows: an old link, or another person's. */
export function LiftNotFound({ period }: { period: PeriodKey }) {
  const { t } = useTranslation();
  return <Nothing title={t("progress.not_found")} action={<AllLifts period={period} />} />;
}

export function Headline({ title, children, aside }: { title: ReactNode; children?: ReactNode; aside?: ReactNode }) {
  return (
    <div className="progress-lead">
      <div className="progress-lead__words">
        <h2 className="progress-lead__title">{title}</h2>
        {children && <p className="progress-lead__say">{children}</p>}
      </div>
      {aside}
    </div>
  );
}

export function Section({
  title,
  note,
  level = 3,
  children,
}: {
  title: string;
  note?: string;
  /** 2 on a page with no headline above its sections. */
  level?: 2 | 3;
  children: ReactNode;
}) {
  const Heading = `h${level}` as const;
  return (
    <section className="progress-section">
      <Heading className="t-3">{title}</Heading>
      {note && <p className="progress-section__note">{note}</p>}
      <div className="progress-section__body">{children}</div>
    </section>
  );
}

/** A lift or a workout row: its name as stored, or for one without a name its slug as words. */
export const rowName = (row: { name: string | null; slug: string }) => row.name ?? slugWords(row.slug);

/** A plate already won as it is lettered under and read out: a lift's by its name. */
export function wonPlateSaid(t: TFunction, plate: WonPlate, units: Units, locale: string) {
  const value = Number(plate.value);
  const { said } = plateWords(t, plate.family, value, units, locale);
  const name = plate.family === "weight" ? liftName(plate) : null;
  const caption = name ?? (plate.family === "workouts" && value === 1 ? t("today.first_workout") : said);
  return { caption, label: wonLabel(t, { ...plate, value, name }, name ? said : caption) };
}

/** A table of the view itself. `quiet`: its headings are only for screen readers. */
export function DataTable({ quiet = false, ...table }: ChartTableProps & { quiet?: boolean }) {
  return (
    <div className={quiet ? "progress-table progress-table--quiet" : "progress-table"}>
      <ChartTable {...table} />
    </div>
  );
}

/** A link styled as a button to the same view over all time. */
export function ShowAll({ lift }: { lift?: string }) {
  const { t } = useTranslation();
  const search = useProgressSearch();
  return (
    <Link
      to="/progress"
      search={{ ...search, period: "all", lift }}
      className={buttonClass("secondary")}
    >
      {t("progress.show_all_time")}
    </Link>
  );
}

/** The way back from one lift to all of them, on the view it is on. */
export function AllLifts({ period }: { period: PeriodKey }) {
  const { t } = useTranslation();
  const { view, span } = useProgressSearch();
  return (
    <Link to="/progress" search={{ view, period, span }} className={buttonClass("secondary")}>
      {t("progress.all_lifts")}
    </Link>
  );
}

/** Before the first workout: one sentence and the way to it. */
export function NoWorkoutYet({ title }: { title: string }) {
  const { t } = useTranslation();
  return (
    <Nothing
      title={title}
      action={
        <Link to="/" className={buttonClass("secondary")}>
          {t("progress.to_today")}
        </Link>
      }
    />
  );
}

/** "in these 4 weeks"; all time has no period to name. */
export function useInPeriod(period: PeriodKey): string {
  const { t } = useTranslation();
  return period === "all" ? "" : t(`progress.in_period.${period}`);
}

/** Nothing for this view: one sentence and, mostly, a way on. */
export function Nothing({ title, action }: { title: string; action?: ReactNode }) {
  return <EmptyState title={title} action={action} />;
}

/** Whether nothing came for lack of a connection (also while a retry waits for one). */
export function isOffline(query: UseQueryResult<unknown>): boolean {
  return query.fetchStatus === "paused" || isNetworkError(query.error);
}

/**
 * The answer's content, or in its place: that it is loading (said after a moment), or that it
 * failed and can be tried again. An answer already there stays, also after a failed refresh.
 */
export function Answer<T>({
  query,
  gone,
  children,
}: {
  query: UseQueryResult<T>;
  /** Shown instead when the server says there is no such thing. */
  gone?: ReactNode;
  children: (data: T) => ReactNode;
}) {
  const { t } = useTranslation();
  if (query.data !== undefined) return children(query.data);
  if (gone && query.error instanceof ApiErrorClass && query.error.status === 404) return gone;
  const offline = isOffline(query);
  if (!offline && !query.isError) return <Loading />;
  return (
    <ErrorState
      title={offline ? t("errors.offline_title") : undefined}
      body={t(offline ? "errors.offline_body" : "errors.network")}
      onRetry={() => void query.refetch()}
    />
  );
}
