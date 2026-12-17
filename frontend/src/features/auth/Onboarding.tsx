import { useMutation, useSuspenseQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { type FormEvent, useId, useState } from "react";
import { useTranslation } from "react-i18next";

import { completeOnboarding, meQuery } from "../../api/queries";
import { Button } from "../../components/Button";
import { ErrorState } from "../../components/ErrorState";
import { detectTimeZone, timeZoneOptions } from "../../lib/time";
import type { Units } from "../../lib/units";
import { AuthLayout } from "./AuthLayout";

/**
 * First visit after signing up: units, time zone, the optional consent to pain scores (health
 * data, separate from the terms and unticked by default, spec §11), and the terms.
 */
export function Onboarding() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const id = useId();
  // The route guard has loaded `Me` already.
  const me = useSuspenseQuery(meQuery).data!;
  const [units, setUnits] = useState<Units>(me.settings.units === "lb" ? "lb" : "kg");
  const [timezone, setTimezone] = useState(() => detectTimeZone());
  const [healthConsent, setHealthConsent] = useState(false);
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [showTermsError, setShowTermsError] = useState(false);

  const save = useMutation({
    mutationFn: () => completeOnboarding(me.settings, { units, timezone, healthConsent }),
    onSuccess: () => navigate({ to: "/" }),
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!termsAccepted) {
      setShowTermsError(true);
      return;
    }
    save.mutate();
  };

  return (
    <AuthLayout title={t("onboarding.heading")} lead={t("onboarding.intro")}>
      <form className="auth__form onboarding" onSubmit={submit}>
        <fieldset className="onboarding__group">
          <legend className="auth__subheading">{t("onboarding.units_heading")}</legend>
          <div className="segmented">
            {(["kg", "lb"] as const).map((option) => (
              <label key={option}>
                <input
                  type="radio"
                  name="units"
                  value={option}
                  checked={units === option}
                  onChange={() => setUnits(option)}
                />
                {t(option === "kg" ? "onboarding.units_kg" : "onboarding.units_lb")}
              </label>
            ))}
          </div>
        </fieldset>

        <div className="form-field">
          <label className="auth__subheading" htmlFor={`${id}-tz`}>
            {t("onboarding.timezone_label")}
          </label>
          <select
            id={`${id}-tz`}
            className="form-field__input"
            value={timezone}
            aria-describedby={`${id}-tz-hint`}
            onChange={(event) => setTimezone(event.target.value)}
          >
            {timeZoneOptions(timezone).map((zone) => (
              <option key={zone} value={zone}>
                {zone.replaceAll("_", " ")}
              </option>
            ))}
          </select>
          <p id={`${id}-tz-hint`} className="form-field__hint">
            {t("onboarding.timezone_hint")}
          </p>
        </div>

        <div className="onboarding__group">
          <h2 className="auth__subheading">{t("onboarding.health_heading")}</h2>
          <label className="check">
            <input
              type="checkbox"
              checked={healthConsent}
              aria-describedby={`${id}-health`}
              onChange={(event) => setHealthConsent(event.target.checked)}
            />
            <span>{t("onboarding.health_label")}</span>
          </label>
          <p id={`${id}-health`} className="form-field__hint onboarding__explain">
            {t("onboarding.health_body")}
          </p>
        </div>

        <div className="onboarding__group">
          <h2 className="auth__subheading">{t("onboarding.terms_heading")}</h2>
          <label className="check">
            <input
              type="checkbox"
              checked={termsAccepted}
              aria-invalid={showTermsError && !termsAccepted ? true : undefined}
              aria-describedby={showTermsError && !termsAccepted ? `${id}-terms` : undefined}
              onChange={(event) => setTermsAccepted(event.target.checked)}
            />
            <span>{t("onboarding.terms_label")}</span>
          </label>
          <Link to="/privacy" target="_blank" className="auth__link onboarding__explain">
            {t("onboarding.terms_read")}
          </Link>
          {showTermsError && !termsAccepted && (
            <p id={`${id}-terms`} className="form-field__error" role="alert">
              {t("onboarding.terms_required")}
            </p>
          )}
        </div>

        {save.isError && <ErrorState body={t("errors.unknown")} />}
        <Button type="submit" variant="primary" block busy={save.isPending}>
          {t("onboarding.submit")}
        </Button>
      </form>
    </AuthLayout>
  );
}
