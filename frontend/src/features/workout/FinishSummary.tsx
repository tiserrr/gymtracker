// After "Finish workout": what changed since last time (GET /sessions/{id}/summary), once the
// session has reached the server; offline it says so instead. If the plan was changed during the
// workout, it offers to save those changes to the plan (PATCH /plans/{id}).
import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { api, ApiErrorClass } from "../../api/client";
import type { components } from "../../api/schema";
import { Button } from "../../components/Button";
import { Sheet } from "../../components/Sheet";
import { describeChange } from "../../lib/sentences";
import { roundedMinutes } from "../../lib/time";
import type { Units } from "../../lib/units";
import { currentSessionId, forgetSession, hasUnsynced } from "../../offline/queue";
import { syncNow } from "../../offline/sync";
import { joinNames } from "./format";
import { type ExpressedChange, planOps } from "./planOps";
import type { WorkoutState } from "./workoutMachine";
import { saveChange } from "./workoutStore";

type SessionSummary = components["schemas"]["SessionSummary"];
type ItemSummary = components["schemas"]["ItemSummary"];

interface FinishSummaryProps {
  state: WorkoutState;
  units: Units;
}

/** Send what waits; true when the server has all of this workout. */
async function synced(state: WorkoutState): Promise<boolean> {
  // Waits for any save still running (repeats stay synced). Not saved: not synced either.
  if (!(await saveChange(null, state).then(() => true, () => false))) return false;
  await syncNow();
  return !(await hasUnsynced(state.sessionId));
}

class NotSynced extends Error {}

function namesBySlug(state: WorkoutState): Map<string, string> {
  const names = new Map<string, string>();
  for (const item of state.prepared.items) {
    if (item.exercise) names.set(item.exercise.slug, item.exercise.name);
    for (const substitute of item.substitutes) names.set(substitute.slug, substitute.name);
  }
  return names;
}

function itemSentence(t: TFunction, item: ItemSummary, units: Units, locale: string): string {
  const compared = item.compared_to_last;
  if (!compared) return t("summary.first_time");
  // describeChange compares two sets; the summary gives the differences, so compare against 0.
  const kg = Number(compared.kg_delta_top ?? 0);
  const sentence = describeChange(
    { kg, reps: compared.reps_delta_total },
    { kg: 0, reps: 0 },
    units,
    locale,
  );
  return t(sentence.key as "change.same", { ...sentence.values, count: sentence.count });
}

function changeText(
  t: TFunction,
  change: ExpressedChange,
  state: WorkoutState,
  names: Map<string, string>,
) {
  const block = state.blocks.find(
    (b) => b.id === change.itemId || b.members.some((m) => m.itemId === change.itemId),
  );
  const name = joinNames(t, block?.members.map((m) => names.get(m.plannedSlug) ?? m.name) ?? []);
  switch (change.type) {
    case "skip":
      return t("summary.change_skip", { name });
    case "swap":
      return t("summary.change_swap", {
        from: names.get(change.from) ?? change.from,
        to: names.get(change.to) ?? change.to,
      });
    case "add_set":
      return t("summary.change_add_set", { name });
    case "remove_set":
      return t("summary.change_remove_set", { name });
    case "move":
      return t("summary.change_move", { name });
  }
}

function SaveChanges({ state }: { state: WorkoutState }) {
  const { t } = useTranslation();
  const { ops, changes } = planOps(state);
  const names = namesBySlug(state);
  const save = useMutation({
    mutationFn: () =>
      api(`/api/v1/plans/${state.planId}`, {
        method: "PATCH",
        json: {
          base_revision_id: state.prepared.session_template.plan_revision_id,
          ops,
          reason: t("summary.reason"),
        },
      }),
  });
  const [dismissed, setDismissed] = useState(false);
  if (!state.planId || ops.length === 0 || dismissed) return null;

  // Exactly the changes the ops express, once each.
  const lines = [...new Set(changes.map((c) => changeText(t, c, state, names)))];
  const failed = save.error instanceof ApiErrorClass && save.error.code === "plan_changed";

  return (
    <section className="summary__save" aria-labelledby="save-heading">
      <h2 id="save-heading" className="summary__heading">
        {t("summary.save_heading")}
      </h2>
      <ul className="summary__changes">
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      {save.isSuccess ? (
        <p role="status">{t("summary.saved")}</p>
      ) : (
        <>
          <p className="mute">{t("summary.save_body")}</p>
          {save.isError && (
            <p role="alert" className="summary__error">
              {failed ? t("summary.plan_changed") : t("summary.save_failed")}
            </p>
          )}
          {!failed && (
            <div className="summary__buttons">
              <Button busy={save.isPending} onClick={() => save.mutate()}>
                {t("summary.save")}
              </Button>
              <Button variant="quiet" onClick={() => setDismissed(true)}>
                {t("summary.not_now")}
              </Button>
            </div>
          )}
        </>
      )}
    </section>
  );
}

export function FinishSummary({ state, units }: FinishSummaryProps) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const summary = useQuery({
    queryKey: ["session-summary", state.sessionId],
    queryFn: async () => {
      // The summary is computed from what the server has: send everything first.
      if (!(await synced(state))) throw new NotSynced();
      // The session may have a new id after an id conflict (offline/queue.ts).
      const id = await currentSessionId(state.sessionId);
      return api<SessionSummary>(`/api/v1/sessions/${id}/summary`);
    },
    retry: false,
  });
  const { refetch } = summary;

  useEffect(() => {
    const onOnline = () => void refetch();
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [refetch]);

  const names = namesBySlug(state);
  const minutes = summary.data ? roundedMinutes(summary.data.duration_s) : null;

  return (
    <div className="workout workout--summary">
      <section className="field on-dusk workout__field" aria-labelledby="summary-title">
        <div className="workout__grow" />
        <h1 id="summary-title" className="field__title">
          {t("summary.heading")}
        </h1>
        {summary.data && (
          <p className="field__lead num">
            {summary.data.predicted_s === null
              ? t("summary.duration", { count: minutes ?? 0 })
              : t("summary.duration_vs_predicted", {
                  duration: t("summary.duration", { count: minutes ?? 0 }),
                  predicted: t("summary.predicted", {
                    count: roundedMinutes(summary.data.predicted_s),
                  }),
                })}
          </p>
        )}
      </section>
      <Sheet className="workout__sheet">
        {summary.isPending && <p role="status">{t("app.loading")}</p>}
        {summary.isError && (
          <div className="summary__offline" role="status">
            <p className="summary__heading">{t("summary.offline")}</p>
            <p className="mute">{t("summary.offline_body")}</p>
          </div>
        )}
        {summary.data && (
          <ul className="summary__items">
            {/* The summary has no item id; one exercise can appear twice, so the position counts. */}
            {summary.data.items.map((item, index) => (
              <li key={`${index}-${item.exercise_slug}`} className="summary__item">
                <span className="summary__name">
                  {names.get(item.exercise_slug) ?? item.exercise_slug}
                </span>
                <span>{itemSentence(t, item, units, i18n.language)}</span>
                {item.records.length > 0 && (
                  <span className="summary__record">
                    {t("summary.records", {
                      list: new Intl.ListFormat(i18n.language).format(
                        item.records.map((r) => t(`summary.record_${r}`)),
                      ),
                    })}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
        <SaveChanges state={state} />
        <div className="workout__actions">
          <Button
            variant="main"
            block
            onClick={async () => {
              // Keep this device's copy until the server has everything; it syncs later.
              if (await synced(state)) await forgetSession(state.sessionId);
              await navigate({ to: "/" });
            }}
          >
            {t("summary.done")}
          </Button>
        </div>
      </Sheet>
    </div>
  );
}
