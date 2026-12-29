// One line of a plan's history: who changed what, and what is different (pictures
// plan-history-agent-*). A change from before summaries were kept has only its title.
import type { RevisionSummary } from "../../api/queries";
import { inSentence } from "../../lib/exerciseName";
import {
  type ChangeLine,
  type ChangeWords,
  lineInSentence,
  lineUnderName,
  subjectOf,
} from "./changeWords";
import { revisionSentence } from "./format";
import type { PlanDocument } from "./ops";

export interface HistoryWords {
  title: string;
  /** What is different, a sentence each. */
  lines: string[];
}

/** The only one there is, or undefined. */
function only<T>(values: Iterable<T>): T | undefined {
  const all = [...new Set(values)];
  return all.length === 1 ? all[0] : undefined;
}

export function historyWords(
  revision: RevisionSummary,
  doc: PlanDocument | undefined,
  words: ChangeWords,
): HistoryWords {
  const { t, exercise } = words;
  const lines = revision.summary ?? [];
  const old = () => revisionSentence(t, revision, doc, (slug) => exercise(slug).name);
  if (lines.length === 0) return { title: old(), lines: [] };

  const who = revision.actor_kind === "user" ? t("history.you") : revision.actor_label;
  const workout = only(lines.map((line) => line.workout ?? null));
  // One exercise of one workout is named above, so its lines need not say it again. What an agent
  // did is always told by its workout, as the line on Today told it.
  const slug = only(lines.map((line) => subjectOf(line).join()));
  if (revision.actor_kind === "user" && !revision.undoes_revision_id && workout && slug && !slug.includes(",")) {
    const what = t("history.in_workout", { name: inSentence(exercise(slug)), workout });
    return {
      title: t("history.changed", { who, what }),
      lines: lines.map((line) => lineUnderName(line, words)),
    };
  }

  const onlySettings = lines.every((line) => line.key === "plan_settings");
  const say = (line: ChangeLine) => {
    const said = lineInSentence(line, words);
    // With several workouts each line says which it is about.
    return line.workout && !workout ? t("history.of_workout", { workout: line.workout, said }) : said;
  };
  let title = t("history.changed", { who, what: workout ?? t("history.the_plan") });
  if (onlySettings) title = t("history.changed", { who, what: t("history.the_settings") });
  if (revision.undoes_revision_id) title = t("history.undid", { who });
  if (revision.number === 1) title = t("history.created", { who });
  return { title, lines: onlySettings || revision.number === 1 ? [] : lines.map(say) };
}
