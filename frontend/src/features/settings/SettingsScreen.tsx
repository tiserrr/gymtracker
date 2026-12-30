// Settings (settings-*): grouped white rows. On the left Training (with the way to Sounds, whose
// choices stay on this device), Weight steps and Time predictions; on the right Health data, Your
// data and Account; one column on the phone. Each training choice is saved as it changes, as on
// the phone's own settings: no Save button. The outcome shows as a note (lib/notices) that
// outlasts the screen, and a failed save offers to send the settings again.
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ComponentProps, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import i18n from "../../i18n";

import type { Me } from "../../api/client";
import { connectionsQuery } from "../../api/agents";
import { meQuery, providersQuery, saveSettings, type SettingsIn } from "../../api/queries";
import { WIDE } from "../../components/Dialog";
import { Icon } from "../../components/Icon";
import { Row } from "../../components/Row";
import { Segmented } from "../../components/Segmented";
import { SignOutButton } from "../../components/SignOut";
import { Stepper } from "../../components/Stepper";
import { showNotice } from "../../lib/notices";
import { readSounds } from "../../lib/sound/settings";
import { useMediaQuery } from "../../lib/useMediaQuery";
import type { Units } from "../../lib/units";
import { Page } from "../placeholders/Page";
import { LimitsOffRow } from "../about/LimitsOffRow";
import { useUpdatedBy } from "../about/useUpdatedBy";
import { ConsentSection } from "./ConsentSection";
import { DeleteAccount } from "./DeleteAccount";
import { ExportSection } from "./ExportSection";
import { SettingsGroup } from "./SettingsGroup";
import { TimeZoneRow } from "./TimeZoneRow";

type Increments = SettingsIn["increments"];
const EQUIPMENT: (keyof Increments)[] = ["barbell", "dumbbell", "machine", "cable", "kettlebell", "other"];

/**
 * A burst of taps on a stepper is saved once, this long after the last one. Longer than the
 * stepper's first repeat (400 ms), so holding a stepper is one save, not two.
 */
export const SAVE_AFTER_MS = 600;

/**
 * Send the settings; say whether they were saved, and offer to send them again if not.
 * `failed` runs when the save fails (the screen puts back what the server has), `saved` when it
 * works (so a retry shows the sent values again).
 */
function send(settings: SettingsIn, failed?: () => void, saved?: () => void): void {
  saveSettings(settings).then(
    () => {
      saved?.();
      showNotice({ message: i18n.t("settings.saved") });
    },
    () => {
      failed?.();
      showNotice({
        message: i18n.t("settings.save_failed"),
        actionLabel: i18n.t("errors.retry"),
        onAction: () => send(settings, failed, saved),
      });
    },
  );
}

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
      {!wide && <AgentRows />}
      <div className="settings">
        <div className="settings__column">
          {wide && <AboutGroup />}
          <TrainingSettings me={me} />
        </div>
        <div className="settings__column">
          <ConsentSection me={me}>
            {/* Somebody else signing in starts it afresh: an open question is the last person's. */}
            <LimitsOffRow key={me.id} />
          </ConsentSection>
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

/** The way to About you (settings-about-*): there only with agents switched on. */
function AboutRow() {
  const { t } = useTranslation();
  const { said } = useUpdatedBy();
  return (
    <Row
      to={{ to: "/settings/about" }}
      title={<span className="about-row__title">{t("about.title")}</span>}
      trailing={
        <>
          {said && <span className="about-row__updated">{said}</span>}
          <Icon name="chevron-right" />
        </>
      }
    />
  );
}

/** A computer has About you on its own, first in the left column: Agents is in its menu. */
function AboutGroup() {
  const on = useQuery(providersQuery).data?.agents === true;
  return (
    on && (
      <div className="grouped">
        <AboutRow />
      </div>
    )
  );
}

/** The phone's ways to About you and to Agents, which a computer has in its menu. */
function AgentRows() {
  const { t } = useTranslation();
  const on = useQuery(providersQuery).data?.agents === true;
  const connected = useQuery({ ...connectionsQuery, enabled: on }).data?.connections.filter(
    (agent) => agent.signed_in,
  ).length;
  if (!on) return null;
  return (
    <div className="grouped">
      <AboutRow />
      <Row
        to={{ to: "/agents" }}
        title={t("nav.agents")}
        trailing={
          <>
            {connected ? t("agents.settings_connected", { count: connected }) : null}
            <Icon name="chevron-right" />
          </>
        }
      />
    </div>
  );
}

function TrainingSettings({ me }: { me: Me }) {
  const { t } = useTranslation();
  const [form, setForm] = useState<SettingsIn>(() => formFrom(me));
  // The latest form, so taps that come faster than renders build on each other.
  const latest = useRef(form);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // What the server has, to show again when a save fails.
  const saved = useRef(formFrom(me));
  useEffect(() => {
    saved.current = formFrom(me);
  }, [me]);

  // Show these values (a newer change still waiting to be sent is not overwritten).
  const show = (values: SettingsIn) => {
    if (timer.current) return;
    latest.current = values;
    setForm(values);
  };
  const sendFromScreen = (values: SettingsIn) =>
    send(
      values,
      () => show(saved.current),
      () => show(values),
    );

  // Leaving the screen right after a change still saves it (and reports a failure).
  useEffect(
    () => () => {
      if (!timer.current) return;
      clearTimeout(timer.current);
      timer.current = null;
      send(latest.current);
    },
    [],
  );

  const change = (patch: (current: SettingsIn) => Partial<SettingsIn>) => {
    const next = { ...latest.current, ...patch(latest.current) };
    latest.current = next;
    setForm(next);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      sendFromScreen(latest.current);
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
              onChange={(units) => change(() => ({ units }))}
              options={[
                { value: "kg", label: t("onboarding.units_kg") },
                { value: "lb", label: t("onboarding.units_lb") },
              ]}
            />
          </span>
        </div>
        <TimeZoneRow value={form.timezone} onChange={(timezone) => change(() => ({ timezone }))} />
        <Row
          to={{ to: "/settings/sounds" }}
          title={t("settings.sounds")}
          trailing={
            <>
              {t(`sounds.style.${readSounds().style}`)}
              <Icon name="chevron-right" />
            </>
          }
        />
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
              value !== null &&
              change((current) => ({ increments: { ...current.increments, [name]: value } }))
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
          onChange={(value) => value !== null && change(() => ({ default_seconds_per_rep: value }))}
        />
        <StepperRow
          label={t("settings.setup_s")}
          unit={t("settings.seconds_unit")}
          value={form.default_setup_s}
          step={15}
          min={0}
          max={600}
          onChange={(value) => value !== null && change(() => ({ default_setup_s: Math.round(value) }))}
        />
      </SettingsGroup>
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
