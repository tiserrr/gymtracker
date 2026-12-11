// Plan-level fields (spec §9.2) and one workout's own fields.
//
// Plan: name, schedule (fixed weekdays or a rotation) with each workout's weekday, start date,
// deload, the substitutions table ("instead of X, do Y, because Z") and notes, shown as safe
// markdown and edited as plain text.
// Workout: name, weekday, sections (add, rename, remove), notes, and removing the workout.
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useDeferredValue, useId, useState } from "react";
import { useTranslation } from "react-i18next";

import { exerciseSearchQuery } from "../../api/queries";
import { Button } from "../../components/Button";
import { Markdown } from "../../lib/markdown";
import { TextArea } from "./ItemEditor";
import { WEEKDAYS, weekdayName } from "./format";
import {
  addSection,
  DELOAD_WEEKS,
  MAX_NAME_LENGTH,
  MAX_NOTES_LENGTH,
  PLAN_ID,
  type PlanDocument,
  type PlanOp,
  removeEntity,
  renameWorkout,
  type Substitution,
  update,
  type Workout,
} from "./ops";
import { usePlan } from "./planContext";
import { NumberField } from "./SetRows";

/** A one-line text input that saves when the user leaves it (empty is refused). */
export function TextField({
  label,
  value,
  maxLength = MAX_NAME_LENGTH,
  onCommit,
  allowEmpty = false,
}: {
  label: string;
  value: string;
  maxLength?: number;
  onCommit: (value: string) => void;
  allowEmpty?: boolean;
}) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    const text = draft?.trim();
    setDraft(null);
    if (text === undefined || text === value) return;
    if (text === "" && !allowEmpty) return;
    onCommit(text);
  };
  return (
    <div className="num-field num-field--wide">
      <label htmlFor={id} className="num-field__label">
        {label}
      </label>
      <input
        id={id}
        className="num-field__input"
        maxLength={maxLength}
        value={draft ?? value}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => event.key === "Enter" && commit()}
      />
    </div>
  );
}

/** Seven day buttons; a day another workout already has says so and cannot be picked. */
export function WeekdayPicker({ workout, doc }: { workout: Workout; doc: PlanDocument }) {
  const { t, i18n } = useTranslation();
  const { change } = usePlan();
  const owner = new Map(
    (doc.workouts ?? [])
      .filter((w) => w.id !== workout.id && w.weekday !== null && w.weekday !== undefined)
      .map((w) => [w.weekday!, w.name]),
  );
  const choose = (day: number | null) =>
    void change(() => [update(workout.id, { weekday: day })]);
  return (
    <div className="weekdays" role="group" aria-label={t("plan.weekday_of", { name: workout.name })}>
      {WEEKDAYS.map((day) => {
        const taken = owner.get(day);
        const on = workout.weekday === day;
        return (
          <button
            key={day}
            type="button"
            className="weekdays__day"
            aria-pressed={on}
            aria-disabled={taken !== undefined || undefined}
            aria-label={
              taken === undefined
                ? weekdayName(day, i18n.language)
                : t("plan.day_taken", { day: weekdayName(day, i18n.language), name: taken })
            }
            title={taken === undefined ? undefined : t("plan.day_taken", { day: weekdayName(day, i18n.language), name: taken })}
            onClick={() => {
              if (taken === undefined) choose(on ? null : day);
            }}
          >
            {weekdayName(day, i18n.language, "short")}
          </button>
        );
      })}
    </div>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section className="settings-group" aria-labelledby={id}>
      <h3 id={id} className="settings-group__title">
        {title}
      </h3>
      {children}
    </section>
  );
}

/** Notes shown as markdown, edited as plain text. */
function Notes({ value, onCommit, label }: { value: string; onCommit: (v: string) => void; label: string }) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  return editing ? (
    <>
      <TextArea
        label={label}
        value={value}
        rows={8}
        maxLength={MAX_NOTES_LENGTH}
        hint={t("plan.notes_hint")}
        onCommit={onCommit}
      />
      <Button variant="quiet" onClick={() => setEditing(false)}>
        {t("plan.notes_done")}
      </Button>
    </>
  ) : (
    <>
      {value.trim() ? (
        <Markdown source={value} headingLevel={4} className="notes" />
      ) : (
        <p className="mute">{t("plan.no_notes")}</p>
      )}
      <Button variant="quiet" onClick={() => setEditing(true)}>
        {t("plan.edit_notes")}
      </Button>
    </>
  );
}

function Substitutions({ rows }: { rows: Substitution[] }) {
  const { t } = useTranslation();
  const { change, nameOf } = usePlan();
  const [avoid, setAvoid] = useState("");
  const [use, setUse] = useState("");
  const [reason, setReason] = useState("");
  const deferred = useDeferredValue(use);
  const matches = useQuery({ ...exerciseSearchQuery(deferred, null), enabled: deferred.trim().length > 1 });
  const chosen = matches.data?.find((e) => e.name.toLowerCase() === use.trim().toLowerCase());
  const listId = useId();
  const avoidId = useId();
  const useId_ = useId();
  const reasonId = useId();
  const save = (next: Substitution[]) =>
    void change(() => [update(PLAN_ID, { substitutions: next })]);
  const missing = !avoid.trim()
    ? t("plan.sub_need_avoid")
    : !chosen
      ? t("plan.sub_need_use")
      : null;

  return (
    <>
      {rows.length > 0 ? (
        <table className="subs">
          <caption className="visually-hidden">{t("plan.substitutions")}</caption>
          <thead>
            <tr>
              <th scope="col">{t("plan.sub_avoid")}</th>
              <th scope="col">{t("plan.sub_use")}</th>
              <th scope="col">{t("plan.sub_reason")}</th>
              <th scope="col">
                <span className="visually-hidden">{t("plan.remove")}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => (
              <tr key={`${row.avoid}-${row.use}-${i}`}>
                <td>{row.avoid}</td>
                <td>{nameOf(row.use)}</td>
                <td className="mute">{row.reason}</td>
                <td>
                  <button
                    type="button"
                    className="subs__remove"
                    aria-label={t("plan.remove_named", { name: row.avoid })}
                    onClick={() => save(rows.filter((_, j) => j !== i))}
                  >
                    <span aria-hidden="true">{"×"}</span>
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="mute">{t("plan.no_substitutions")}</p>
      )}
      <form
        className="subs__add"
        onSubmit={(event) => {
          event.preventDefault();
          if (missing || !chosen) return;
          save([...rows, { avoid: avoid.trim(), use: chosen.slug, reason: reason.trim() }]);
          setAvoid("");
          setUse("");
          setReason("");
        }}
      >
        <div className="num-field">
          <label htmlFor={avoidId} className="num-field__label">
            {t("plan.sub_avoid")}
          </label>
          <input
            id={avoidId}
            className="num-field__input"
            maxLength={200}
            value={avoid}
            onChange={(e) => setAvoid(e.target.value)}
          />
        </div>
        <div className="num-field">
          <label htmlFor={useId_} className="num-field__label">
            {t("plan.sub_use")}
          </label>
          <input
            id={useId_}
            className="num-field__input"
            list={listId}
            value={use}
            onChange={(e) => setUse(e.target.value)}
          />
          <datalist id={listId}>
            {(matches.data ?? []).map((e) => (
              <option key={e.slug} value={e.name} />
            ))}
          </datalist>
        </div>
        <div className="num-field">
          <label htmlFor={reasonId} className="num-field__label">
            {t("plan.sub_reason")}
          </label>
          <input
            id={reasonId}
            className="num-field__input"
            maxLength={2000}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </div>
        <Button type="submit" aria-disabled={missing !== null || undefined}>
          {t("plan.sub_add")}
        </Button>
        {missing && (avoid || use) && <p className="form-field__hint">{missing}</p>}
      </form>
    </>
  );
}

/** Switching to fixed weekdays clears days that two workouts share (the server refuses those). */
function scheduleIntent(schedule: "weekdays" | "rotation") {
  return (doc: PlanDocument): PlanOp[] => {
    const ops: PlanOp[] = [update(PLAN_ID, { schedule })];
    if (schedule === "weekdays") {
      const seen = new Set<number>();
      for (const w of doc.workouts ?? []) {
        if (w.weekday === null || w.weekday === undefined) continue;
        if (seen.has(w.weekday)) ops.unshift(update(w.id, { weekday: null }));
        seen.add(w.weekday);
      }
    }
    return ops;
  };
}

export function PlanSettings({ headingId }: { headingId?: string }) {
  const { t } = useTranslation();
  const { plan, change } = usePlan();
  const doc = plan.document;
  const save = (fields: Record<string, unknown>) =>
    void change(() => [update(PLAN_ID, fields)]);
  const dateId = useId();
  const deload = doc.deload ?? null;

  return (
    <div className="plan-settings">
      <h2 id={headingId} className="inspector__title">
        {t("plan.settings")}
      </h2>
      <TextField label={t("plan.name")} value={doc.name} onCommit={(name) => save({ name })} />

      <Group title={t("plan.schedule")}>
        <fieldset className="segmented">
          <legend className="visually-hidden">{t("plan.schedule")}</legend>
          {(["weekdays", "rotation"] as const).map((schedule) => (
            <label key={schedule}>
              <input
                type="radio"
                name="schedule"
                checked={doc.schedule === schedule}
                onChange={() => void change(scheduleIntent(schedule))}
              />
              {t(schedule === "weekdays" ? "plan.schedule_weekdays" : "plan.schedule_rotation")}
            </label>
          ))}
        </fieldset>
        <p className="form-field__hint">
          {t(doc.schedule === "weekdays" ? "plan.weekdays_hint" : "plan.rotation_hint")}
        </p>
        {doc.schedule === "weekdays" &&
          (doc.workouts ?? []).map((workout) => (
            <div key={workout.id} className="settings-row">
              <span className="settings-row__label">{workout.name}</span>
              <WeekdayPicker workout={workout} doc={doc} />
            </div>
          ))}
      </Group>

      <Group title={t("plan.started_on")}>
        <div className="num-field">
          <label htmlFor={dateId} className="num-field__label">
            {t("plan.started_on_label")}
          </label>
          <input
            id={dateId}
            type="date"
            className="num-field__input"
            value={doc.started_on ?? ""}
            onChange={(event) => save({ started_on: event.target.value || null })}
          />
        </div>
      </Group>

      <Group title={t("plan.deload")}>
        <label className="check">
          <input
            type="checkbox"
            checked={deload !== null}
            onChange={() =>
              save({ deload: deload ? null : { every_weeks: 7, set_factor: 0.5 } })
            }
          />
          <span>{t("plan.deload_on")}</span>
        </label>
        {deload && (
          <>
            <NumberField
              label={t("plan.deload_every")}
              value={deload.every_weeks}
              min={DELOAD_WEEKS.min}
              max={DELOAD_WEEKS.max}
              onCommit={(v) => save({ deload: { ...deload, every_weeks: v } })}
            />
            <p className="form-field__hint">
              {t("plan.deload_hint", {
                weeks: deload.every_weeks,
                percent: Math.round((deload.set_factor ?? 0.5) * 100),
              })}
            </p>
          </>
        )}
      </Group>

      <Group title={t("plan.substitutions")}>
        <Substitutions rows={doc.substitutions ?? []} />
      </Group>

      <Group title={t("plan.notes")}>
        <Notes value={doc.notes ?? ""} label={t("plan.notes")} onCommit={(notes) => save({ notes })} />
      </Group>
    </div>
  );
}

/** One workout's own fields. `onRemoved` runs after "Remove workout". */
export function WorkoutSettings({
  workout,
  onRemove,
}: {
  workout: Workout;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  const { plan, change } = usePlan();
  const [sectionName, setSectionName] = useState("");
  const sectionId = useId();
  const sections = workout.sections ?? [];
  return (
    <div className="plan-settings">
      <TextField
        label={t("plan.workout_name")}
        value={workout.name}
        onCommit={(name) => void change(() => [renameWorkout(workout.id, name)])}
      />
      {plan.document.schedule === "weekdays" && (
        <Group title={t("plan.weekday")}>
          <WeekdayPicker workout={workout} doc={plan.document} />
        </Group>
      )}
      <Group title={t("plan.sections")}>
        <p className="form-field__hint">{t("plan.sections_hint")}</p>
        <ul className="sections-list">
          {sections.map((section, i) => (
            <li key={section.id} className="sections-list__row">
              <TextField
                label={t("plan.section_n", { n: i + 1 })}
                value={section.name ?? ""}
                allowEmpty
                onCommit={(name) => void change(() => [update(section.id, { name: name || null })])}
              />
              <Button
                variant="quiet"
                disabled={sections.length <= 1 || (section.items ?? []).length > 0}
                onClick={() => void change(() => [removeEntity(section.id)])}
              >
                {t("plan.remove_section")}
              </Button>
            </li>
          ))}
        </ul>
        <p className="form-field__hint">{t("plan.remove_section_hint")}</p>
        <form
          className="sections-add"
          onSubmit={(event) => {
            event.preventDefault();
            const name = sectionName.trim();
            void change((doc) => {
              const now = (doc.workouts ?? []).find((w) => w.id === workout.id);
              return now ? [addSection(now, name || null)] : [];
            });
            setSectionName("");
          }}
        >
          <div className="num-field">
            <label htmlFor={sectionId} className="num-field__label">
              {t("plan.new_section")}
            </label>
            <input
              id={sectionId}
              className="num-field__input"
              maxLength={MAX_NAME_LENGTH}
              value={sectionName}
              onChange={(e) => setSectionName(e.target.value)}
            />
          </div>
          <Button type="submit">{t("plan.add_section")}</Button>
        </form>
      </Group>
      <Group title={t("plan.workout_notes")}>
        <Notes
          value={workout.notes ?? ""}
          label={t("plan.workout_notes")}
          onCommit={(notes) => void change(() => [update(workout.id, { notes })])}
        />
      </Group>
      <Button onClick={onRemove}>{t("plan.remove_workout")}</Button>
    </div>
  );
}
