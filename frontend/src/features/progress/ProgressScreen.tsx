// /progress: the frame and the view the address asks for.
import type { ComponentType } from "react";

import { CompareView } from "./CompareView";
import { PastWorkouts } from "./PastWorkoutSheet";
import { PlatesView } from "./PlatesView";
import { ProgressFrame } from "./ProgressFrame";
import { RecordsView } from "./RecordsView";
import { useProgressSearch, type View, type ViewProps } from "./search";
import { StrengthView } from "./StrengthView";
import { TimeView } from "./TimeView";
import { WallView } from "./WallView";

const BUILT: Record<View, ComponentType<ViewProps>> = {
  strength: StrengthView,
  wall: WallView,
  plates: PlatesView,
  compare: CompareView,
  time: TimeView,
  records: RecordsView,
};

export function ProgressScreen() {
  const { view, period, lift } = useProgressSearch();
  const Body = BUILT[view];
  return (
    <ProgressFrame view={view}>
      <PastWorkouts key={view}>
        <Body period={period} lift={lift} />
      </PastWorkouts>
    </ProgressFrame>
  );
}
