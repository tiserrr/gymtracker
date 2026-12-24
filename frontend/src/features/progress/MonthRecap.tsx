// The last past month on Records (spec §6, picture progress-records-*): one sentence and up to
// four of the plates won in it, and the way to its page.
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";

import { monthQuery } from "../../api/progress";
import type { components } from "../../api/schema";
import { meQuery } from "../../api/queries";
import { Icon } from "../../components/Icon";
import { Plate } from "../../components/Plate";
import type { Units } from "../../lib/units";
import { monthName, monthTotals, plateNumber } from "./format";
import { Section, wonPlateSaid } from "./parts";

const PLATES = 4;

export function MonthRecap({ month }: { month: components["schemas"]["MonthLine"] }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const units: Units = useQuery(meQuery).data?.settings.units === "lb" ? "lb" : "kg";
  const page = useQuery({ ...monthQuery(month.month), enabled: month.plates > 0 });

  const name = monthName(month.month, locale);
  const fresh = month.plates > 0 ? [t("progress.new_plates", { count: month.plates })] : [];
  const plates = page.data?.plates.slice(0, PLATES) ?? [];
  return (
    <Section title={t("progress.your_month", { month: name })}>
      <p>{monthTotals(t, month, units, locale, fresh)}</p>
      {plates.length > 0 && (
        // eslint-disable-next-line jsx-a11y/no-redundant-roles
        <ul className="month-plates" role="list">
          {plates.map((plate) => (
            <li key={`${plate.family}|${plate.slug}|${plate.value}`}>
              <Plate
                size={72}
                state="won"
                value={plateNumber(plate.value, locale)}
                label={wonPlateSaid(t, plate, units, locale).label}
              />
            </li>
          ))}
        </ul>
      )}
      <Link to="/progress/months/$month" params={{ month: month.month }} className="chart__toggle">
        {t("progress.open_month", { month: name })}
        <Icon name="chevron-right" />
      </Link>
    </Section>
  );
}
