// Pain for the set just logged (spec §4.2, picture rest-pain-phone): a sheet on the phone, a
// 480 px dialog on the desktop (spec §8). The scores 0 to 10 as round buttons, the chosen one
// pressed; Clear takes a chosen score away. Shown only with health consent: without it no pain
// is stored (spec §5.3), and the caller leaves this out.
import { useTranslation } from "react-i18next";

import { Button } from "../../components/Button";
import { Sheet } from "../../components/Sheet";

const SCORES = Array.from({ length: 11 }, (_, i) => i);

interface PainSheetProps {
  value: number | null;
  /** A score, or null to clear it. */
  onPick: (value: number | null) => void;
  onClose: () => void;
}

export function PainSheet({ value, onPick, onClose }: PainSheetProps) {
  const { t } = useTranslation();
  return (
    <Sheet title={t("workout.pain_title")} onClose={onClose}>
      <p className="pain__question">{t("workout.pain_question")}</p>
      <p className="pain__scale">{t("workout.pain_scale")}</p>
      <div className="pain__scores">
        {SCORES.map((score) => (
          <Button
            key={score}
            variant={score === value ? "primary" : "secondary"}
            className="pain__score num"
            aria-pressed={score === value}
            onClick={() => onPick(score)}
          >
            {score}
          </Button>
        ))}
        {value !== null && (
          <Button variant="secondary" className="pain__clear" onClick={() => onPick(null)}>
            {t("workout.pain_clear")}
          </Button>
        )}
      </div>
    </Sheet>
  );
}
