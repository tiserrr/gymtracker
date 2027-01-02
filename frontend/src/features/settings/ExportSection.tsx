// "Your data" (spec §5, §11): "Download my data" and the privacy notice. The export is a POST with
// the CSRF token, so that no link on another site can start it; the answer is then handed to the
// browser as a file. The demo has no export.
import { useMutation } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import { exportMyData } from "../../api/queries";
import { Icon } from "../../components/Icon";
import { Row } from "../../components/Row";
import { SettingsGroup } from "./SettingsGroup";

const FILE_NAME = "gymtracker-export.json";
/** Safari reads the file only after the click, so its address has to live on for a while. */
const KEEP_ADDRESS_MS = 60_000;

function saveFile(file: Blob): void {
  const address = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = address;
  link.download = FILE_NAME;
  link.click();
  setTimeout(() => URL.revokeObjectURL(address), KEEP_ADDRESS_MS);
}

export function ExportSection({ isDemo }: { isDemo: boolean }) {
  const { t } = useTranslation();
  const download = useMutation({ mutationFn: exportMyData, onSuccess: saveFile });
  return (
    <SettingsGroup heading={t("settings.export_heading")}>
      {isDemo ? (
        <Row title={t("settings.export_button")} detail={t("settings.export_demo")} />
      ) : (
        <Row
          title={t("settings.export_button")}
          trailing={<Icon name="chevron-right" />}
          onClick={() => !download.isPending && download.mutate()}
        />
      )}
      {download.isError && (
        <p className="form-field__error settings__error" role="alert">
          {t("settings.export_failed")}
        </p>
      )}
      <Row
        to={{ to: "/privacy" }}
        title={t("settings.privacy_link")}
        trailing={<Icon name="chevron-right" />}
      />
    </SettingsGroup>
  );
}
