// The sets sheet in All sets (until plan 2 Task 10 rewrites it): every set of the current
// exercise with last time and today, the optional per-set details (pain only with health
// consent, spec §11), changing the exercise and finishing early.
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "../../components/Button";
import type { Units } from "../../lib/units";
import { formatSet, joinNames } from "./format";
import { SwapSheet } from "./SwapSheet";
import {
  blockSteps,
  currentBlockIndex,
  lastTimeFor,
  liveSets,
  stepKey,
  type WorkoutEvent,
  type WorkoutState,
} from "./workoutMachine";

/** Events as the screen sends them; it adds the new ids for SET_DONE and ADD_SET. */
export type UiEvent =
  | Exclude<WorkoutEvent, { type: "SET_DONE" } | { type: "ADD_SET" }>
  | { type: "SET_DONE" }
  | { type: "ADD_SET" };

interface SetsSheetProps {
  state: WorkoutState;
  units: Units;
  healthConsent: boolean;
  onEvent: (event: UiEvent) => void;
}

const PAIN_SCORES = Array.from({ length: 11 }, (_, i) => i);

function SetRows({ state, units }: { state: WorkoutState; units: Units }) {
  const { t, i18n } = useTranslation();
  const itemIndex = currentBlockIndex(state);
  const block = state.blocks[itemIndex];
  if (!block) return null;
  const logged = new Map(liveSets(state).map((s) => [s.stepKey, s]));
  const current = state.cursor;
  const isGroup = block.group !== null;

  return (
    <table className="sets">
      <caption className="visually-hidden">
        {t("workout.sets_caption", {
          name: joinNames(
            t,
            block.members.map((m) => m.name),
          ),
        })}
      </caption>
      <thead>
        <tr>
          <th scope="col">{t("workout.col_set")}</th>
          <th scope="col">{t("workout.col_last")}</th>
          <th scope="col">{t("workout.col_today")}</th>
        </tr>
      </thead>
      <tbody>
        {[...blockSteps(block, itemIndex)].map((cursor) => {
          const exercise = block.members[cursor.memberIndex]!;
          const set = exercise.sets[cursor.setIndex]!;
          const key = stepKey(set, cursor.side);
          const done = logged.get(key);
          const isNow =
            current !== null &&
            current.itemIndex === itemIndex &&
            current.memberIndex === cursor.memberIndex &&
            current.setIndex === cursor.setIndex &&
            current.side === cursor.side;
          const last = lastTimeFor(state, exercise, set, cursor.side);
          const lastText = last ? formatSet(t, last, units, i18n.language) : t("workout.none");
          const side = cursor.side && (
            <>
              {" "}
              <span aria-hidden="true">
                {t(
                  cursor.side === "right" ? "workout.side_short_right" : "workout.side_short_left",
                )}
              </span>
              <span className="visually-hidden">
                {t(cursor.side === "right" ? "workout.side_right" : "workout.side_left")}
              </span>
            </>
          );
          return (
            <tr key={key} className={isNow ? "sets__now" : undefined}>
              <th scope="row">
                {set.kind === "warmup" ? t("workout.warmup") : set.index + 1}
                {side}
              </th>
              <td className="mute">
                {isGroup
                  ? t("workout.member_last", { name: exercise.name, last: lastText })
                  : lastText}
              </td>
              <td>
                {done ? (
                  <>
                    {formatSet(t, done, units, i18n.language)}{" "}
                    <span aria-hidden="true">{t("workout.tick")}</span>
                    <span className="visually-hidden">{t("workout.logged")}</span>
                  </>
                ) : isNow ? (
                  t(state.phase === "rest" ? "workout.up_next" : "workout.now")
                ) : null}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function LastSetDetails({ state, healthConsent, onEvent }: Omit<SetsSheetProps, "units">) {
  const { t } = useTranslation();
  const set = state.lastSetId ? state.sets[state.lastSetId] : undefined;
  if (!set) return null;
  return (
    <fieldset className="workout__details">
      <legend>{t("workout.last_set")}</legend>
      {healthConsent && (
        <label className="workout__detail">
          <span>{t("workout.pain")}</span>
          <select
            value={set.pain ?? ""}
            onChange={(event) =>
              onEvent({
                type: "SET_PAIN",
                setId: set.id,
                value: event.target.value === "" ? null : Number(event.target.value),
              })
            }
          >
            <option value="">{t("workout.pain_none")}</option>
            {PAIN_SCORES.map((score) => (
              <option key={score} value={score}>
                {score}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="workout__detail">
        <span>{t("workout.note")}</span>
        <input
          key={set.id}
          type="text"
          maxLength={500}
          defaultValue={set.note ?? ""}
          onBlur={(event) => {
            if (event.target.value !== (set.note ?? "")) {
              onEvent({ type: "SET_NOTE", setId: set.id, note: event.target.value });
            }
          }}
        />
      </label>
    </fieldset>
  );
}

function ChangeExercise({
  state,
  onEvent,
  onSwap,
}: {
  state: WorkoutState;
  onEvent: (e: UiEvent) => void;
  onSwap: () => void;
}) {
  const { t } = useTranslation();
  const itemIndex = currentBlockIndex(state);
  const block = state.blocks[itemIndex];
  if (!block || state.cursor === null) return null;
  const exercise = block.members[state.cursor.memberIndex]!;
  const canSwap = (state.prepared.items[exercise.preparedIndex]?.substitutes.length ?? 0) > 0;
  const started = liveSets(state).some((s) =>
    block.members.some((m) => m.itemId === s.itemId),
  );
  const later = state.blocks.findIndex((b, i) => i > itemIndex && !b.skipped);

  return (
    <details className="workout__change">
      <summary>{t("workout.change")}</summary>
      <div className="workout__change-list">
        {canSwap && (
          <Button variant="secondary" onClick={onSwap}>
            {t("workout.swap")}
          </Button>
        )}
        <Button variant="secondary" onClick={() => onEvent({ type: "ADD_SET" })}>
          {t("workout.add_set")}
        </Button>
        <Button variant="danger" onClick={() => onEvent({ type: "REMOVE_SET" })}>
          {t("workout.remove_set")}
        </Button>
        {!started && later !== -1 && (
          <Button
            variant="secondary"
            onClick={() => onEvent({ type: "MOVE_ITEM", itemId: block.id, toIndex: later })}
          >
            {t("workout.do_later")}
          </Button>
        )}
        <Button variant="secondary" onClick={() => onEvent({ type: "SKIP_ITEM" })}>
          {t("workout.skip_exercise")}
        </Button>
      </div>
    </details>
  );
}

/** Finish workout now (spec §4.3), asked first: what is not logged yet is marked skipped. */
function FinishEarly({ onFinish }: { onFinish: () => void }) {
  const { t } = useTranslation();
  const [confirming, setConfirming] = useState(false);
  if (!confirming) {
    return (
      <Button block className="workout__finish" onClick={() => setConfirming(true)}>
        {t("workout.finish")}
      </Button>
    );
  }
  return (
    <div className="workout__finish" role="group" aria-labelledby="finish-confirm">
      <p id="finish-confirm">{t("workout.finish_confirm")}</p>
      <div className="workout__actions">
        <Button onClick={() => setConfirming(false)}>{t("workout.keep_going")}</Button>
        <Button onClick={onFinish}>{t("workout.finish_now")}</Button>
      </div>
    </div>
  );
}

export function SetsSheet({ state, units, healthConsent, onEvent }: SetsSheetProps) {
  const { t } = useTranslation();
  const [swapping, setSwapping] = useState(false);
  const exercise = state.cursor
    ? state.blocks[state.cursor.itemIndex]!.members[state.cursor.memberIndex]!
    : undefined;

  if (swapping && exercise) {
    return (
      <section className="sheet workout__sheet">
        <SwapSheet
          name={exercise.name}
          substitutes={state.prepared.items[exercise.preparedIndex]?.substitutes ?? []}
          onPick={(slug) => {
            onEvent({ type: "SWAP", itemId: exercise.itemId, slug });
            setSwapping(false);
          }}
          onCancel={() => setSwapping(false)}
        />
      </section>
    );
  }

  return (
    <section className="sheet workout__sheet">
      <SetRows state={state} units={units} />
      {/* Set done lives on Lift; Rest has no primary button (spec §2.4). */}
      {state.phase === "rest" && (
        <div className="workout__actions">
          <Button size="workout" onClick={() => onEvent({ type: "REST_ADD_30" })}>
            {t("workout.add_30")}
          </Button>
          <Button size="workout" onClick={() => onEvent({ type: "REST_SKIP" })}>
            {t("workout.skip_rest")}
          </Button>
        </div>
      )}
      {state.phase !== "lift" && (
        <LastSetDetails state={state} healthConsent={healthConsent} onEvent={onEvent} />
      )}
      <ChangeExercise state={state} onEvent={onEvent} onSwap={() => setSwapping(true)} />
      {/* With nothing logged a workout does not finish (spec §4.4). */}
      {state.phase !== "empty" && <FinishEarly onFinish={() => onEvent({ type: "FINISH" })} />}
    </section>
  );
}
