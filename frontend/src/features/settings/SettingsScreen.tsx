// Settings: units, time zone, weight steps per equipment, time-prediction defaults, consent to
// pain scores, "Download my data", signing out and "Delete my account". The training choices
// are one form with one Save button; the rest act on their own.
import { useMutation, useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type FormEvent, useId, useState } from "react";
import { useTranslation } from "react-i18next";

import type { Me } from "../../api/client";
import { meQuery, saveSettings, type SettingsIn } from "../../api/queries";
import { Button } from "../../components/Button";
import { SignOutButton } from "../../components/SignOut";
import { Stepper } from "../../components/Stepper";
import { timeZoneOptions } from "../../lib/time";
import type { Units } from "../../lib/units";
import { Page } from "../placeholders/Page";
import { ConsentSection } from "./ConsentSection";
import { DeleteAccount } from "./DeleteAccount";
import { ExportSection } from "./ExportSection";

type Increments = SettingsIn["increments"];
const EQUIPMENT: (keyof Increments)[] = ["barbell", "dumbbell", "machine", "cable", "kettlebell", "other"];

/** The settings as the form edits them, from what the server sent. */
function formFrom(me: Me): SettingsIn {
  const stored = me.settings.increments;
  const increments = Object.fromEntries(
    EQUIPMENT.map((name) => [name, Number(stored[name] ?? 2.5)]),
  ) as Increments;
  return {
    units: me.settings.units === "lb" ? "lb" : "kg",
    timezone: me.settings.timezone,
    locale: "en",
    increments,
    default_seconds_per_rep: Number(me.settings.default_seconds_per_rep),
    default_setup_s: Number(me.settings.default_setup_s),
  };
}

export function SettingsScreen() {
  const { t } = useTranslation();
  // The route guard has loaded `Me` already.
  const me = useSuspenseQuery(meQuery).data!;

  return (
    <Page title={t("nav.settings")}>
      <div className="settings">
        <TrainingSettings me={me} />
        <ConsentSection me={me} />
        <ExportSection isDemo={me.is_demo} />
        <section className="settings__section" aria-labelledby="account-heading">
          <h2 id="account-heading" className="section-title">
            {t("settings.account_heading")}
          </h2>
          <p>{t("settings.signed_in_as", { email: me.email })}</p>
          <Link to="/privacy" className="settings__link">
            {t("settings.privacy_link")}
          </Link>
          <SignOutButton>{t("nav.sign_out")}</SignOutButton>
        </section>
        <DeleteAccount email={me.email} />
      </div>
    </Page>
  );
}

function TrainingSettings({ me }: { me: Me }) {
  const { t } = useTranslation();
  const id = useId();
  const [form, setForm] = useState<SettingsIn>(() => formFrom(me));
  const save = useMutation({ mutationFn: () => saveSettings(form) });
  const change = (patch: Partial<SettingsIn>) => {
    save.reset();
    setForm((current) => ({ ...current, ...patch }));
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    save.mutate();
  };

  return (
    <form className="settings__section settings__form" onSubmit={submit}>
      <fieldset className="settings__group">
        <legend className="section-title">{t("settings.units_heading")}</legend>
        <div className="segmented">
          {(["kg", "lb"] as const).map((option: Units) => (
            <label key={option}>
              <input
                type="radio"
                name="units"
                value={option}
                checked={form.units === option}
                onChange={() => change({ units: option })}
              />
              {t(option === "kg" ? "onboarding.units_kg" : "onboarding.units_lb")}
            </label>
          ))}
        </div>
      </fieldset>

      <div className="form-field">
        <label className="section-title" htmlFor={`${id}-tz`}>
          {t("settings.timezone_label")}
        </label>
        <select
          id={`${id}-tz`}
          className="form-field__input"
          value={form.timezone}
          aria-describedby={`${id}-tz-hint`}
          onChange={(event) => change({ timezone: event.target.value })}
        >
          {timeZoneOptions(form.timezone).map((zone) => (
            <option key={zone} value={zone}>
              {zone.replaceAll("_", " ")}
            </option>
          ))}
        </select>
        <p id={`${id}-tz-hint`} className="form-field__hint">
          {t("settings.timezone_hint")}
        </p>
      </div>

      <fieldset className="settings__group" aria-describedby={`${id}-steps-hint`}>
        <legend className="section-title">{t("settings.increments_heading")}</legend>
        <p id={`${id}-steps-hint`} className="form-field__hint">
          {t("settings.increments_hint")}
        </p>
        {EQUIPMENT.map((name) => (
          <div key={name} className="settings__row">
            <span aria-hidden="true">{t(`settings.equipment.${name}`)}</span>
            <Stepper
              size="list"
              label={t(`settings.equipment.${name}`)}
              unit="kg"
              value={form.increments[name]}
              step={0.25}
              min={0.25}
              max={20}
              onChange={(value) =>
                value !== null && change({ increments: { ...form.increments, [name]: value } })
              }
            />
          </div>
        ))}
      </fieldset>

      <fieldset className="settings__group">
        <legend className="section-title">{t("settings.timing_heading")}</legend>
        <div className="settings__row">
          <span aria-hidden="true">{t("settings.seconds_per_rep")}</span>
          <Stepper
            size="list"
            label={t("settings.seconds_per_rep")}
            unit={t("settings.seconds_unit")}
            value={form.default_seconds_per_rep}
            step={0.5}
            min={1}
            max={10}
            onChange={(value) => value !== null && change({ default_seconds_per_rep: value })}
          />
        </div>
        <div className="settings__row">
          <span aria-hidden="true">{t("settings.setup_s")}</span>
          <Stepper
            size="list"
            label={t("settings.setup_s")}
            unit={t("settings.seconds_unit")}
            value={form.default_setup_s}
            step={15}
            min={0}
            max={600}
            onChange={(value) => value !== null && change({ default_setup_s: Math.round(value) })}
          />
        </div>
      </fieldset>

      <Button type="submit" variant="primary" busy={save.isPending}>
        {t("settings.save")}
      </Button>
      <p role="status" className={save.isError ? "form-field__error" : "mute"}>
        {save.isSuccess ? t("settings.saved") : save.isError ? t("settings.save_failed") : ""}
      </p>
    </form>
  );
}
