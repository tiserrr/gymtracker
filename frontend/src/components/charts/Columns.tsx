// Hand-built SVG columns (spec §6 and the progress-wall, progress-plates and progress-time
// screens): ink columns on a baseline, the highest and the last value printed above theirs.
// Measured against a plan they stand on an axis from zero instead, and each has its target as a
// line across it. Hover, tap and the arrow keys read every column; ChartFrame adds the table.
import { useRef } from "react";
import { useTranslation } from "react-i18next";

import { ChartFrame } from "./ChartFrame";
import { columnLabels, lineHeight, liftOver, overlap, printedValues, textWidth } from "./layout";
import { Reading } from "./Reading";
import { niceTicks } from "./useChartScale";
import { useChartSize } from "./useChartSize";
import { useReader } from "./useReader";

export interface Column {
  /** Under the column: "Sep", "28 Sep", "A". */
  label: string;
  /** Its name in the table when the label alone would not say which: "Day A, 7 December". */
  name?: string;
  /** Zero or more. */
  value: number;
  /** What was planned. */
  target?: number;
  /** The whole sentence shown and announced: "October: 10 plates". */
  detail: string;
}

export interface ColumnsProps {
  title: string;
  /** Oldest first. */
  items: Column[];
  format: (value: number) => string;
  /** The table's headings for the label and the value; "Name" and "Value" without it. */
  heads?: [string, string];
}

const RADIUS = 3;
/** So many px of a printed value may touch the column beside it: its outline keeps it readable. */
const TOUCH = 4;

export function Columns({ title, items, format, heads }: ColumnsProps) {
  const { t } = useTranslation();
  if (items.length === 0) return null;
  const planned = items.some((item) => item.target !== undefined);
  const columns = [...(heads ?? [t("chart.name"), t("chart.value")]), ...(planned ? [t("chart.plan")] : [])];
  const rows = items.map(({ name, label, value, target }) => [
    name ?? label,
    format(value),
    ...(planned ? [target === undefined ? "" : format(target)] : []),
  ]);
  return (
    <ChartFrame title={title} columns={columns} rows={rows}>
      <Plot title={title} items={items} format={format} planned={planned} />
    </ChartFrame>
  );
}

function Plot({ title, items, format, planned }: Omit<ColumnsProps, "heads"> & { planned: boolean }) {
  const { t } = useTranslation();
  const holder = useRef<HTMLDivElement>(null);
  const ruler = useRef<HTMLSpanElement>(null);
  const { width, em } = useChartSize(holder, ruler);

  const values = items.map((item) => item.value);
  const highest = Math.max(...values);
  // With a plan: round values from zero up to the highest column or target.
  const ticks = planned ? niceTicks(0, Math.max(highest, ...items.map((item) => item.target ?? 0))) : [];
  const top = ticks.at(-1) ?? highest;
  const left = planned ? Math.max(34, ...ticks.map((tick) => textWidth(format(tick), em) + 10)) : 0;
  const slot = (width - left) / items.length;
  const centre = (i: number) => left + (i + 0.5) * slot;
  const columnWidth = Math.min(planned ? 16 : 24, slot * 0.62);

  const last = items.length - 1;
  // A printed value stands over its column's middle, but inside the chart.
  const valueWidth = (i: number) => textWidth(format(values[i]!), em);
  const valueX = (i: number) => Math.max(valueWidth(i) / 2, Math.min(width - valueWidth(i) / 2, centre(i)));
  // In large text the last value can reach over a taller column before it; then it is left to
  // the reading and the table.
  const covered = (i: number) =>
    i > 0 &&
    values[i - 1]! > values[i]! &&
    overlap({ x: valueX(i), width: valueWidth(i), before: centre(i - 1) + columnWidth / 2 }) > TOUCH;
  // The highest and the last value are printed; side by side, the highest moves up a line.
  const printed = planned ? [] : printedValues(values).filter((i) => !covered(i));
  const baseHeight = 112; // of the highest column, as drawn
  const lift =
    printed.length < 2
      ? 0
      : liftOver({
          gap: centre(last) - centre(printed[0]!),
          drop: (1 - values[last]! / highest) * baseHeight,
          widths: [valueWidth(printed[0]!), valueWidth(last)],
          em,
        });

  const above = planned ? 16 : lineHeight(em) + 7 + lift;
  const drawn = planned ? 210 : baseHeight;
  const floor = above + drawn;
  const height = floor + em + 11;
  const y = (value: number) => floor - (top > 0 ? value / top : 0) * drawn;

  const { active, handlers } = useReader(holder, items.length, (x) =>
    Math.min(last, Math.max(0, Math.floor((x - left) / slot))),
  );
  const read = active === null ? null : items[active]!;
  const highestItem = items[values.indexOf(highest)]!;
  return (
    <div className="chart__plot" ref={holder}>
      <span className="chart__ruler" ref={ruler} aria-hidden="true" />
      <svg
        className="chart__svg"
        role="img"
        aria-label={t("chart.columns", {
          count: highestItem === items[last] ? 1 : items.length,
          title,
          highest: highestItem.detail,
          last: items[last]!.detail,
        })}
        tabIndex={0}
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        {...handlers}
      >
        {active !== null && (
          <rect
            className="chart__band"
            x={centre(active) - slot / 2}
            y={0}
            width={slot}
            height={floor}
            rx={RADIUS}
          />
        )}
        {ticks.map((tick) => (
          <g key={tick}>
            <line className="chart__grid" x1={left} x2={width} y1={y(tick)} y2={y(tick)} />
            <text className="chart__tick" x={left - 10} y={y(tick) + em * 0.33} textAnchor="end">
              {format(tick)}
            </text>
          </g>
        ))}
        {!planned && <line className="chart__floor" x1={0} x2={width} y1={floor} y2={floor} />}
        {items.map(({ value }, i) =>
          value > 0 ? (
            <rect
              key={i}
              className="chart__column"
              x={centre(i) - columnWidth / 2}
              y={y(value)}
              width={columnWidth}
              height={floor - y(value)}
              rx={RADIUS}
            />
          ) : null,
        )}
        {items.map(({ target }, i) => {
          if (target === undefined) return null;
          // Wider than its column, but never into the next one's place.
          const across = Math.min(columnWidth + 8, slot - 2);
          const x = centre(i) - across / 2;
          return (
            <g key={i}>
              <rect className="chart__clear" x={x - 1} y={y(target) - 2.5} width={across + 2} height={5} />
              <rect className="chart__target" x={x} y={y(target) - 1} width={across} height={2} />
            </g>
          );
        })}
        {printed.map((i) => (
          <text
            key={i}
            className="chart__value"
            x={valueX(i)}
            y={y(values[i]!) - 6 - (i === last ? 0 : lift)}
            textAnchor="middle"
          >
            {format(values[i]!)}
          </text>
        ))}
        {columnLabels(
          items.map((item) => item.label),
          { left, width, em },
        ).map(({ text, x, anchor }) => (
          <text key={x} className="chart__date" x={x} y={height - 6} textAnchor={anchor}>
            {text}
          </text>
        ))}
      </svg>
      <Reading
        at={read && { x: centre(active!), y: y(read.value), width, em }}
        lines={read ? [read.detail] : []}
        announcement={read?.detail ?? ""}
      />
    </div>
  );
}
