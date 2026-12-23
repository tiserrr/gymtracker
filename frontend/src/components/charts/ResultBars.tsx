// A lift's last six sessions as small bars (progress-strength-desktop, the list of lifts): tall
// when better than the time before. Decoration beside the lift's name; its row says it in words.
import type { components } from "../../api/schema";

export type Result = components["schemas"]["LiftRow"]["results"][number];

const SHOWN = 6;

/** Oldest first. */
export function ResultBars({ results }: { results: Result[] }) {
  if (results.length === 0) return null;
  return (
    <span className="result-bars" aria-hidden="true">
      {results.slice(-SHOWN).map((result, i) => (
        // A first time is a step forward too.
        <i key={i} className={result === "better" || result === "first" ? "is-up" : undefined} />
      ))}
    </span>
  );
}
