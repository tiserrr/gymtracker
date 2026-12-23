// What Compare sets against what came before it, in the period's place (spec §6).
import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

import { ChoiceMenu } from "./PeriodMenu";
import { type ProgressSearch, SPANS } from "./search";

export function SpanMenu({ search }: { search: ProgressSearch }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  return (
    <ChoiceMenu
      choices={SPANS}
      chosen={search.span ?? "month"}
      words={(span) => (span === "month" ? t("progress.this_month") : t(`progress.period.${span}`))}
      onChoose={(span) =>
        void navigate({
          to: "/progress",
          search: { ...search, span: span === "month" ? undefined : span },
        })
      }
    />
  );
}
