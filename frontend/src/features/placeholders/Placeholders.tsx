// Stage 1 stand-ins for screens that later tasks build. Each is an honest empty state.
import { useSuspenseQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import type { ParseKeys } from "i18next";
import { useTranslation } from "react-i18next";

import { meQuery, signOut } from "../../api/queries";
import { Button } from "../../components/Button";
import { EmptyState } from "../../components/EmptyState";
import { Page } from "./Page";

export function TodayPlaceholder() {
  const { t } = useTranslation();
  return (
    <Page
      title={t("nav.today")}
      aside={
        <Link to="/settings" className="field__link phone-only">
          {t("nav.settings")}
        </Link>
      }
    >
      <EmptyState title={t("placeholder.today_empty")} body={t("placeholder.today_body")} />
    </Page>
  );
}

/** A section that exists in the navigation but is built in a later task. */
export function BuildingPlaceholder({ title }: { title: ParseKeys }) {
  const { t } = useTranslation();
  return (
    <Page title={t(title)}>
      <EmptyState title={t("placeholder.soon")} />
    </Page>
  );
}

/** Rehab and Agents arrive in later stages (spec §6). */
export function LaterPlaceholder({ title, body }: { title: ParseKeys; body: ParseKeys }) {
  const { t } = useTranslation();
  return (
    <Page title={t(title)}>
      <EmptyState title={t("placeholder.later")} body={t(body)} />
    </Page>
  );
}

export function SettingsPlaceholder() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const me = useSuspenseQuery(meQuery).data!;
  return (
    <Page title={t("nav.settings")}>
      <p>{t("settings.signed_in_as", { email: me.email })}</p>
      <EmptyState
        title={t("placeholder.soon")}
        action={
          <Button
            onClick={async () => {
              await signOut();
              await navigate({ to: "/sign-in" });
            }}
          >
            {t("nav.sign_out")}
          </Button>
        }
      />
    </Page>
  );
}
