// What stands in a row of About you: the text and who wrote it, or the question while there is none.
import type { Answer, Topic } from "../../api/about";
import { useReader } from "../agents/parts";
import { byline } from "./words";

export function AnswerText({ topic, answer, fresh }: { topic: Topic; answer: Answer | null; fresh: boolean }) {
  const reader = useReader();
  const { t } = reader;
  if (!answer) return <span className="about__text about__text--ask">{t(`about.ask.${topic}`)}</span>;
  return (
    <>
      <span className="about__text">{answer.text}</span>{" "}
      <span className="about__by">
        {fresh && <b className="about__new">{t("about.new")}</b>}
        {fresh && " "}
        {byline(answer, reader)}
      </span>
    </>
  );
}
