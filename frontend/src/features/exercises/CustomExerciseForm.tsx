// Creating a private exercise (spec §9.1): its name, equipment, body region, how it is measured,
// its main muscle and whether it is done one side at a time. Only its owner sees it.
import { useMutation, useQuery } from "@tanstack/react-query";
import { type FormEvent, useId, useState } from "react";
import { useTranslation } from "react-i18next";

import { createExercise, equipmentQuery, type ExerciseIn, musclesQuery } from "../../api/queries";
import { Button } from "../../components/Button";
import { Dialog } from "../../components/Dialog";
import { Field } from "../../components/Field";
import { muscleName } from "../plan/format";
import { equipmentName } from "./equipment";

const REGIONS = ["upper", "lower", "core", "full"] as const;
const MEASURES = ["weight_reps", "reps", "time", "distance", "intervals"] as const;

interface CustomExerciseFormProps {
  initialName?: string;
  onClose: () => void;
  onCreated: (slug: string) => void;
}

export function CustomExerciseForm({ initialName = "", onClose, onCreated }: CustomExerciseFormProps) {
  const { t } = useTranslation();
  const id = useId();
  const equipment = useQuery(equipmentQuery);
  const muscles = useQuery(musclesQuery);
  const [name, setName] = useState(initialName);
  const [showNameError, setShowNameError] = useState(false);
  const [form, setForm] = useState({
    equipment: "",
    body_region: "upper" as ExerciseIn["body_region"],
    measure: "weight_reps" as ExerciseIn["measure"],
    primary: "",
    is_unilateral: false,
  });
  // Until the lists arrive, the first option of each is the choice.
  const chosenEquipment = form.equipment || equipment.data?.[0] || "other";
  const chosenMuscle = form.primary || muscles.data?.[0] || "";

  const create = useMutation({
    mutationFn: () =>
      createExercise({
        name: name.trim(),
        equipment: chosenEquipment,
        body_region: form.body_region,
        measure: form.measure,
        primary_muscles: chosenMuscle ? [chosenMuscle] : [],
        is_unilateral: form.is_unilateral,
        aliases: [],
        cues: [],
        instructions: [],
        secondary_muscles: [],
        pattern: "other",
      }),
    onSuccess: (exercise) => onCreated(exercise.slug),
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) {
      setShowNameError(true);
      return;
    }
    create.mutate();
  };

  const select = (
    key: string,
    label: string,
    value: string,
    options: { value: string; label: string }[],
    onChange: (value: string) => void,
  ) => (
    <div className="form-field">
      <label className="form-field__label" htmlFor={`${id}-${key}`}>
        {label}
      </label>
      <select
        id={`${id}-${key}`}
        className="form-field__input"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );

  return (
    <Dialog labelledBy={`${id}-heading`} onClose={onClose} full>
      <form className="settings__form" onSubmit={submit}>
        <h2 id={`${id}-heading`} className="section-title">
          {t("exercises.form.heading")}
        </h2>
        <p className="mute">{t("exercises.form.intro")}</p>
        <Field
          label={t("exercises.form.name")}
          value={name}
          maxLength={120}
          onChange={(event) => setName(event.target.value)}
          error={showNameError && !name.trim() ? t("exercises.form.name_required") : undefined}
        />
        {select(
          "equipment",
          t("exercises.form.equipment"),
          chosenEquipment,
          (equipment.data ?? ["other"]).map((e) => ({ value: e, label: equipmentName(t, e) })),
          (value) => setForm({ ...form, equipment: value }),
        )}
        {select(
          "region",
          t("exercises.form.body_region"),
          form.body_region,
          REGIONS.map((r) => ({ value: r, label: t(`exercises.form.region.${r}`) })),
          (value) => setForm({ ...form, body_region: value as ExerciseIn["body_region"] }),
        )}
        {select(
          "measure",
          t("exercises.form.measure"),
          form.measure,
          MEASURES.map((m) => ({ value: m, label: t(`exercises.form.measures.${m}`) })),
          (value) => setForm({ ...form, measure: value as ExerciseIn["measure"] }),
        )}
        {select(
          "muscle",
          t("exercises.form.primary"),
          chosenMuscle,
          (muscles.data ?? []).map((m) => ({ value: m, label: muscleName(m) })),
          (value) => setForm({ ...form, primary: value }),
        )}
        <label className="check">
          <input
            type="checkbox"
            checked={form.is_unilateral}
            onChange={(event) => setForm({ ...form, is_unilateral: event.target.checked })}
          />
          <span>{t("exercises.form.unilateral")}</span>
        </label>
        {create.isError && (
          <p className="form-field__error" role="alert">
            {t("exercises.form.failed")}
          </p>
        )}
        <div className="settings__actions">
          <Button type="submit" variant="primary" busy={create.isPending}>
            {t("exercises.form.save")}
          </Button>
          <Button onClick={onClose}>{t("exercises.form.cancel")}</Button>
        </div>
      </form>
    </Dialog>
  );
}
