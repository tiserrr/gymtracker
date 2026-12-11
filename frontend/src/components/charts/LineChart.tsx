// A hand-built SVG line chart for one series over time (spec §12, dataviz mark specs):
// one dusk-blue 2 px line, 8 px markers with a paper ring, personal records as larger sand dots,
// a recessive grid and a single y-axis. Pointer or keyboard (← → Home End) moves a crosshair
// with a tooltip of the exact value and date; "Show as table" swaps in the same data as rows.
import { type KeyboardEvent, type PointerEvent, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { ChartTable } from "./ChartTable";
import { formatAxisDate, formatChartDate } from "./dates";
import { type Box, useChartScale } from "./useChartScale";

export interface ChartPoint {
  x: Date;
  y: number;
  record?: boolean;
}

interface LineChartProps {
  /** What is shown, in words ("Barbell Squat, heaviest set"): the chart's accessible name. */
  title: string;
  /** Oldest first. */
  points: ChartPoint[];
  /** The y-axis, with its unit ("Heaviest set (kg)"). */
  yLabel: string;
  /** A value with its unit, for the tooltip, the table and the summary ("52.5 kg"). */
  format: (y: number) => string;
}

const HEIGHT = 240;
const MARGIN = { left: 48, right: 16, top: 14, bottom: 30 };
const DEFAULT_WIDTH = 640;

/** The element's width in pixels, following resizes (jsdom has no ResizeObserver: a default). */
function useWidth(ref: React.RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(DEFAULT_WIDTH);
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      const measured = Math.round(entry!.contentRect.width);
      if (measured > 0) setWidth(measured);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

export function LineChart({ title, points, yLabel, format }: LineChartProps) {
  const { t } = useTranslation();
  const [asTable, setAsTable] = useState(false);

  if (points.length === 0) {
    return <p className="chart__empty">{t("chart.empty")}</p>;
  }
  return (
    <figure className="chart">
      <p className="chart__axis-label mute" aria-hidden="true">
        {yLabel}
      </p>
      {asTable ? (
        <ChartTable title={title} points={points} yLabel={yLabel} format={format} />
      ) : (
        <Plot title={title} points={points} format={format} />
      )}
      <div className="chart__foot">
        {!asTable && points.some((p) => p.record) && (
          <p className="chart__note mute">{t("chart.record_note")}</p>
        )}
        <button type="button" className="chart__toggle" onClick={() => setAsTable(!asTable)}>
          {asTable ? t("chart.show_chart") : t("chart.show_table")}
        </button>
      </div>
    </figure>
  );
}

function Plot({ title, points, format }: Omit<LineChartProps, "yLabel">) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const holder = useRef<HTMLDivElement>(null);
  const width = useWidth(holder);
  const box: Box = { width, height: HEIGHT, ...MARGIN };
  const scale = useChartScale(points, box);
  // The point under the crosshair, or null when the chart is not hovered or focused.
  const [active, setActive] = useState<number | null>(null);
  const focused = useRef(false);

  const first = points[0]!;
  const last = points.at(-1)!;
  const summary = t("chart.summary", {
    count: points.length,
    first: format(first.y),
    from: formatChartDate(first.x, locale),
    last: format(last.y),
    to: formatChartDate(last.x, locale),
  });
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const line = points
    .map((p, i) => `${i === 0 ? "M" : "L"}${scale.x(p.x).toFixed(1)} ${scale.y(p.y).toFixed(1)}`)
    .join(" ");

  const onKeyDown = (event: KeyboardEvent) => {
    const at = active ?? points.length - 1;
    const next: Record<string, number> = {
      ArrowLeft: Math.max(0, at - 1),
      ArrowRight: Math.min(points.length - 1, at + 1),
      Home: 0,
      End: points.length - 1,
    };
    if (event.key in next) {
      event.preventDefault();
      setActive(next[event.key]!);
    }
  };

  // The crosshair finds the nearest point along x, so the hit area is the whole plot.
  const onPointerMove = (event: PointerEvent<SVGSVGElement>) => {
    const left = event.currentTarget.getBoundingClientRect().left;
    const at = event.clientX - left;
    let nearest = 0;
    points.forEach((p, i) => {
      if (Math.abs(scale.x(p.x) - at) < Math.abs(scale.x(points[nearest]!.x) - at)) nearest = i;
    });
    setActive(nearest);
  };

  const current = active === null ? null : points[active]!;
  const tip = current && {
    x: scale.x(current.x),
    y: scale.y(current.y),
    text: format(current.y),
    date: formatChartDate(current.x, locale),
  };
  const edge = tip ? (tip.x < 90 ? "start" : tip.x > width - 90 ? "end" : "middle") : "middle";
  const announcement = tip
    ? [tip.date, tip.text, current?.record ? t("chart.record") : ""].filter(Boolean).join(", ")
    : "";

  return (
    <div className="chart__plot" ref={holder}>
      <svg
        className="chart__svg"
        role="img"
        aria-label={`${title}. ${summary}`}
        tabIndex={0}
        width={width}
        height={HEIGHT}
        viewBox={`0 0 ${width} ${HEIGHT}`}
        onKeyDown={onKeyDown}
        onFocus={() => {
          focused.current = true;
          setActive((at) => at ?? points.length - 1);
        }}
        onBlur={() => {
          focused.current = false;
          setActive(null);
        }}
        onPointerMove={onPointerMove}
        onPointerLeave={() => {
          if (!focused.current) setActive(null);
        }}
      >
        {scale.ticks.map((tick) => (
          <g key={tick}>
            <line
              className="chart__grid"
              x1={MARGIN.left}
              x2={width - MARGIN.right}
              y1={scale.y(tick)}
              y2={scale.y(tick)}
            />
            <text className="chart__tick" x={MARGIN.left - 8} y={scale.y(tick) + 4} textAnchor="end">
              {number.format(tick)}
            </text>
          </g>
        ))}
        <text className="chart__tick" x={scale.x(first.x)} y={HEIGHT - 8} textAnchor="start">
          {formatAxisDate(first.x, locale)}
        </text>
        {points.length > 1 && (
          <text className="chart__tick" x={scale.x(last.x)} y={HEIGHT - 8} textAnchor="end">
            {formatAxisDate(last.x, locale)}
          </text>
        )}
        {tip && (
          <line
            className="chart__crosshair"
            x1={tip.x}
            x2={tip.x}
            y1={MARGIN.top}
            y2={HEIGHT - MARGIN.bottom}
          />
        )}
        <path className="chart__line" d={line} />
        {points.map((p, i) => (
          <circle
            key={i}
            className={["chart__point", p.record ? "record" : "", i === active ? "is-active" : ""]
              .filter(Boolean)
              .join(" ")}
            cx={scale.x(p.x)}
            cy={scale.y(p.y)}
            r={p.record ? 6 : 4}
          />
        ))}
      </svg>
      {tip && (
        <div
          className={`chart__tooltip chart__tooltip--${edge}`}
          style={{ left: tip.x, top: tip.y }}
          data-testid="chart-tooltip"
          aria-hidden="true"
        >
          <b className="num">{tip.text}</b>
          <span>{tip.date}</span>
          {current?.record && <span>{t("chart.record")}</span>}
        </div>
      )}
      <p className="visually-hidden" aria-live="polite">
        {announcement}
      </p>
    </div>
  );
}
