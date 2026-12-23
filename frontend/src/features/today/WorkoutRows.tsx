// The exercises of the workout on Today (pictures today-*): rows on the phone, a table on the
// desktop, with last time and today's figures.
import { useTranslation } from "react-i18next";

import { Photo } from "../../components/Photo";
import type { WorkoutRow } from "./workoutList";

interface WorkoutRowsProps {
  rows: WorkoutRow[];
  wide: boolean;
  /** The workout is ahead of its day: its figures are there "To beat it". */
  ahead: boolean;
}

export function WorkoutRows({ rows, wide, ahead }: WorkoutRowsProps) {
  const { t } = useTranslation();
  if (!wide) {
    return (
      <ul className="today-rows" aria-label={t("today.contents")}>
        {rows.map((row) => (
          <li key={row.key} className="today-row">
            <Photo slug={row.slug} name={row.name} src={row.src} size={48} />
            <div className="today-row__text">
              <p className="today-row__name">{row.name}</p>
              {row.last && (
                <p className="today-row__detail">
                  {row.warmup ? row.last : t("workout.last_time", { figures: row.last })}
                </p>
              )}
              {row.together && <p className="today-row__detail">{row.together}</p>}
            </div>
            <p className="today-row__figure">{row.today}</p>
          </li>
        ))}
      </ul>
    );
  }
  return (
    <table className="today-table" aria-label={t("today.contents")}>
      <thead>
        <tr>
          <th scope="col" colSpan={2}>
            <span className="visually-hidden">{t("today.exercise")}</span>
          </th>
          <th scope="col" className="today-table__last">
            {t("today.last_time")}
          </th>
          <th scope="col" className="today-table__today">
            {t(ahead ? "today.to_beat" : "today.today")}
          </th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.key}>
            <td className="today-table__photo">
              <Photo slug={row.slug} name={row.name} src={row.src} size={44} />
            </td>
            <td>
              <span className="today-row__name">{row.name}</span>
              {row.together && <span className="today-row__detail">{row.together}</span>}
            </td>
            <td className="today-table__last">{row.last}</td>
            <td className="today-table__today">{row.today}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
