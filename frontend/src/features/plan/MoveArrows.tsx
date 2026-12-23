// The two arrows of a row (spec §7): one place up or down in its workout, never into another day.
import { useTranslation } from "react-i18next";

import { IconButton } from "../../components/Button";
import { rowName } from "./format";
import { moveItem, type PlanItem } from "./ops";
import { usePlan } from "./planContext";

export function MoveArrows({
  item,
  onMove,
}: {
  item: PlanItem;
  onMove: (id: string, direction: -1 | 1) => void;
}) {
  const { t } = useTranslation();
  const { plan, nameOf } = usePlan();
  const name = rowName(t, item, nameOf);
  return (
    <span className="move-arrows">
      {([-1, 1] as const).map((direction) => (
        <IconButton
          key={direction}
          icon={direction === -1 ? "chevron-up" : "chevron-down"}
          label={t(direction === -1 ? "plan.move_up" : "plan.move_down", { name })}
          data-move={direction}
          disabled={moveItem(plan.document, item.id, direction).length === 0}
          onClick={() => onMove(item.id, direction)}
        />
      ))}
    </span>
  );
}
