// Lift (spec §4.1, pictures lift-*): one screen, one job. Always the leave button, the minutes
// left, the exercise, the set with − Set and + Set (not on a warm-up), the plate, the figures with
// − and +, last time, All sets and Set done; one line each only when it applies (side, warm-up, superset partner, why a weight was
// held, "Not synced yet", "This beats it"). On the desktop Enter is Set done, up and down change
// the weight and Shift with them the reps. Styles in `styles/workout.css`.
import { Link } from "@tanstack/react-router";
import { type ReactNode, useEffect, useEffectEvent, useId } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "../../components/Button";
import { Icon } from "../../components/Icon";
import { Plate } from "../../components/Plate";
import { Stepper } from "../../components/Stepper";
import { roundedMinutes } from "../../lib/time";
import { fromDisplay, stepFor, toDisplay, type Units } from "../../lib/units";
import { useSyncStatus } from "../../offline/useSyncStatus";
import { useOnline } from "../../offline/useOnline";
import { useUnsaved } from "../../offline/useUnsaved";
import { formatPlateWeight, lastFigures, liftLines } from "./format";
import { beatsLast, liftPlate, type PlateView } from "./rewards";
import {
  type AdjustField,
  canAddSet,
  lastSetAction,
  type StepView,
  timeLeftS,
  type WorkoutState,
} from "./workoutMachine";

/** The plate as drawn on a phone; CSS shrinks it to 170 on a small phone, then down to 140. */
const PHONE_PLATE = 228;
const MAX_KG = 9999;
const MAX_REPS = 1000;

interface LiftFieldProps {
  state: WorkoutState;
  step: StepView;
  units: Units;
  /** Without it no pain is shown, not even as the reason a weight was held (spec §5.3). */
  healthConsent?: boolean;
  /** The desktop keys work only while nothing covers the screen (a sheet, a dialog). */
  keys?: boolean;
  onAdjust: (field: AdjustField, value: string | number) => void;
  onSetDone: () => void;
  onAllSets: () => void;
  /** One set more or fewer of this exercise; in a superset one round. */
  onAddSet: () => void;
  onRemoveSet: () => void;
}

/**
 * The short line beside the leave button: a save that failed on this phone, sets the server
 * turned down, or sets waiting for a signal. Empty while all is well, so it does not flicker
 * after every Set done. Always in the page, so screen readers hear it change.
 */
function SyncLine({ sessionId }: { sessionId: string }) {
  const { t } = useTranslation();
  const status = useSyncStatus();
  const unsaved = useUnsaved(sessionId);
  const online = useOnline();
  const text = unsaved
    ? t("sync.unsaved")
    : status.failed > 0
      ? t("sync.failed")
      : status.pending > 0 && (status.stalled || !online)
        ? t("sync.not_synced")
        : "";
  return (
    <p className="lift__sync" role="status">
      {text}
    </p>
  );
}

/**
 * The top of Lift and Rest (spec §4.1, §4.2): the button that leaves the workout open and goes
 * to Today (an installed app has no Back button), the sync line and the minutes left, then
 * whatever the screen adds (Rest's sound switch).
 */
export function WorkoutTop({ state, children }: { state: WorkoutState; children?: ReactNode }) {
  const { t } = useTranslation();
  // No time left to predict (all skipped, or no prediction): the line is left out, never
  // "0 min left" (spec §1).
  const minutes = roundedMinutes(timeLeftS(state));
  return (
    <div className="lift__top">
      <Link to="/" className="icon-button lift__leave" aria-label={t("workout.leave")}>
        <Icon name="chevron-down" />
      </Link>
      <SyncLine sessionId={state.sessionId} />
      {minutes > 0 && (
        <p className="lift__left num">{t("workout.min_left", { count: minutes })}</p>
      )}
      {children}
    </div>
  );
}

function LiftPlate({ view, step, units }: { view: PlateView; step: StepView; units: Units }) {
  const { t, i18n } = useTranslation();
  if (view.kind === "plain") {
    // A held lift has no goal (spec §5.3); the line under the figures says why.
    // Its text equivalent stays neutral: it never tells of pain (spec §2.5, §5.3).
    return <Plate size={PHONE_PLATE} state="plain" label={t("plate.held_label")} />;
  }
  if (view.kind === "work") {
    const counts = { done: view.done, total: view.total };
    return (
      <Plate
        size={PHONE_PLATE}
        state="work"
        top={t("plate.sets_done")}
        value={t("plate.sets_done_value", counts)}
        fraction={view.total > 0 ? view.done / view.total : 0}
        label={t("plate.sets_done_label", counts)}
      />
    );
  }
  const weight = formatPlateWeight(view.goal.next, units, i18n.language);
  return (
    <Plate
      size={PHONE_PLATE}
      state="next"
      // "Next plate", so nobody loads that weight by mistake (spec §2.5).
      top={t("plate.next_plate")}
      value={weight}
      fraction={view.goal.fraction}
      label={t("plate.to_go_label", {
        name: step.name,
        weight,
        left: formatPlateWeight(view.goal.toGo, units, i18n.language),
      })}
    />
  );
}

/** Spec §5.3: a weight held instead of increased says why. Pain only with health consent. */
function heldReason(step: StepView, healthConsent: boolean): "held_pain" | "held_deload" | null {
  if (step.reason === "hold_pain" && healthConsent) return "held_pain";
  if (step.reason === "deload") return "held_deload";
  return null;
}

/** Typing goes to the field: no key of the page acts while one has the focus. */
function isTextEntry(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.closest("input, textarea, select, [contenteditable]") !== null
  );
}

/** A control that Enter presses: a button, a link, a disclosure. */
function isPressable(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest("button, a, summary") !== null;
}

/**
 * Whether the focus came by keyboard (Tab) rather than a click: the heuristic browsers use for
 * `:focus-visible`, kept here because a click on + focuses the button (Chrome, Safari) and
 * Enter after it must still be Set done. Shared by the page: there is one pointer.
 */
const modality = { pointer: false };

function rememberModality(event: Event) {
  modality.pointer = event.type === "pointerdown";
}

export function LiftField({
  state,
  step,
  units,
  healthConsent = false,
  keys = true,
  onAdjust,
  onSetDone,
  onAllSets,
  onAddSet,
  onRemoveSet,
}: LiftFieldProps) {
  const { t, i18n } = useTranslation();
  const headingId = useId();
  const { values, target } = step;
  const weighted = values.kg !== null || step.measure === "weight_reps";
  const kg = toDisplay(values.kg ?? "0", units);
  const kgStep = stepFor(units, Number(step.stepKg));

  const block = state.blocks[step.cursor.itemIndex];
  const partners =
    block?.group && step.kind === "working"
      ? block.members
          .filter((m, i) => i !== step.cursor.memberIndex && !m.skipped)
          .map((m) => m.name)
      : [];
  const lines = liftLines(t, step, partners);
  const held = heldReason(step, healthConsent);

  const setWeight = (value: number) =>
    onAdjust("kg", fromDisplay(Math.min(MAX_KG, Math.max(0, value)), units));

  // The desktop keys (spec §4.1), read with the figures of the latest render.
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (!keys || event.defaultPrevented || isTextEntry(event.target)) return;
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === "Enter") {
      // A control reached with Tab keeps Enter for itself; after a click Enter is Set done.
      if (isPressable(event.target) && !modality.pointer) return;
      // A held Enter logs one set, not one per repeat. Default prevented: the focused + is
      // not pressed as well.
      if (!event.repeat) onSetDone();
      event.preventDefault();
      return;
    }
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    const direction = event.key === "ArrowUp" ? 1 : -1;
    if (event.shiftKey || !weighted) {
      if (values.reps === null) return;
      onAdjust("reps", Math.min(MAX_REPS, Math.max(0, values.reps + direction)));
    } else {
      // Rounded to the step's precision, as the stepper does.
      setWeight(Math.round((kg + direction * kgStep) * 1000) / 1000);
    }
    event.preventDefault();
  });
  useEffect(() => {
    // A new screen starts with no focus from a click.
    modality.pointer = false;
    const listener = (event: KeyboardEvent) => onKey(event);
    const tabbed = (event: KeyboardEvent) => event.key === "Tab" && rememberModality(event);
    document.addEventListener("pointerdown", rememberModality, true);
    document.addEventListener("keydown", tabbed, true);
    document.addEventListener("keydown", listener);
    return () => {
      document.removeEventListener("pointerdown", rememberModality, true);
      document.removeEventListener("keydown", tabbed, true);
      document.removeEventListener("keydown", listener);
    };
  }, []);

  return (
    <section className="lift" aria-labelledby={headingId}>
      <WorkoutTop state={state} />

      <h1 id={headingId} tabIndex={-1} className="lift__name">
        {step.name}
      </h1>
      <div className="lift__line">
        <div className="lift__lines">
          {lines.side && <p className="lift__side">{lines.side}</p>}
          <p className="lift__set">{lines.set}</p>
          {lines.partner && <p className="lift__partner">{lines.partner}</p>}
        </div>
        {step.kind === "working" && (
          <div className="lift__sets">
            <Button
              size="small"
              aria-label={t("workout.fewer_sets")}
              disabled={lastSetAction(state) === null}
              onClick={onRemoveSet}
            >
              <Icon name="minus" />
              {t("workout.set_button")}
            </Button>
            <Button
              size="small"
              aria-label={t("workout.more_sets")}
              disabled={!canAddSet(state, step.blockId)}
              onClick={onAddSet}
            >
              <Icon name="plus" />
              {t("workout.set_button")}
            </Button>
          </div>
        )}
      </div>

      <div className="lift__plate">
        <LiftPlate view={liftPlate(state, step, units)} step={step} units={units} />
      </div>

      <div className="lift__figures">
        {weighted && (
          <Stepper
            figureFirst
            label={t("workout.weight")}
            unit={units}
            value={kg}
            step={kgStep}
            max={MAX_KG}
            onChange={(value) => value !== null && setWeight(value)}
          />
        )}
        {values.reps !== null && (
          <Stepper
            figureFirst
            label={t("workout.reps")}
            unit={t("workout.reps")}
            value={values.reps}
            step={1}
            min={0}
            max={MAX_REPS}
            lessLabel={t("workout.fewer_reps")}
            moreLabel={t("workout.more_reps")}
            onChange={(value) => value !== null && onAdjust("reps", Math.round(value))}
          />
        )}
        {values.distance_m !== null && (
          <Stepper
            figureFirst
            label={t("workout.metres")}
            unit={t("workout.metres")}
            value={values.distance_m}
            step={10}
            max={1_000_000}
            onChange={(value) => value !== null && onAdjust("distance_m", Math.round(value))}
          />
        )}
        {values.reps === null && values.distance_m === null && values.duration_s !== null && (
          <Stepper
            figureFirst
            label={t("workout.seconds")}
            unit={t("workout.seconds")}
            value={values.duration_s}
            step={target.kind === "intervals" ? 30 : 5}
            max={36_000}
            onChange={(value) => value !== null && onAdjust("duration_s", Math.round(value))}
          />
        )}
      </div>

      <p className="lift__last">
        <span>
          {step.last
            ? t("workout.last_time", { figures: lastFigures(t, step.last, units, i18n.language) })
            : step.firstTime && t("workout.first_lift")}
        </span>
        {beatsLast(step) && <span className="lift__beats">{t("workout.beats_it")}</span>}
      </p>
      {step.typeWeight && <p className="lift__why">{t("workout.type_warmup_weight")}</p>}
      {held && <p className="lift__why">{t(`workout.${held}`)}</p>}

      <div className="lift__actions">
        <Button size="workout" className="lift__all" onClick={onAllSets}>
          {t("workout.all_sets")}
        </Button>
        <Button
          variant="primary"
          size="workout"
          className="lift__done"
          aria-keyshortcuts="Enter"
          onClick={onSetDone}
        >
          {t("workout.set_done")}
        </Button>
      </div>
      <p className="lift__keys">{t("workout.keys")}</p>
    </section>
  );
}
