// About you (about-*; coach design): what the person's agents know about them, written by an agent
// or by the person, and Pain and limits with a consent of its own. It needs a connection, and
// nothing of it is kept on the device. On the phone each answer is one row to tap; on a computer
// the five answers stand beside Pain and limits, each with its button.
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { type About, aboutQuery, type Answer, markSeen, type Topic } from "../../api/about";
import { meQuery } from "../../api/queries";
import { isNetworkError } from "../../api/client";
import { Button } from "../../components/Button";
import { WIDE } from "../../components/Dialog";
import { ErrorState } from "../../components/ErrorState";
import { Icon } from "../../components/Icon";
import { useMediaQuery } from "../../lib/useMediaQuery";
import { Back } from "../agents/parts";
import { Loading, Page } from "../placeholders/Page";
import { AnswerEditor } from "./AnswerEditor";
import { AnswerText } from "./AnswerText";
import { LimitsSection } from "./LimitsSection";

/** Pain and limits stands apart, under its own switch. */
const TOPICS: Topic[] = ["goal", "experience", "days", "place", "likes"];

/**
 * The versions that were new when the page first showed them. They are marked as seen at once, but
 * keep saying "New" until the person leaves, or nobody would see it. While an answer is open they
 * wait: the page is covered, so nobody can read them yet.
 */
function useNew(about: About | undefined, covered: boolean): Set<string> {
  const unseen = about?.answers.filter((answer) => !answer.seen).map((answer) => answer.version) ?? [];
  const [shown, setShown] = useState<ReadonlySet<string>>(new Set());
  if (unseen.some((version) => !shown.has(version))) setShown(new Set([...shown, ...unseen]));

  const toMark = covered ? "" : unseen.join(",");
  useEffect(() => {
    // If it fails, they are still new at the next visit.
    if (toMark) markSeen(toMark.split(",")).catch(() => {});
  }, [toMark]);

  return new Set([...shown, ...unseen]);
}

export function AboutScreen() {
  // Somebody else signing in starts the page afresh: an open answer and what was typed into it
  // are the last person's.
  return <AboutPage key={useQuery(meQuery).data?.id} />;
}

function AboutPage() {
  const { t } = useTranslation();
  const wide = useMediaQuery(WIDE);
  const query = useQuery(aboutQuery);
  const demo = useQuery(meQuery).data?.is_demo === true;
  // The answer as it was when it was opened: what is saved is compared with that, so that nothing
  // an agent wrote meanwhile is written over.
  const [open, setOpen] = useState<{ topic: Topic; answer: Answer | null } | null>(null);
  const fresh = useNew(query.data, open !== null);
  const about = query.data;
  const answerFor = (topic: Topic) => about?.answers.find((answer) => answer.topic === topic) ?? null;
  const write = (topic: Topic) => setOpen({ topic, answer: answerFor(topic) });

  return (
    <Page
      title={t("about.title")}
      subtitle={about && <span className="about__intro">{t(about.answers.length ? "about.intro" : "about.start")}</span>}
      back={<Back to={{ to: "/settings" }} label={t("agents.to_settings")} />}
    >
      {about ? (
        <div className="about">
          <ul className="about__answers">
            {TOPICS.map((topic) => {
              const answer = answerFor(topic);
              return (
                <li key={topic}>
                  <AnswerRow
                    topic={topic}
                    answer={answer}
                    fresh={answer !== null && fresh.has(answer.version)}
                    wide={wide}
                    onWrite={() => write(topic)}
                  />
                </li>
              );
            })}
          </ul>
          <LimitsSection
            consent={about.limits_consent}
            demo={demo}
            answer={answerFor("limits")}
            fresh={fresh.has(answerFor("limits")?.version ?? "")}
            onWrite={() => write("limits")}
          />
        </div>
      ) : query.fetchStatus === "paused" || query.isError ? (
        <Failed offline={!query.isError || isNetworkError(query.error)} onRetry={() => void query.refetch()} />
      ) : (
        <Loading />
      )}
      {open && <AnswerEditor key={open.topic} {...open} onClose={() => setOpen(null)} />}
    </Page>
  );
}

function Failed({ offline, onRetry }: { offline: boolean; onRetry: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="about__gone">
      <ErrorState
        whole
        title={offline ? t("errors.offline_title") : undefined}
        body={t(offline ? "about.offline" : "errors.unknown")}
        onRetry={onRetry}
      />
    </div>
  );
}

interface AnswerRowProps {
  topic: Topic;
  answer: Answer | null;
  fresh: boolean;
  wide: boolean;
  onWrite: () => void;
}

function AnswerRow({ topic, answer, fresh, wide, onWrite }: AnswerRowProps) {
  const { t } = useTranslation();
  const name = t(`about.topics.${topic}`);
  if (!wide) {
    return (
      <button type="button" className="about__row about__row--tap" onClick={onWrite}>
        <span className="about__words">
          <span className="about__topic">{name}</span>{" "}
          <AnswerText topic={topic} answer={answer} fresh={fresh} />
        </span>
        <Icon name="chevron-right" />
      </button>
    );
  }
  return (
    <div className="about__row">
      <h2 className="about__topic">{name}</h2>
      <p className="about__words">
        <AnswerText topic={topic} answer={answer} fresh={fresh} />
      </p>
      <Button
        size="small"
        aria-label={t(answer ? "about.change_label" : "about.write_label", { topic: name })}
        onClick={onWrite}
      >
        {t(answer ? "about.change" : "about.write")}
      </Button>
    </div>
  );
}
