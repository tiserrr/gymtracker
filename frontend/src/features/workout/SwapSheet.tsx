// Swap the exercise you are on for one of its substitutes (picture swap-phone): a sheet with
// Cancel at the start, "Instead of …", and one row per substitute with its photo and why it suits. Sets already
// logged keep their exercise; the rest of the exercise is done as the substitute. A 480 px
// dialog on the desktop (spec §8).
import { useRef } from "react";
import { useTranslation } from "react-i18next";

import type { components } from "../../api/schema";
import { Photo } from "../../components/Photo";
import { photoSrc } from "../../components/photoCrops";
import { Row } from "../../components/Row";
import { Sheet } from "../../components/Sheet";

type Substitute = Pick<
  components["schemas"]["SubstituteOut"],
  "slug" | "name" | "reason" | "images" | "is_unilateral"
>;

/** The photo beside each substitute (source: `pic(…, 44)`). */
const PHOTO = 44;

interface SwapSheetProps {
  /** The exercise being swapped. */
  name: string;
  substitutes: Substitute[];
  /** What a swap changes; by default this workout only (the plan's editor changes the plan). */
  note?: string;
  onPick: (slug: string) => void;
  onCancel: () => void;
}

export function SwapSheet({ name, substitutes, note, onPick, onCancel }: SwapSheetProps) {
  const { t } = useTranslation();
  // One pick: a second tap before the sheet closes must not swap again.
  const picked = useRef(false);
  const pick = (slug: string) => {
    if (picked.current) return;
    picked.current = true;
    onPick(slug);
  };

  return (
    <Sheet title={t("workout.swap_title")} cancel onClose={onCancel}>
      <h3 className="swap__heading t-1">{t("workout.swap_instead", { name })}</h3>
      <p className="swap__note">{note ?? t("workout.swap_note")}</p>
      {substitutes.length === 0 ? (
        <p className="swap__note">{t("workout.swap_none")}</p>
      ) : (
        <div className="swap__list">
          {substitutes.map((substitute) => (
            <Row
              key={substitute.slug}
              leading={
                <Photo
                  slug={substitute.slug}
                  name={substitute.name}
                  src={photoSrc(substitute.slug, substitute.images)}
                  size={PHOTO}
                />
              }
              title={substitute.name}
              // Why it suits (the library's sentence or the plan's own); without one, a lift done
              // one side at a time says so, as the picture does.
              detail={
                substitute.reason ??
                (substitute.is_unilateral ? t("workout.swap_one_side") : undefined)
              }
              onClick={() => pick(substitute.slug)}
            />
          ))}
        </div>
      )}
    </Sheet>
  );
}
