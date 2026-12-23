// The value being read off a chart: a small label at its point, and the same as one sentence for
// screen readers. The label is hidden from them, so nothing is said twice.
import { lineHeight } from "./layout";

interface ReadingProps {
  /** The point in the drawing, in px, and the drawing's width; null when nothing is read. */
  at: { x: number; y: number; width: number; em: number } | null;
  /** The lines of the label, the first one strong. */
  lines: string[];
  /** A last line, "Personal best", in the colour of earned things. */
  best?: string;
  announcement: string;
  /** Goes below a point near the top. Not for columns: below, it would hide them. */
  flips?: boolean;
}

export function Reading({ at, lines, best, announcement, flips = false }: ReadingProps) {
  // Above the point, where no finger hides it.
  const height = at ? (lines.length + (best ? 1 : 0)) * lineHeight(at.em) + 28 : 0;
  const below = flips && at !== null && at.y < height;
  return (
    <>
      {at && (
        <div
          className="chart__tooltip"
          style={{
            left: at.x,
            top: at.y,
            // Moved back by the share of the width it stands at: never outside the chart.
            transform: `translate(${(-100 * at.x) / at.width}%, ${below ? "12px" : "calc(-100% - 12px)"})`,
          }}
          data-testid="chart-tooltip"
          aria-hidden="true"
        >
          {lines.map((line, i) => (i === 0 ? <b key={i}>{line}</b> : <span key={i}>{line}</span>))}
          {best && <span className="chart__best">{best}</span>}
        </div>
      )}
      <p className="visually-hidden" aria-live="polite">
        {announcement}
      </p>
    </>
  );
}
