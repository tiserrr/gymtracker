// "Download my data" (spec §5, §11): a link to the export, which the server sends as an
// attachment, so the browser saves it as gymtracker-export.json. The demo has no export.
import { useTranslation } from "react-i18next";

import { EXPORT_URL } from "../../api/queries";
import { buttonClass } from "../../components/Button";

export function ExportSection({ isDemo }: { isDemo: boolean }) {
  const { t } = useTranslation();
  return (
    <section className="settings__section" aria-labelledby="export-heading">
      <h2 id="export-heading" className="section-title">
        {t("settings.export_heading")}
      </h2>
      {isDemo ? (
        <p className="mute">{t("settings.export_demo")}</p>
      ) : (
        <>
          <p>{t("settings.export_body")}</p>
          <a className={buttonClass("secondary")} href={EXPORT_URL} download>
            {t("settings.export_button")}
          </a>
        </>
      )}
    </section>
  );
}
