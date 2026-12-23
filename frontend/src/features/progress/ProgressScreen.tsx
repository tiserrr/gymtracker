// /progress: the frame and the view the address asks for. A view is added by giving it a line in
// BUILT; the others say they are coming.
import type { ComponentType } from "react";
import { useTranslation } from "react-i18next";

import { PastWorkouts } from "./PastWorkoutSheet";
import { PlatesView } from "./PlatesView";
import { ProgressFrame } from "./ProgressFrame";
import { useProgressSearch, type View, type ViewProps } from "./search";
import { StrengthView } from "./StrengthView";
import { WallView } from "./WallView";

const BUILT: Partial<Record<View, ComponentType<ViewProps>>> = {
  strength: StrengthView,
  wall: WallView,
  plates: PlatesView,
};

export function ProgressScreen() {
  const { t } = useTranslation();
  const { view, period, lift } = useProgressSearch();
  const Body = BUILT[view];
  return (
    <ProgressFrame view={view}>
      {Body ? (
        <PastWorkouts key={view}>
          <Body period={period} lift={lift} />
        </PastWorkouts>
      ) : (
        <p className="progress-coming">{t("progress.coming")}</p>
      )}
    </ProgressFrame>
  );
}
