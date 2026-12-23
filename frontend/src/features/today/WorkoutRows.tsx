// The exercises of the workout on Today (pictures today-*): rows on the phone, a table on the
// desktop, with last time and today's figures.
import { useTranslation } from "react-i18next";

import { Photo } from "../../components/Photo";
import { capitalised, type WorkoutRow } from "./workoutList";

interface WorkoutRowsProps {
  rows: WorkoutRow[];
  wide: boolean;
  /** The workout is ahead of its day: its figures are there "To beat it". */
  ahead: boolean;
}

export function WorkoutRows({ rows, wide, ahead }: WorkoutRowsProps) {
  const { t } = useTranslation();
  const column = t(ahead ? "today.to_beat" : "today.today");
  if (!wide) {
    return (
      // Safari drops the list role from a list without bullets, so it is restated.
      // eslint-disable-next-line jsx-a11y/no-redundant-roles
      <ul className="today-rows" role="list" aria-label={t("today.contents")}>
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
              {row.together && (
                <p className="today-row__detail">{capitalised(row.together)}</p>
              )}
            </div>
            {row.today && (
              <p className="today-row__figure">
                <span className="visually-hidden">{column} </span>
                {row.today}
              </p>
            )}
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
            {column}
          </th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.key}>
            <td className="today-table__photo">
              <Photo slug={row.slug} name={row.name} src={row.src} size={44} />
            </td>
            <th scope="row">
              <span className="today-row__name">{row.name}</span>
              {row.together && <span className="today-row__detail">{row.together}</span>}
            </th>
            <td className="today-table__last">{row.last}</td>
            <td className="today-table__today">{row.today}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
