// Hand-built SVG columns (spec §6 and the progress-wall, progress-plates and progress-time
// screens): ink columns on a baseline, the highest and the last value printed above theirs.
// Measured against a plan they stand on an axis from zero instead, and each has its target as a
// line across it. Hover, tap and the arrow keys read every column; ChartFrame adds the table.
import { useRef } from "react";
import { useTranslation } from "react-i18next";

import { ChartFrame } from "./ChartFrame";
import { columnLabels, columnWidths, lineHeight, liftOver, printedValues, textWidth } from "./layout";
import { Reading } from "./Reading";
import { niceTicks, steppedTicks } from "./useChartScale";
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
  /** The steps the axis of a planned chart may take; round ones without it. */
  steps?: number[];
}

const RADIUS = 3;
/** Between the last value and a column beside it. */
const CLEAR = 2;
/** How much narrower the columns' places may get to leave the last value room on the right. */
const SQUEEZE = 0.8;
/** A place narrower than this is too thin for a band behind it; a line marks it instead. */
const THIN = 8;

export function Columns({ title, items, format, heads, steps }: ColumnsProps) {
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
      <Plot title={title} items={items} format={format} planned={planned} steps={steps} />
    </ChartFrame>
  );
}

function Plot({ title, items, format, planned, steps }: Omit<ColumnsProps, "heads"> & { planned: boolean }) {
  const { t } = useTranslation();
  const holder = useRef<HTMLDivElement>(null);
  const ruler = useRef<HTMLSpanElement>(null);
  const { width, em } = useChartSize(holder, ruler);

  const values = items.map((item) => item.value);
  const highest = Math.max(...values);
  // With a plan: round values from zero up to the highest column or target. In steps of the
  // measure's own the highest of those is the top, and the axis stops under it.
  const reach = Math.max(highest, ...items.map((item) => item.target ?? 0));
  const ticks = !planned ? [] : steps ? steppedTicks(reach, steps) : niceTicks(0, reach);
  const top = !planned ? highest : steps ? reach : ticks.at(-1)!;
  const left = planned ? Math.max(34, ...ticks.map((tick) => textWidth(format(tick), em) + 10)) : 0;
  const widest = planned ? 16 : 24;
  const last = items.length - 1;
  const baseHeight = 112; // of the highest column, as drawn
  const valueWidth = (i: number) => textWidth(format(values[i]!), em);

  let slot = (width - left) / items.length;
  // The last value never lies on a column before it (the highest is above them all): where one
  // is tall enough to reach it, it starts clear of that column, and if it then runs off the chart
  // the columns close up a little. With no room for that it is left to the reading and the table.
  const reaches = planned ? -1 : values.findLastIndex(
    (value, i) => i < last && ((value - values[last]!) / highest) * baseHeight > 6 - em * 0.2,
  );
  // Where the column that reaches it ends, from the start of the first place.
  const edge = () => (reaches + 0.5) * slot + columnWidths(slot, widest).column / 2 + CLEAR;
  let lastFits = true;
  if (reaches >= 0) {
    const w = valueWidth(last);
    const free = width - left - w - CLEAR - columnWidths(slot, widest).column / 2;
    const squeezed = free / (reaches + 0.5);
    if (left + edge() + w > width && squeezed >= slot * SQUEEZE) slot = squeezed;
    lastFits = left + edge() + w <= width + 0.01 && edge() <= (last + 0.5) * slot;
  }
  const centre = (i: number) => left + (i + 0.5) * slot;
  const widths = columnWidths(slot, widest);
  // Around the middle of its place, but inside the chart when it is wider than its place.
  const across = (i: number, w: number) => ({
    x: Math.max(left, Math.min(width - w, centre(i) - w / 2)),
    width: w,
  });

  // A printed value stands over its column's middle, but inside the chart.
  const valueX = (i: number) => {
    const half = valueWidth(i) / 2;
    const from = i === last && reaches >= 0 ? left + edge() + half : half;
    return Math.max(from, Math.min(width - half, centre(i)));
  };
  // The highest and the last value are printed; side by side, the highest moves up a line.
  const printed = planned ? [] : printedValues(values).filter((i) => i !== last || lastFits);
  const lift =
    printed.length < 2
      ? 0
      : liftOver({
          gap: valueX(last) - valueX(printed[0]!),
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
  const thin = slot < THIN;
  const highestAt = values.indexOf(highest);
  const latest = { title, last: items[last]!.detail };
  const name =
    highestAt === last && last > 0
      ? t("chart.columns_highest", latest)
      : t("chart.columns", { ...latest, count: items.length, highest: items[highestAt]!.detail });
  return (
    <div className="chart__plot" ref={holder}>
      <span className="chart__ruler" ref={ruler} aria-hidden="true" />
      <svg
        className="chart__svg"
        role="img"
        aria-label={name}
        tabIndex={0}
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        {...handlers}
      >
        {active !== null && !thin && (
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
              {...across(i, widths.column)}
              y={y(value)}
              height={floor - y(value)}
              rx={widths.column < RADIUS ? 0 : RADIUS}
            />
          ) : null,
        )}
        {/* All cuts first: columns that touch would otherwise cut their neighbours' lines. */}
        {items.map(({ target }, i) =>
          target === undefined ? null : (
            <rect
              key={i}
              className={i === active && !thin ? "chart__clear is-read" : "chart__clear"}
              {...across(i, widths.clear)}
              y={y(target) - 2.5}
              height={5}
            />
          ),
        )}
        {items.map(({ target }, i) =>
          target === undefined ? null : (
            <rect
              key={i}
              className={i === active && !thin ? "chart__target is-read" : "chart__target"}
              {...across(i, widths.target)}
              y={y(target) - 1}
              height={2}
            />
          ),
        )}
        {active !== null && thin && (
          <line className="chart__crosshair" x1={centre(active)} x2={centre(active)} y1={0} y2={floor} />
        )}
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
          // The places end before the chart does where the last value took room on the right.
          { left, width: left + slot * items.length, em },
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
