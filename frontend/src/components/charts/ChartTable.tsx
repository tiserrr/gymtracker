// The table view every chart has (spec §12): the same points as rows, newest first, so a screen
// reader, a keyboard or a printout gets every exact value.
import { useTranslation } from "react-i18next";

import { formatChartDate } from "./dates";
import type { ChartPoint } from "./LineChart";

interface ChartTableProps {
  title: string;
  points: ChartPoint[];
  yLabel: string;
  format: (y: number) => string;
}

export function ChartTable({ title, points, yLabel, format }: ChartTableProps) {
  const { t, i18n } = useTranslation();
  return (
    // Scrolls when long, so it takes focus: the keyboard can scroll it too (WCAG 2.1.1, axe
    // scrollable-region-focusable). A named region is how a focusable scroll box is announced.
    // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
    <div className="chart-table" role="region" aria-label={title} tabIndex={0}>
      <table>
        <caption className="visually-hidden">{title}</caption>
        <thead>
          <tr>
            <th scope="col">{t("chart.date")}</th>
            <th scope="col">{yLabel}</th>
            <th scope="col">{t("chart.record_column")}</th>
          </tr>
        </thead>
        <tbody>
          {points
            .map((point, index) => ({ point, index }))
            .reverse()
            .map(({ point, index }) => (
              <tr key={index}>
                <td>{formatChartDate(point.x, i18n.language)}</td>
                <td className="num">{format(point.y)}</td>
                <td>{point.record ? t("chart.record") : ""}</td>
              </tr>
            ))}
        </tbody>
      </table>
    </div>
  );
}
