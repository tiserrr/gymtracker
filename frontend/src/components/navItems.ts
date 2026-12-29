// The app's places, in menu order, shared by the desktop sidebar and the phone tab bar (spec
// §2.3). Rehab joins when stage 3 ships; until then its address still works and says it is coming.
// Agents and Settings are not here: the sidebar shows them below these, and on the phone Settings
// is a button on Today and Agents a row in Settings.
import type { ParseKeys } from "i18next";

import type { IconName } from "./Icon";

export interface NavItem {
  to: "/" | "/plan" | "/progress" | "/exercises";
  label: ParseKeys;
  icon: IconName;
  /** Another address that belongs to this place without starting with `to`. */
  also?: string;
}

export const NAV_ITEMS: readonly NavItem[] = [
  { to: "/", label: "nav.today", icon: "today" },
  { to: "/plan", label: "nav.plan", icon: "plan", also: "/plans" },
  { to: "/progress", label: "nav.progress", icon: "progress" },
  { to: "/exercises", label: "nav.exercises", icon: "exercises" },
];
