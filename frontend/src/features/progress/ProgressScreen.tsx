// /progress: only the heading for now; its views come with the next change.
import { useTranslation } from "react-i18next";

import { Page } from "../placeholders/Page";

export function ProgressScreen() {
  const { t } = useTranslation();
  return <Page title={t("nav.progress")} />;
}
