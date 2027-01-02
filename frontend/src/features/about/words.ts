// Who wrote an answer of About you, and when. An agent's name is a stranger's choice: it is only
// ever text.
import type { Answer } from "../../api/about";
import { sinceDay, type Reader } from "../agents/words";

const writer = (answer: Pick<Answer, "written_by" | "agent">, { t }: Reader) =>
  answer.written_by === "you" ? t("about.you") : (answer.agent ?? t("about.agent"));

/** "Claude, today", "You, 9 December". */
export const byline = (answer: Answer, reader: Reader) =>
  reader.t("about.by", { who: writer(answer, reader), when: sinceDay(answer.written_at, reader) });

/** "Before Claude changed it today": over the text that "Put back" returns. */
export function beforeWords(answer: Answer, reader: Reader): string {
  const { t } = reader;
  const who = answer.agent ?? t("about.an_agent");
  const when = sinceDay(answer.written_at, reader);
  // "today" and "yesterday" stand alone, a date needs "on".
  const near = when === t("agents.today") || when === t("agents.yesterday");
  return t(near ? "about.before" : "about.before_on", { who, when });
}

/** "Updated by Claude": who wrote the newest answer the person has not seen; null if none. */
export function updatedBy(answers: Answer[], { t }: Reader): string | null {
  const newest = answers
    .filter((answer) => !answer.seen)
    .sort((a, b) => Date.parse(b.written_at) - Date.parse(a.written_at))[0];
  return newest ? t("about.updated_by", { who: newest.agent ?? t("about.an_agent") }) : null;
}
