// What can be done to a whole exercise or superset from its sheet or column: remove, copy, swap,
// make a superset and split one. Each is one revision with an Undo note, and `on` tells the
// screen which item to go on with.
import { useTranslation } from "react-i18next";

import { capitalised } from "../today/workoutList";
import { itemName } from "./format";
import {
  copyItem,
  findItem,
  leftOutOfPair,
  newId,
  pairAsSuperset,
  type PlanItem,
  removeEntity,
  splitGroup,
  swapExercise,
  type Workout,
} from "./ops";
import { usePlan } from "./planContext";
import { usePlanNotes } from "./planNotes";
import { neighbourOf } from "./weekFocus";

export interface ItemActions {
  remove: (itemId: string) => void;
  copyTo: (itemId: string, workout: Workout) => void;
  /** `holderId`: an exercise item or a superset member. */
  swap: (itemId: string, holderId: string, slug: string, name: string) => void;
  pair: (itemId: string) => void;
  split: (group: PlanItem) => void;
}

export function useItemActions(on: {
  /** Removed: the row to go on to, or null and the workout it was in. */
  removed: (next: string | null, workoutId: string) => void;
  paired: (groupId: string, itemId: string) => void;
  split: (firstId: string) => void;
}): ItemActions {
  const { t, i18n } = useTranslation();
  const { plan, nameOf } = usePlan();
  const { withUndo } = usePlanNotes();
  return {
    remove: (itemId) => {
      const place = findItem(plan.document, itemId);
      if (!place) return;
      const next = neighbourOf(plan.document, itemId);
      const name = itemName(t, place.item, nameOf);
      withUndo(() => [removeEntity(itemId)], t("plan.removed", { name }), itemId);
      on.removed(next, place.workout.id);
    },
    copyTo: (itemId, workout) => {
      // Chosen once, so a retry after a 409 makes the same copy rather than a second one.
      const copyId = newId();
      withUndo(
        (doc) => copyItem(doc, itemId, { workoutId: workout.id }, copyId),
        t("plan.copied", { workout: workout.name }),
        itemId,
      );
    },
    swap: (itemId, holderId, slug, name) =>
      withUndo((doc) => swapExercise(doc, holderId, slug), t("plan.swapped", { name }), itemId),
    pair: (itemId) => {
      const ids = { group: newId(), members: [newId(), newId()] as [string, string] };
      const left = leftOutOfPair(plan.document, itemId).map((part) => t(`plan.left_out.${part}`));
      const list = new Intl.ListFormat(i18n.language).format(left);
      withUndo(
        (doc) => pairAsSuperset(doc, itemId, ids),
        left.length > 0 ? t("plan.paired_without", { list: capitalised(list) }) : t("plan.paired"),
        itemId,
      );
      on.paired(ids.group, itemId);
    },
    split: (group) => {
      if (group.type !== "group") return;
      const ids = group.members.map(() => newId());
      withUndo((doc) => splitGroup(doc, group.id, ids), t("plan.was_split"), group.id);
      on.split(ids[0]!);
    },
  };
}

