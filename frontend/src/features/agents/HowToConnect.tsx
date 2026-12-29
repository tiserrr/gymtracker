// How to connect an agent (agents-empty-*): the address to copy, and the steps for Claude and for
// any other agent. The address is the server's own word: it knows where it is reached.
import { useRef, useState } from "react";
import { Trans, useTranslation } from "react-i18next";

import { Button } from "../../components/Button";
import en from "../../i18n/en.json";
import { Section } from "./parts";

export function Address({ address }: { address: string }) {
  const { t } = useTranslation();
  const field = useRef<HTMLInputElement>(null);
  const [outcome, setOutcome] = useState<"copied" | "failed" | null>(null);
  const copy = async () => {
    // Emptied first, so that a second copy is said again.
    setOutcome(null);
    try {
      await navigator.clipboard.writeText(address);
      setOutcome("copied");
    } catch {
      // Refused, or a browser without it: the person copies what is selected.
      field.current?.focus();
      field.current?.select();
      setOutcome("failed");
    }
  };
  return (
    <>
      <div className="agents__address">
        <input ref={field} readOnly value={address} aria-label={t("agents.connect.address")} spellCheck={false} />
        <Button
          size="small"
          // Only while it says "Copy": what is spoken must hold what is shown.
          aria-label={outcome === "copied" ? undefined : t("agents.connect.copy_label")}
          onClick={() => void copy()}
        >
          {t(outcome === "copied" ? "agents.connect.copied" : "agents.connect.copy")}
        </Button>
      </div>
      <p role="status" className={outcome === "failed" ? "agents__problem" : "visually-hidden"}>
        {outcome && t(outcome === "copied" ? "agents.connect.copied_said" : "agents.connect.copy_failed")}
      </p>
    </>
  );
}

function StepsFor({ agent }: { agent: "claude" | "other" }) {
  const { t } = useTranslation();
  return (
    <ol className="agents__steps">
      {en.agents.connect[agent].steps.map((step, index) => (
        <li key={step}>
          <Trans t={t} i18nKey={`agents.connect.${agent}.steps.${index}` as never} components={{ b: <b /> }} />
        </li>
      ))}
    </ol>
  );
}

export function Steps() {
  const { t } = useTranslation();
  return (
    <>
      <Section heading={t("agents.connect.claude.heading")}>
        <StepsFor agent="claude" />
        <p className="agents__quiet agents__note">{t("agents.connect.claude.note")}</p>
      </Section>
      <Section heading={t("agents.connect.other.heading")}>
        <StepsFor agent="other" />
      </Section>
    </>
  );
}
