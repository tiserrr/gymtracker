// Settings (settings-*): grouped white rows. On the left Training, Weight steps and Time
// predictions; on the right Health data, Your data and Account; one column on the phone. Each
// training choice is saved as it changes, as on the phone's own settings: no Save button.
import { useMutation, useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ComponentProps, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import type { Me } from "../../api/client";
import { meQuery, saveSettings, type SettingsIn } from "../../api/queries";
import { WIDE } from "../../components/Dialog";
import { Icon } from "../../components/Icon";
import { Row } from "../../components/Row";
import { Segmented } from "../../components/Segmented";
import { SignOutButton } from "../../components/SignOut";
import { Stepper } from "../../components/Stepper";
import { useMediaQuery } from "../../lib/useMediaQuery";
import type { Units } from "../../lib/units";
import { Page } from "../placeholders/Page";
import { ConsentSection } from "./ConsentSection";
import { DeleteAccount } from "./DeleteAccount";
import { ExportSection } from "./ExportSection";
import { SettingsGroup } from "./SettingsGroup";
import { TimeZoneRow } from "./TimeZoneRow";

type Increments = SettingsIn["increments"];
const EQUIPMENT: (keyof Increments)[] = ["barbell", "dumbbell", "machine", "cable", "kettlebell", "other"];

/** A burst of taps on a stepper is saved once, this long after the last one. */
export const SAVE_AFTER_MS = 400;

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
  const wide = useMediaQuery(WIDE);
  // The route guard has loaded `Me` already.
  const me = useSuspenseQuery(meQuery).data!;

  return (
    <Page
      title={t("nav.settings")}
      back={
        // On the phone Settings opens from Today's toolbar; the menu holds it on a computer.
        !wide && (
          <Link to="/" className="icon-button" aria-label={t("controls.back")}>
            <Icon name="back" />
          </Link>
        )
      }
    >
      <div className="settings">
        <div className="settings__column">
          <TrainingSettings me={me} />
        </div>
        <div className="settings__column">
          <ConsentSection me={me} />
          <ExportSection isDemo={me.is_demo} />
          <SettingsGroup heading={t("settings.account_heading")}>
            <Row
              title={t("settings.signed_in_as")}
              trailing={<span className="settings__email">{me.email}</span>}
            />
            <SignOutButton className="row row--action settings__action">
              <span className="row__text">
                <span className="row__title">{t("nav.sign_out")}</span>
              </span>
            </SignOutButton>
            <DeleteAccount email={me.email} />
          </SettingsGroup>
        </div>
      </div>
    </Page>
  );
}

function TrainingSettings({ me }: { me: Me }) {
  const { t } = useTranslation();
  const [form, setForm] = useState<SettingsIn>(() => formFrom(me));
  const save = useMutation({ mutationFn: saveSettings });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const unsaved = useRef<SettingsIn | null>(null);

  // Leaving the screen right after a change still saves it.
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
      if (unsaved.current) void saveSettings(unsaved.current).catch(() => {});
    },
    [],
  );

  const change = (patch: Partial<SettingsIn>) => {
    const next = { ...form, ...patch };
    setForm(next);
    save.reset();
    unsaved.current = next;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      unsaved.current = null;
      save.mutate(next);
    }, SAVE_AFTER_MS);
  };

  return (
    <>
      <SettingsGroup heading={t("settings.training_heading")}>
        <div className="row">
          <span className="row__text">
            <span className="row__title" aria-hidden="true">
              {t("settings.units_heading")}
            </span>
          </span>
          <span className="units-choice">
            <Segmented
              label={t("settings.units_heading")}
              value={form.units as Units}
              onChange={(units) => change({ units })}
              options={[
                { value: "kg", label: t("onboarding.units_kg") },
                { value: "lb", label: t("onboarding.units_lb") },
              ]}
            />
          </span>
        </div>
        <TimeZoneRow value={form.timezone} onChange={(timezone) => change({ timezone })} />
      </SettingsGroup>

      <SettingsGroup heading={t("settings.increments_heading")}>
        {EQUIPMENT.map((name) => (
          <StepperRow
            key={name}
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
        ))}
      </SettingsGroup>

      <SettingsGroup heading={t("settings.timing_heading")}>
        <StepperRow
          label={t("settings.seconds_per_rep")}
          unit={t("settings.seconds_unit")}
          value={form.default_seconds_per_rep}
          step={0.5}
          min={1}
          max={10}
          onChange={(value) => value !== null && change({ default_seconds_per_rep: value })}
        />
        <StepperRow
          label={t("settings.setup_s")}
          unit={t("settings.seconds_unit")}
          value={form.default_setup_s}
          step={15}
          min={0}
          max={600}
          onChange={(value) => value !== null && change({ default_setup_s: Math.round(value) })}
        />
      </SettingsGroup>

      <p role="status" className={save.isError ? "settings__status form-field__error" : "settings__status"}>
        {save.isSuccess ? t("settings.saved") : save.isError ? t("settings.save_failed") : ""}
      </p>
    </>
  );
}

/** A row with its name and a list stepper (the stepper carries the name for screen readers). */
function StepperRow(props: Omit<ComponentProps<typeof Stepper>, "size">) {
  return (
    <div className="row">
      <span className="row__text">
        <span className="row__title" aria-hidden="true">
          {props.label}
        </span>
      </span>
      <Stepper size="list" {...props} />
    </div>
  );
}
