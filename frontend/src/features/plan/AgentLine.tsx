// "Claude changed Friday. Review": one quiet line on Today and on the plan's week (pictures
// today-agent-change-*, week-agent-change-desktop). It opens nothing by itself.
import { useTranslation } from "react-i18next";

import type { AgentChange } from "../../api/queries";
import { changesSentence } from "./agentChanges";

interface AgentLineProps {
  changes: AgentChange[] | undefined;
  /** They are being asked for: the line's room is there already, so nothing moves when it comes. */
  coming: boolean;
  onReview: () => void;
}

export function AgentLine({ changes, coming, onReview }: AgentLineProps) {
  const { t, i18n } = useTranslation();
  const said = changes?.length ? changesSentence(t, changes, i18n.language) : null;
  // In the page from the start, so that a screen reader says the line when it comes.
  return (
    <div role="status" className={said || coming ? "agent-line" : undefined}>
      {said && (
        <>
          <span className="agent-line__said">{said}</span>
          <button
            type="button"
            className="agent-line__open"
            aria-label={t("review.open_named", { said })}
            onClick={onReview}
          >
            {t("review.open")}
          </button>
        </>
      )}
    </div>
  );
}
