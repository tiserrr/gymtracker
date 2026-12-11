// Stand-ins for sections that later stages build (Rehab, Agents). Each is an honest empty state.
import type { ParseKeys } from "i18next";
import { useTranslation } from "react-i18next";

import { EmptyState } from "../../components/EmptyState";
import { Page } from "./Page";

/** Rehab and Agents arrive in later stages (spec §6). */
export function LaterPlaceholder({ title, body }: { title: ParseKeys; body: ParseKeys }) {
  const { t } = useTranslation();
  return (
    <Page title={t(title)}>
      <EmptyState title={t("placeholder.later")} body={t(body)} />
    </Page>
  );
}
