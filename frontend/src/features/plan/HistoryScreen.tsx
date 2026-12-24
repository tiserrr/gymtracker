// A plan's change history (plan-history-*, spec §9.2): every revision, newest first, as a sentence
// ("You changed Barbell Squat in Day A") with the assistant's reason and when, each with "Undo".
// Undo reverses only that change, as a new revision.
// If a later change touched the same things, UndoConflict explains it and offers the choice.
import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { ApiErrorClass, NETWORK_ERROR } from "../../api/client";
import { meQuery, planQuery, revisionConflicts, revisionsQuery } from "../../api/queries";
import { Button, buttonClass } from "../../components/Button";
import { WIDE } from "../../components/Dialog";
import { ErrorState } from "../../components/ErrorState";
import { Icon } from "../../components/Icon";
import { useMediaQuery } from "../../lib/useMediaQuery";
import { Page } from "../placeholders/Page";
import { describeId, historyWhen, revisionSentence as sentence } from "./format";
import { useExercises } from "./planContext";
import { UndoConflict, type UndoMode } from "./UndoConflict";
import { ANSWER_LOST, usePlanMutation } from "./usePlanMutation";

/** How long the outcome of an undo stays on the screen. */
const SHOW_MS = 8000;

/** "Two weeks at the top of the range. Yesterday": the reason ends like a sentence. */
const ended = (reason: string) => (/[.!?…]$/.test(reason) ? reason : `${reason}.`);

export function HistoryScreen() {
  const { t, i18n } = useTranslation();
  const { planId } = useParams({ strict: false }) as { planId: string };
  const plan = useQuery(planQuery(planId));
  const revisions = useQuery(revisionsQuery(planId));
  const { nameOf } = useExercises(plan.data?.document);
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

  const runUndo = async (revisionId: string, mode: UndoMode) => {
    setBusy(revisionId);
    try {
      await undo(revisionId, mode);
      setMessage(t(mode === "only_this" ? "history.undone" : "history.restored"));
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
          const what = sentence(t, revision, plan.data?.document, nameOf);
          const when = historyWhen(revision.created_at, i18n.language, zone);
          return (
            <li key={revision.id} className="history__row">
              <div className="history__text">
                <p>{what}</p>
                <p className="history__detail">
                  {revision.reason && `${ended(revision.reason)} `}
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
