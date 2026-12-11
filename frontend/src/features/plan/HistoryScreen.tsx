// A plan's change history (spec §9.2): every revision, newest first, as a sentence ("You changed
// the plan · 2 min ago"), each with "Undo". Undo reverses only that change, as a new revision.
// If a later change touched the same things, UndoConflict explains it and offers the choice.
import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { ApiErrorClass, NETWORK_ERROR } from "../../api/client";
import {
  planQuery,
  revisionConflicts,
  type RevisionSummary,
  revisionsQuery,
  undoRevision,
} from "../../api/queries";
import { Button } from "../../components/Button";
import { ErrorState } from "../../components/ErrorState";
import { Page } from "../placeholders/Page";
import { describeId, timeAgo } from "./format";
import { useExercises } from "./planContext";
import { UndoConflict, type UndoMode } from "./UndoConflict";

function sentence(t: ReturnType<typeof useTranslation>["t"], revision: RevisionSummary) {
  const who = revision.actor_kind === "user" ? t("history.you") : revision.actor_label;
  if (revision.number === 1) return t("history.created", { who });
  if (revision.undoes_revision_id) return t("history.undid", { who });
  return t("history.changed", { who });
}

export function HistoryScreen() {
  const { t, i18n } = useTranslation();
  const { planId } = useParams({ strict: false }) as { planId: string };
  const plan = useQuery(planQuery(planId));
  const revisions = useQuery(revisionsQuery(planId));
  const { nameOf } = useExercises(plan.data?.document);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [conflict, setConflict] = useState<{ revisionId: string; names: string[] } | null>(null);

  const explain = (error: unknown) => {
    if (error instanceof ApiErrorClass && error.code === "nothing_to_undo")
      return t("history.nothing_to_undo");
    if (error instanceof ApiErrorClass && error.code === NETWORK_ERROR) return t("errors.network");
    return t("history.undo_failed");
  };

  const runUndo = async (revisionId: string, mode: UndoMode) => {
    setBusy(revisionId);
    try {
      await undoRevision(planId, revisionId, mode);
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
      const doc = plan.data?.document;
      const named = doc ? ids.map((id) => describeId(t, doc, id, nameOf)) : [];
      const names = [...new Set(named.map((n) => n ?? t("history.removed_later")))];
      setConflict({ revisionId, names });
    } catch (error) {
      setMessage(explain(error));
    } finally {
      setBusy((current) => (current === revisionId ? null : current));
    }
  };

  const list = [...(revisions.data ?? [])].reverse();
  return (
    <Page
      title={t("history.title")}
      aside={
        <Link to="/plan/$planId" params={{ planId }} className="field__link">
          {t("history.back")}
        </Link>
      }
    >
      <p className="history__live" role="status" aria-live="polite">
        {message}
      </p>
      {revisions.isError && (
        <ErrorState body={t("errors.network")} onRetry={() => void revisions.refetch()} />
      )}
      <ol className="history">
        {list.map((revision) => (
          <li key={revision.id} className="history__row">
            <div>
              <p>
                {sentence(t, revision)}
                <time className="mute" dateTime={revision.created_at}>
                  {t("history.when", { when: timeAgo(revision.created_at, i18n.language) })}
                </time>
              </p>
              {revision.reason && <p className="mute history__reason">{revision.reason}</p>}
            </div>
            {revision.number > 1 && (
              <Button
                busy={busy === revision.id}
                aria-label={t("history.undo_named", {
                  what: sentence(t, revision),
                  when: timeAgo(revision.created_at, i18n.language),
                })}
                onClick={() => void startUndo(revision.id)}
              >
                {t("history.undo")}
              </Button>
            )}
          </li>
        ))}
      </ol>
      {conflict && (
        <UndoConflict
          conflicts={conflict.names}
          busy={busy !== null}
          onChoose={(mode) => void runUndo(conflict.revisionId, mode)}
          onCancel={() => setConflict(null)}
        />
      )}
    </Page>
  );
}
