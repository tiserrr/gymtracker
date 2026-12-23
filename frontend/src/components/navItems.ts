// The app's places, in menu order, shared by the desktop sidebar and the phone tab bar (spec
// §2.3). Rehab joins when stage 3 ships and Agents when stage 2 ships; until then their addresses
// still work and say they are coming. Settings is not here: the sidebar shows it below these,
// and on the phone it is a button on Today.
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
