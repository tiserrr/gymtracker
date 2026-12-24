// The period of the view, at the top right: "12 weeks". It stays when the view changes.
import { useNavigate } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

import { Icon } from "../../components/Icon";
import { Menu } from "../../components/Menu";
import { PERIODS, type ProgressSearch } from "./search";

export function PeriodMenu({ search }: { search: ProgressSearch }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  return (
    <ChoiceMenu
      choices={PERIODS}
      chosen={search.period}
      words={(period) => t(`progress.period.${period}`)}
      onChoose={(period) => void navigate({ to: "/progress", search: { ...search, period } })}
    />
  );
}

interface ChoiceMenuProps<T extends string> {
  choices: T[];
  chosen: T;
  words: (choice: T) => string;
  onChoose: (choice: T) => void;
}

/** The capsule at the top right with its menu, also Compare's (SpanMenu). */
export function ChoiceMenu<T extends string>({ choices, chosen, words, onChoose }: ChoiceMenuProps<T>) {
  const { t } = useTranslation();
  return (
    <div className="progress-period">
      <Menu
        label={t("progress.period_label", { period: words(chosen) })}
        trigger={
          <>
            {/* A span: an icon as the only element is drawn as a round icon button. */}
            <span>{words(chosen)}</span>
            <Icon name="chevron-down" />
          </>
        }
        items={choices.map((choice) => ({
          label: words(choice),
          checked: choice === chosen,
          onSelect: () => onChoose(choice),
        }))}
      />
    </div>
  );
}
