// What an agent may be allowed to do, for the page that asks (Connect) and the sheet that takes it
// away again (Agents).
import type { TFunction } from "i18next";

const READING = "history:read";
/** What can be offered here, and its words in the catalogue. */
export const PERMISSIONS = {
  [READING]: "read",
  "plans:write": "edit",
  "workouts:write": "log",
} as const;
export type Permission = keyof typeof PERMISSIONS;

/** One without words here could not be explained, so it is neither shown nor granted. */
export const withWords = (scopes: string[]) =>
  scopes.filter((scope): scope is Permission => scope in PERMISSIONS);

/**
 * What is on once `permission` is turned. Changing and logging need reading (spec §8.1), so the
 * switches move together. Only what is in `offered` can be on.
 */
export function turned(offered: Permission[], on: Permission[], permission: Permission, to: boolean) {
  return offered.filter((other) => {
    if (to) return other === permission || other === READING || on.includes(other);
    return permission !== READING && other !== permission && on.includes(other);
  });
}

/** What the permission lets an agent do, and with reading off, that the others need it. */
export function permissionHint(
  t: TFunction,
  permission: Permission,
  { offered, on, pain }: { offered: Permission[]; on: Permission[]; pain: boolean },
): string {
  if (permission !== READING) return t(`connect.${PERMISSIONS[permission]}.hint`);
  const what = t(pain ? "connect.read.hint_with_pain" : "connect.read.hint");
  const needReading = offered.filter((other) => other !== READING);
  if (needReading.length === 0 || on.includes(READING)) return what;
  const needed =
    needReading.length === 1
      ? t("connect.needed_by_one", { permission: t(`connect.${PERMISSIONS[needReading[0]!]}.label`) })
      : t("connect.needed_by_both");
  return `${what} ${needed}`;
}
