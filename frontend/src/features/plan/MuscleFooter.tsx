// Working sets per muscle in a week of this plan (spec §9.7; mockup desktop-workspace.html,
// footer under the week). The server counts them (`prediction.sets_by_muscle`: 1 per set for a
// primary muscle, 0.5 for a secondary one). Drawn as a table, so the bars and the exact numbers
// are the same thing for every reader: each row is a muscle, a bar and its figure.
import { useTranslation } from "react-i18next";

import { muscleName } from "./format";

/** Bars reach full width at this many sets (or the largest figure, if above). */
const FULL_SCALE = 16;

export function MuscleFooter({ setsByMuscle }: { setsByMuscle: Record<string, number> }) {
  const { t, i18n } = useTranslation();
  const rows = Object.entries(setsByMuscle)
    .filter(([, sets]) => sets > 0)
    .sort(([a, x], [b, y]) => y - x || a.localeCompare(b));
  const scale = Math.max(FULL_SCALE, ...rows.map(([, sets]) => sets));
  const number = new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 1 });

  return (
    <footer className="muscles">
      <table className="muscles__table">
        <caption className="muscles__title">{t("plan.weekly_sets")}</caption>
        <thead className="visually-hidden">
          <tr>
            <th scope="col">{t("plan.muscle")}</th>
            <th scope="col">{t("plan.sets")}</th>
          </tr>
        </thead>
        <tbody className="muscles__grid">
          {rows.map(([muscle, sets]) => (
            <tr key={muscle} className="muscles__row">
              <th scope="row" className="muscles__name">
                {muscleName(muscle)}
              </th>
              <td className="muscles__value num">
                <i
                  className="muscles__bar"
                  aria-hidden="true"
                  style={{ width: `${(sets / scale) * 100}%` }}
                />
                <span>{number.format(sets)}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length === 0 && <p className="mute muscles__empty">{t("plan.no_sets_yet")}</p>}
    </footer>
  );
}
