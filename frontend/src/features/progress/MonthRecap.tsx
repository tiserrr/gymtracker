// The last past month on Records (spec §6, picture progress-records-*): one sentence and up to
// four of the plates won in it.
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import { monthQuery } from "../../api/progress";
import type { components } from "../../api/schema";
import { meQuery } from "../../api/queries";
import { calendarDay, notThisYear } from "../../components/charts/dates";
import { Plate } from "../../components/Plate";
import { lifted } from "../../lib/plates";
import type { Units } from "../../lib/units";
import { liftedWords, plateNumber, roundLifted } from "./format";
import { Section, wonPlateSaid } from "./parts";

const PLATES = 4;

export function MonthRecap({ month }: { month: components["schemas"]["MonthLine"] }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const units: Units = useQuery(meQuery).data?.settings.units === "lb" ? "lb" : "kg";
  const page = useQuery({ ...monthQuery(month.month), enabled: month.plates > 0 });

  const day = calendarDay(`${month.month}-01`);
  const name = new Intl.DateTimeFormat(locale, {
    month: "long",
    year: notThisYear(day) ? "numeric" : undefined,
    timeZone: "UTC",
  }).format(day);
  const amount = roundLifted(lifted(Number(month.volume_kg).toFixed(3), units));
  // What there was none of is left out.
  const parts = [
    t("reward.workouts", { count: month.workouts }),
    ...(amount > 0 ? [liftedWords(t, amount, units, locale)] : []),
    ...(month.plates > 0 ? [t("progress.new_plates", { count: month.plates })] : []),
  ];
  const plates = page.data?.plates.slice(0, PLATES) ?? [];
  return (
    <Section title={t("progress.your_month", { month: name })}>
      {/* British English: no comma before "and", as the dates are written the British way. */}
      <p>{new Intl.ListFormat(locale.startsWith("en") ? "en-GB" : locale).format(parts)}</p>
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
    </Section>
  );
}
