// The list of lifts beside Strength, Wall and Plates (pictures progress-*): "All lifts", then each
// lift of the period with its best set and its last six results as small bars. On the desktop it
// is a column, on the phone the content of a sheet.
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

import type { Strength } from "../../api/progress";
import { ResultBars } from "../../components/charts/ResultBars";
import type { Units } from "../../lib/units";
import { slugWords } from "../plan/format";
import { fullSet } from "./format";
import type { ProgressSearch } from "./search";

type LiftRow = Strength["lifts"][number];

interface LiftListProps {
  lifts: LiftRow[];
  /** Where each row leads: the view and period stay, the lift changes. */
  search: ProgressSearch;
  units: Units;
  /** A lift was chosen (the sheet closes). */
  onChoose?: () => void;
}

/** Only this link is "current": a Link would also call "All lifts" so for any chosen lift. */
const EXACT = { exact: true, includeSearch: true };

export function LiftList({ lifts, search, units, onChoose }: LiftListProps) {
  const { t, i18n } = useTranslation();
  const { view, period, lift: chosen } = search;
  // A lift with one result has nothing to show the change of (first-weeks-1).
  const hasBars = (row: LiftRow) => row.results.length > 1;

  const item = (lift: string | undefined, className: string, content: React.ReactNode) => (
    <Link
      to="/progress"
      search={{ view, period, lift }}
      activeOptions={EXACT}
      className={className}
      aria-current={lift === chosen ? "page" : undefined}
      onClick={onChoose}
    >
      {content}
    </Link>
  );

  return (
    <nav className="lift-list" aria-label={t("progress.lifts")}>
      <ul>
        <li>{item(undefined, "lift-list__item lift-list__all", t("progress.all_lifts"))}</li>
        {lifts.map((row) => (
          <li key={row.slug}>
            {item(
              row.slug,
              "lift-list__item",
              <>
                <span className="lift-list__text">
                  <span className="lift-list__name">{row.name ?? slugWords(row.slug)}</span>
                  <span className="lift-list__best">{fullSet(t, row.best, units, i18n.language)}</span>
                </span>
                {hasBars(row) && (
                  <>
                    <ResultBars results={row.results} />
                    <span className="visually-hidden">
                      {t("progress.results", {
                        better: row.results.filter((result) => result === "better").length,
                        count: row.results.length,
                      })}
                    </span>
                  </>
                )}
              </>,
            )}
          </li>
        ))}
      </ul>
      {lifts.some(hasBars) && <p className="lift-list__hint">{t("progress.bars_hint")}</p>}
    </nav>
  );
}
