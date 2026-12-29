// A plan's change history (plan-history-*, spec §9.2): every revision, newest first, as a sentence
// ("You changed Romanian deadlift in Day B"), what is different, the agent's reason in its own words
// and when, each with "Undo".
// Undo reverses only that change, as a new revision.
// If a later change touched the same things, UndoConflict explains it and offers the choice.
import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { ApiErrorClass, NETWORK_ERROR } from "../../api/client";
import {
  changesAnswered,
  meQuery,
  planQuery,
  revisionConflicts,
  revisionsQuery,
  type RevisionSummary,
} from "../../api/queries";
import { Button, buttonClass } from "../../components/Button";
import { WIDE } from "../../components/Dialog";
import { ErrorState } from "../../components/ErrorState";
import { Icon } from "../../components/Icon";
import { useMediaQuery } from "../../lib/useMediaQuery";
import { Page } from "../placeholders/Page";
import type { ChangeWords } from "./changeWords";
import { describeId, historyWhen } from "./format";
import { historyWords } from "./historyWords";
import { useExercises, useUnits } from "./planContext";
import { UndoConflict, type UndoMode } from "./UndoConflict";
import { ANSWER_LOST, usePlanMutation } from "./usePlanMutation";

/** How long the outcome of an undo stays on the screen. */
const SHOW_MS = 8000;

/** What a change did is short; a long list opens when asked for. */
const LINES = 5;

const slugsOf = (revisions: RevisionSummary[] | undefined) =>
  (revisions ?? []).flatMap(({ summary }) => (summary ?? []).flatMap((line) => line.exercises ?? []));

function Lines({ lines }: { lines: string[] }) {
  const { t } = useTranslation();
  const [all, setAll] = useState(false);
  if (lines.length === 0) return null;
  // One more line than fits takes no more room than the button would.
  const shown = all || lines.length <= LINES + 1 ? lines : lines.slice(0, LINES);
  return (
    <>
      <p className="history__lines">{shown.map((line) => t("plan.sentence", { text: line })).join(" ")}</p>
      {shown.length < lines.length && (
        <button type="button" className="history__all" onClick={() => setAll(true)}>
          {t("history.show_all", { count: lines.length })}
        </button>
      )}
    </>
  );
}

export function HistoryScreen() {
  const { t, i18n } = useTranslation();
  const { planId } = useParams({ strict: false }) as { planId: string };
  const plan = useQuery(planQuery(planId));
  const revisions = useQuery(revisionsQuery(planId));
  const slugs = useMemo(() => slugsOf(revisions.data), [revisions.data]);
  const { nameOf, exerciseOf } = useExercises(plan.data?.document, slugs);
  const units = useUnits();
  const { undo } = usePlanMutation(planId);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [conflict, setConflict] = useState<{ revisionId: string; ids: string[] } | null>(null);

  const wide = useMediaQuery(WIDE);
  const zone = useQuery(meQuery).data?.settings.timezone ?? "UTC";

  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => setMessage(""), SHOW_MS);
    return () => clearTimeout(timer);
  }, [message]);

  const explain = (error: unknown) => {
    if (error instanceof ApiErrorClass && error.code === "nothing_to_undo")
      return t("history.nothing_to_undo");
    if (error instanceof ApiErrorClass && error.code === ANSWER_LOST) return t("plan.undo_unknown");
    if (error instanceof ApiErrorClass && error.code === NETWORK_ERROR) return t("errors.network");
    return t("history.undo_failed");
  };

  const numberOf = (id: string) => revisions.data?.find((one) => one.id === id)?.number ?? 0;

  const runUndo = async (revisionId: string, mode: UndoMode) => {
    setBusy(revisionId);
    try {
      // "Restore the plan as it was" takes later changes back too. They are in this list, so an
      // agent's among them have been seen.
      const later = numberOf(revisionId);
      const unseen = (plan.data?.unseen_agent_changes ?? []).filter((id) => numberOf(id) > later);
      const taken = mode === "restore_before" ? unseen.slice(0, 50) : [];
      const { as_it_was } = await undo(revisionId, mode, taken);
      changesAnswered(planId, [revisionId, ...taken]);
      setMessage(t(mode === "restore_before" && as_it_was === "plan" ? "history.restored" : "history.undone"));
      setConflict(null);
    } catch (error) {
      setConflict(null);
      setMessage(explain(error));
    } finally {
      setBusy(null);
    }
  };

  const startUndo = async (revisionId: string) => {
    setMessage("");
    setBusy(revisionId);
    try {
      const ids = await revisionConflicts(planId, revisionId);
      if (ids.length === 0) {
        await runUndo(revisionId, "only_this");
        return;
      }
      setConflict({ revisionId, ids });
    } catch (error) {
      setMessage(explain(error));
    } finally {
      setBusy((current) => (current === revisionId ? null : current));
    }
  };

  // Named at render, so a name the library answers later is the one shown.
  const changedAgain = (ids: string[]) => {
    const doc = plan.data?.document;
    const named = doc ? ids.map((id) => describeId(t, doc, id, nameOf)) : [];
    return [...new Set(named.map((n) => n ?? t("history.removed_later")))];
  };

  // Not the caller's plan, or one that could not be asked for at all.
  if (plan.isError && !plan.data) {
    return (
      <div className="route-message">
        <ErrorState
          headingLevel={1}
          body={t("plan.load_failed")}
          onRetry={() => {
            void plan.refetch();
            void revisions.refetch();
          }}
          action={
            <Link to="/plans" className={buttonClass()}>
              {t("plan.all_plans")}
            </Link>
          }
        />
      </div>
    );
  }

  const words: ChangeWords = {
    t,
    exercise: (slug) => ({ name: nameOf(slug), own: exerciseOf(slug)?.is_custom ?? false }),
    units,
    locale: i18n.language,
  };
  const list = [...(revisions.data ?? [])].reverse();
  const unanswered =
    !revisions.data && (revisions.isError || revisions.fetchStatus === "paused");
  return (
    <Page
      title={t("history.title")}
      subtitle={plan.data?.document.name}
      loading={!revisions.data && !unanswered}
      back={
        <Link
          to="/plan/$planId"
          params={{ planId }}
          className={wide ? buttonClass("secondary", "small") : "icon-button"}
          aria-label={wide ? undefined : t("history.back")}
        >
          {wide ? t("history.back") : <Icon name="back" />}
        </Link>
      }
    >
      {/* Always in the page, so that a screen reader hears the note when it comes. */}
      <div className="toast-region" role="status" aria-live="polite">
        {message && (
          <div className="toast">
            <p className="toast__message">{message}</p>
          </div>
        )}
      </div>
      {unanswered && (
        <ErrorState body={t("errors.network")} onRetry={() => void revisions.refetch()} />
      )}
      <ol className="history">
        {list.map((revision) => {
          const { title: what, lines } = historyWords(revision, plan.data?.document, words);
          const when = historyWhen(t, revision.created_at, i18n.language, zone);
          return (
            <li key={revision.id} className="history__row">
              <div className="history__text">
                <p className="history__title">{what}</p>
                <Lines lines={lines} />
                {revision.reason && (
                  <p className="history__reason">{t("review.reason", { reason: revision.reason })}</p>
                )}
                <p className="history__when">
                  <time dateTime={revision.created_at}>{when}</time>
                </p>
              </div>
              {revision.number > 1 && (
                <Button
                  size="small"
                  busy={busy === revision.id}
                  disabled={busy !== null && busy !== revision.id}
                  aria-label={t("history.undo_named", { what, when })}
                  onClick={() => void startUndo(revision.id)}
                >
                  {t("history.undo")}
                </Button>
              )}
            </li>
          );
        })}
      </ol>
      {conflict && (
        <UndoConflict
          conflicts={changedAgain(conflict.ids)}
          busy={busy !== null}
          onChoose={(mode) => void runUndo(conflict.revisionId, mode)}
          onCancel={() => setConflict(null)}
        />
      )}
    </Page>
  );
}
