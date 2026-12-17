import { useMutation, useSuspenseQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";

import { completeOnboarding, meQuery } from "../../api/queries";
import { Button } from "../../components/Button";
import { ErrorState } from "../../components/ErrorState";
import { Segmented } from "../../components/Segmented";
import { Switch } from "../../components/Switch";
import { detectTimeZone } from "../../lib/time";
import type { Units } from "../../lib/units";
import { TimeZoneRow } from "../settings/TimeZoneRow";
import { AuthLayout } from "./AuthLayout";

/**
 * First visit after signing up (setup-*): units, time zone, the optional consent to pain scores
 * (health data, separate from the terms and off by default, spec §11), and the terms. Continue
 * waits for the terms.
 */
export function Onboarding() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  // The route guard has loaded `Me` already.
  const me = useSuspenseQuery(meQuery).data!;
  const [units, setUnits] = useState<Units>(me.settings.units === "lb" ? "lb" : "kg");
  const [timezone, setTimezone] = useState(() => detectTimeZone());
  const [healthConsent, setHealthConsent] = useState(false);
  const [termsAccepted, setTermsAccepted] = useState(false);

  const save = useMutation({
    mutationFn: () => completeOnboarding(me.settings, { units, timezone, healthConsent }),
    onSuccess: () => navigate({ to: "/" }),
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (termsAccepted) save.mutate();
  };

  return (
    <AuthLayout logo={false} phonePlate={false}>
      <h1 className="auth__title t-large">{t("onboarding.heading")}</h1>
      <p className="auth__sub">{t("onboarding.intro")}</p>
      <form className="auth__setup" onSubmit={submit}>
        <div className="grouped">
          <div className="row">
            <span className="row__text">
              <span className="row__title" aria-hidden="true">
                {t("onboarding.units_heading")}
              </span>
            </span>
            <span className="units-choice">
              <Segmented
                label={t("onboarding.units_heading")}
                value={units}
                onChange={setUnits}
                options={[
                  { value: "kg", label: t("onboarding.units_kg") },
                  { value: "lb", label: t("onboarding.units_lb") },
                ]}
              />
            </span>
          </div>
          <TimeZoneRow value={timezone} onChange={setTimezone} hint={t("onboarding.timezone_hint")} />
        </div>

        <div className="grouped">
          <Switch
            label={t("onboarding.health_label")}
            hint={t("onboarding.health_body")}
            checked={healthConsent}
            onChange={setHealthConsent}
          />
        </div>

        <div className="grouped grouped--terms">
          <Switch label={t("onboarding.terms_label")} checked={termsAccepted} onChange={setTermsAccepted} />
          <Link to="/privacy" target="_blank" className="auth__read">
            {t("onboarding.terms_read")}
            <span className="visually-hidden">{t("onboarding.terms_new_tab")}</span>
          </Link>
        </div>

        {save.isError && <ErrorState body={t("errors.unknown")} />}
        <Button
          type="submit"
          variant="primary"
          block
          disabled={!termsAccepted}
          aria-describedby={termsAccepted ? undefined : "terms-needed"}
          busy={save.isPending}
        >
          {t("onboarding.submit")}
        </Button>
        <p id="terms-needed" className="visually-hidden">
          {t("onboarding.terms_required")}
        </p>
      </form>
    </AuthLayout>
  );
}
