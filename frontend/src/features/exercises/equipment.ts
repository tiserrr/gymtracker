// Equipment names. The library stores plain English values ("body only", "e-z curl bar"); the
// words shown come from the catalogue (exercises.equipment_names). A value the catalogue does
// not know yet (a new import) is shown as stored rather than hidden.
import i18next, { type TFunction } from "i18next";

import type en from "../../i18n/en.json";

type EquipmentKey = keyof typeof en.exercises.equipment_names;

/** "e-z curl bar" -> "e_z_curl_bar", the value's key in the catalogue. */
const keyOf = (value: string) => value.toLowerCase().replace(/[^a-z]+/g, "_") as EquipmentKey;

export function equipmentName(t: TFunction, value: string): string {
  const key = keyOf(value);
  return i18next.exists(`exercises.equipment_names.${key}`)
    ? t(`exercises.equipment_names.${key}`)
    : value;
}
