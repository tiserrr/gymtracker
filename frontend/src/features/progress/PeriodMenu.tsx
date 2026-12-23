// The period of the view, at the top right: "12 weeks". It stays when the view changes.
import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

import { Icon } from "../../components/Icon";
import { Menu } from "../../components/Menu";
import { PERIODS, type ProgressSearch } from "./search";

export function PeriodMenu({ search }: { search: ProgressSearch }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const words = (period: ProgressSearch["period"]) => t(`progress.period.${period}`);
  return (
    <div className="progress-period">
      <Menu
        label={t("progress.period_label", { period: words(search.period) })}
        trigger={
          <>
            {/* A span: an icon as the only element is drawn as a round icon button. */}
            <span>{words(search.period)}</span>
            <Icon name="chevron-down" />
          </>
        }
        items={PERIODS.map((period) => ({
          label: words(period),
          checked: period === search.period,
          onSelect: () => void navigate({ to: "/progress", search: { ...search, period } }),
        }))}
      />
    </div>
  );
}
