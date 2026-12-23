// The plans could not be asked for at all (spec §8, no-connection-phone): said in place of the
// whole screen, so that an empty list never stands for "you have no plans".
import { useTranslation } from "react-i18next";

import { ApiErrorClass, NETWORK_ERROR } from "../../api/client";
import { ErrorState } from "../../components/ErrorState";

/** `error` is null while the request waits for the network to come back. */
export function Unreachable({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const { t } = useTranslation();
  const offline = !(error instanceof ApiErrorClass) || error.code === NETWORK_ERROR;
  return (
    <div className="frame frame--whole">
      <ErrorState
        whole
        headingLevel={1}
        title={t(offline ? "errors.offline_title" : "errors.heading")}
        body={t(offline ? "errors.offline_body" : "errors.unknown")}
        onRetry={onRetry}
      />
    </div>
  );
}
