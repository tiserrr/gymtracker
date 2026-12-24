// What every chart with hidden values has around it (spec §6): a name, and a switch that swaps the
// drawing for a table of the same numbers. The section around a chart draws its heading, so the
// title here is only the accessible name and the table's caption.
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../Icon";
import { ChartTable, type ChartTableProps } from "./ChartTable";

interface ChartFrameProps extends ChartTableProps {
  /** The drawing. */
  children: ReactNode;
}

export function ChartFrame({ title, columns, rows, children }: ChartFrameProps) {
  const { t } = useTranslation();
  const [asTable, setAsTable] = useState(false);
  return (
    <figure className="chart" aria-label={title}>
      {asTable ? <ChartTable title={title} columns={columns} rows={rows} /> : children}
      {/* One button for both ways, so the focus stays on it. */}
      <button type="button" className="chart__toggle" onClick={() => setAsTable(!asTable)}>
        {asTable ? t("chart.show_chart") : t("chart.show_table")}
        <Icon name="chevron-right" />
      </button>
    </figure>
  );
}
