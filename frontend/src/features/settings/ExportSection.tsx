// "Your data" (spec §5, §11): "Download my data", a link to the export, which the server sends
// as an attachment so the browser saves it as gymtracker-export.json, and the privacy notice.
// The demo has no export.
import { useTranslation } from "react-i18next";

import { EXPORT_URL } from "../../api/queries";
import { Icon } from "../../components/Icon";
import { Row } from "../../components/Row";
import { SettingsGroup } from "./SettingsGroup";

export function ExportSection({ isDemo }: { isDemo: boolean }) {
  const { t } = useTranslation();
  return (
    <SettingsGroup heading={t("settings.export_heading")}>
      {isDemo ? (
        <Row title={t("settings.export_button")} detail={t("settings.export_demo")} />
      ) : (
        // A plain link, not the router's: the browser downloads it.
        <a className="row row--action" href={EXPORT_URL} download>
          <span className="row__text">
            <span className="row__title">{t("settings.export_button")}</span>
          </span>
          <span className="row__trailing">
            <Icon name="chevron-right" />
          </span>
        </a>
      )}
      <Row
        to={{ to: "/privacy" }}
        title={t("settings.privacy_link")}
        trailing={<Icon name="chevron-right" />}
      />
    </SettingsGroup>
  );
}
