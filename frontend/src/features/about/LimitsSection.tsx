// Pain and limits (about-*): health data, so it has a consent of its own, off at first. Turning it
// off deletes what is there, so that asks first, also when the page shows nothing: an agent may
// have written since it was loaded.
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { type Answer, giveLimitsConsent, withdrawLimitsConsent } from "../../api/about";
import { Icon } from "../../components/Icon";
import { Row } from "../../components/Row";
import { Switch } from "../../components/Switch";
import { AnswerText } from "./AnswerText";
import { LimitsOffQuestion } from "./LimitsOffQuestion";

interface LimitsSectionProps {
  consent: boolean;
  demo: boolean;
  answer: Answer | null;
  fresh: boolean;
  onWrite: () => void;
}

export function LimitsSection({ consent, demo, answer, fresh, onWrite }: LimitsSectionProps) {
  const { t } = useTranslation();
  const [asking, setAsking] = useState(false);
  const give = useMutation({ mutationFn: giveLimitsConsent });
  const withdraw = useMutation({ mutationFn: withdrawLimitsConsent, onSuccess: () => setAsking(false) });
  const busy = give.isPending || withdraw.isPending;

  const turn = (on: boolean) => {
    if (busy) return;
    give.reset();
    withdraw.reset();
    if (on) give.mutate();
    else setAsking(true);
  };

  return (
    <section className="about__limits">
      <h2 className="t-3">{t("about.topics.limits")}</h2>
      <div className="grouped">
        {demo && !consent ? (
          <Row title={t("about.keep_limits")} detail={t("about.limits_demo")} />
        ) : (
          <Switch
            label={t("about.keep_limits")}
            hint={t("about.keep_limits_hint")}
            checked={consent}
            onChange={turn}
          />
        )}
        {consent && (
          <button type="button" className="about__row about__row--tap" onClick={onWrite}>
            <span className="about__words">
              <AnswerText topic="limits" answer={answer} fresh={fresh} />
            </span>
            <Icon name="chevron-right" />
          </button>
        )}
      </div>
      {give.isError && (
        <p className="about__failed" role="alert">
          {t("settings.consent_failed")}
        </p>
      )}
      {asking && (
        <LimitsOffQuestion
          words={answer ? "off_delete" : "off_empty"}
          busy={withdraw.isPending}
          failed={withdraw.isError}
          onConfirm={() => withdraw.mutate()}
          onClose={() => setAsking(false)}
        />
      )}
    </section>
  );
}
