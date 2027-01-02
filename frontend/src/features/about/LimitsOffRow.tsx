// The row in Settings that withdraws the consent for Pain and limits while agents are switched off:
// the page About you, where it is given and withdrawn otherwise, is not there then. It is there only
// for a person whose consent is on.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { limitsConsentQuery, withdrawLimitsConsent } from "../../api/about";
import { ApiErrorClass, ME_KEY } from "../../api/client";
import { providersQuery } from "../../api/queries";
import { Row } from "../../components/Row";
import { LimitsOffQuestion } from "./LimitsOffQuestion";

export function LimitsOffRow() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const off = useQuery(providersQuery).data?.agents === false;
  const on = useQuery({ ...limitsConsentQuery, enabled: off }).data?.limits;
  const [asking, setAsking] = useState(false);
  const withdraw = useMutation({
    mutationFn: withdrawLimitsConsent,
    onSuccess: () => setAsking(false),
    // Refused as somebody else's: ask who is signed in, and the screen follows.
    onError: (error) => {
      if (error instanceof ApiErrorClass && error.code === "csrf_failed") {
        void client.invalidateQueries({ queryKey: ME_KEY });
      }
    },
  });
  if (!off || !on) return null;

  return (
    <>
      <Row
        title={t("about.topics.limits")}
        trailing={t("about.off_delete.confirm")}
        onClick={() => {
          withdraw.reset();
          setAsking(true);
        }}
      />
      {asking && (
        <LimitsOffQuestion
          words="off_empty"
          busy={withdraw.isPending}
          failed={withdraw.isError}
          onConfirm={() => withdraw.mutate()}
          onClose={() => setAsking(false)}
        />
      )}
    </>
  );
}
