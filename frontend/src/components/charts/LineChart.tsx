// A hand-built SVG line for one thing over time (spec §2.1, §6 and the progress-strength and
// progress-plates screens): a 2.5 px ink line along the real dates, a brass dot with an ink
// outline for each personal best and an ink dot on the last point. One y-axis: round values, or
// the plates of a lift at their own heights. Hover, tap and the arrow keys read exact values
// (useReader); ChartFrame adds the table.
import type { TFunction } from "i18next";
import { useRef } from "react";
import { useTranslation } from "react-i18next";

import plate264 from "../../assets/plate-264.png?url";
import { ChartFrame } from "./ChartFrame";
import { formatDayMonth, formatShortDay, severalYears } from "./dates";
import { endLabels, type PlacedText, spacedLevels, textWidth } from "./layout";
import { Reading } from "./Reading";
import { chartScale } from "./useChartScale";
import { useChartSize } from "./useChartSize";
import { useReader } from "./useReader";

export interface ChartPoint {
  /** A calendar day, at midnight UTC (`calendarDay`). */
  x: Date;
  y: number;
  /** A personal best. */
  record?: boolean;
  /** Said instead of the date, for example "Week of 7 December". */
  label?: string;
}

/** A height with its own line: a plate of the lift. */
export interface ChartLevel {
  y: number;
  /** "25 kg" */
  label: string;
  won: boolean;
}

export interface LineChartProps {
  /** What is shown, in words ("Barbell squat, heaviest set"). */
  title: string;
  /** Oldest first. */
  points: ChartPoint[];
  /** A value with its unit: "52.5 kg", "20%". */
  format: (y: number) => string;
  /** The same for the axis, where the design leaves "kg" out. Without it the axis uses `format`. */
  formatAxis?: (y: number) => string;
  levels?: ChartLevel[];
  /** Puts 0 into the range. */
  zero?: boolean;
  /** In px. Without it 262, or 228 on a phone. */
  height?: number;
}

/** A chart narrower than this is on a phone. */
const NARROW = 600;
/** The small plate beside a level, and the space around it. */
const PLATE = { size: 28, gap: 8 };

export function LineChart(props: LineChartProps) {
  const { t, i18n } = useTranslation();
  const { title, points, format } = props;
  if (points.length === 0) return <p className="chart__empty">{t("chart.empty")}</p>;

  const withYear = severalYears(points.map((p) => p.x));
  const when = (p: ChartPoint) => p.label ?? formatDayMonth(p.x, i18n.language, withYear);
  const anyBest = points.some((p) => p.record);
  const columns = [t("chart.date"), t("chart.value"), ...(anyBest ? [t("chart.note")] : [])];
  const rows = points
    .map((p) => [when(p), format(p.y), ...(anyBest ? [p.record ? t("chart.personal_best") : ""] : [])])
    .reverse();
  return (
    <ChartFrame title={title} columns={columns} rows={rows}>
      <Plot {...props} when={when} withYear={withYear} />
    </ChartFrame>
  );
}

interface PlotProps extends LineChartProps {
  /** A point's date (or label) in words. */
  when: (point: ChartPoint) => string;
  withYear: boolean;
}

function Plot({
  title,
  points,
  format,
  formatAxis = format,
  levels = [],
  zero = false,
  height: givenHeight,
  when,
  withYear,
}: PlotProps) {
  const { t, i18n } = useTranslation();
  const holder = useRef<HTMLDivElement>(null);
  const ruler = useRef<HTMLSpanElement>(null);
  const { width, em } = useChartSize(holder, ruler);
  const height = givenHeight ?? (width < NARROW ? 228 : 262);

  const heights = levels.map((level) => level.y);
  const options = { levels: heights, zero };
  const frame = { width, height, right: 14, top: Math.max(12, em * 0.8), bottom: em + 19 };
  // The axis is as wide as its longest label. The ticks do not depend on it, so they come first.
  const { ticks } = chartScale(points, { ...frame, left: 0 }, options);
  const words = levels.length > 0 ? levels.map((l) => l.label) : ticks.map(formatAxis);
  const wordsWidth = Math.max(...words.map((word) => textWidth(word, em)));
  const left = levels.length > 0 ? wordsWidth + PLATE.size + 2 * PLATE.gap : Math.max(44, wordsWidth + 8);
  const scale = chartScale(points, { ...frame, left }, options);

  const spots = points.map((p) => ({ x: scale.x(p.x), y: scale.y(p.y) }));
  const { active, handlers } = useReader(holder, points.length, (x, y) => nearestSpot(spots, x, y));
  const read = active === null ? null : { point: points[active]!, spot: spots[active]! };

  const last = points.length - 1;
  const hasDot = (i: number) => points[i]!.record || i === last || i === active;
  const say = (p: ChartPoint) =>
    t(p.record ? "chart.point_best" : "chart.point", { when: when(p), value: format(p.y) });

  return (
    <div className="chart__plot" ref={holder}>
      <span className="chart__ruler" ref={ruler} aria-hidden="true" />
      <svg
        className="chart__svg"
        role="img"
        aria-label={summary(t, title, points, levels, (p) => `${when(p)}: ${format(p.y)}`)}
        tabIndex={0}
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        {...handlers}
      >
        {ticks.map((tick) => (
          <g key={tick}>
            <line className="chart__grid" x1={left} x2={width} y1={scale.y(tick)} y2={scale.y(tick)} />
            <text className="chart__tick" x={left - 8} y={scale.y(tick) + em * 0.33} textAnchor="end">
              {formatAxis(tick)}
            </text>
          </g>
        ))}
        <Levels levels={levels} heights={heights.map(scale.y)} left={left} width={width} em={em} />
        {dateLabels(points, left, width, em, (d) => formatShortDay(d, i18n.language, withYear)).map(
          ({ text, x, anchor }) => (
            <text key={x} className="chart__date" x={x} y={height - 6} textAnchor={anchor}>
              {text}
            </text>
          ),
        )}
        {read && (
          <line
            className="chart__crosshair"
            x1={read.spot.x}
            x2={read.spot.x}
            y1={frame.top}
            y2={height - frame.bottom}
          />
        )}
        {points.length > 1 && (
          <path
            className="chart__line"
            d={spots.map(({ x, y }, i) => `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join("")}
          />
        )}
        {spots.map(({ x, y }, i) => {
          if (!hasDot(i)) return null;
          const best = points[i]!.record;
          return (
            <circle
              key={i}
              className={best ? "chart__point record" : "chart__point"}
              cx={x}
              cy={y}
              r={best ? 5 : 5.5}
            />
          );
        })}
      </svg>
      <Reading
        at={read && { ...read.spot, width, em }}
        lines={read ? [format(read.point.y), when(read.point)] : []}
        best={read?.point.record ? t("chart.personal_best") : undefined}
        announcement={read ? say(read.point) : ""}
        flips
      />
    </div>
  );
}

/** The point nearest along x; between points of one day, the nearer one in height. */
function nearestSpot(spots: { x: number; y: number }[], x: number, y: number): number {
  let nearest = 0;
  spots.forEach((spot, i) => {
    const best = spots[nearest]!;
    const closer = Math.abs(spot.x - x) - Math.abs(best.x - x);
    if (closer < 0 || (closer === 0 && Math.abs(spot.y - y) < Math.abs(best.y - y))) nearest = i;
  });
  return nearest;
}

/** The first and the last date; one day is written once, under its point in the middle. */
function dateLabels(
  points: ChartPoint[],
  left: number,
  width: number,
  em: number,
  format: (date: Date) => string,
): PlacedText[] {
  const first = points[0]!.x;
  const last = points.at(-1)!.x;
  if (first.getTime() === last.getTime()) {
    return [{ text: format(first), x: left + (width - 14 - left) / 2, anchor: "middle" }];
  }
  return endLabels(format(first), format(last), { left, width, em });
}

/** The chart in words: from where to where, and which plates are won. */
function summary(
  t: TFunction,
  title: string,
  points: ChartPoint[],
  levels: ChartLevel[],
  say: (point: ChartPoint) => string,
): string {
  const plates = (won: boolean) =>
    levels
      .filter((level) => level.won === won)
      .map((level) => level.label)
      .join(", ");
  const [won, open] = [plates(true), plates(false)];
  return [
    t("chart.line", { count: points.length, title, first: say(points[0]!), last: say(points.at(-1)!) }),
    won && t("chart.levels_won", { plates: won }),
    open && t("chart.levels_open", { plates: open }),
  ]
    .filter(Boolean)
    .join(" ");
}

interface LevelsProps {
  levels: ChartLevel[];
  /** The y of each level, in px. */
  heights: number[];
  left: number;
  width: number;
  em: number;
}

/** A line at each plate's weight, with the weight and a small plate, brass-ringed when won. */
function Levels({ levels, heights, left, width, em }: LevelsProps) {
  const { size, gap } = PLATE;
  const roomy = spacedLevels(heights, Math.max(size, em) + 2);
  const centre = left - gap - size / 2;
  return levels.map((level, i) => {
    const y = heights[i]!;
    return (
      <g key={level.y} className="chart__level">
        <line className="chart__grid" x1={left} x2={width} y1={y} y2={y} />
        {roomy[i] && (
          <>
            <text x={left - size - 2 * gap} y={y + em * 0.33} textAnchor="end">
              {level.label}
            </text>
            <image href={plate264} x={centre - size / 2} y={y - size / 2} width={size} height={size} />
            {/* The ring of components/Plate.tsx: 43.5% of the width, a little thicker to be seen. */}
            {level.won && <circle className="chart__won" cx={centre} cy={y} r={size * 0.435} />}
          </>
        )}
      </g>
    );
  });
}
