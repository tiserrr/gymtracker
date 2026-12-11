// The app's sections, in navigation order. The phone bar shows the first four that are marked
// `phone`; the desktop sidebar shows them all (spec §10, Task 14).
import type { ParseKeys } from "i18next";

export interface NavItem {
  to: "/" | "/plan" | "/progress" | "/exercises" | "/rehab" | "/agents";
  label: ParseKeys;
  phone: boolean;
}

export const NAV_ITEMS: readonly NavItem[] = [
  { to: "/", label: "nav.today", phone: true },
  { to: "/plan", label: "nav.plan", phone: true },
  { to: "/progress", label: "nav.progress", phone: true },
  { to: "/exercises", label: "nav.exercises", phone: false },
  { to: "/rehab", label: "nav.rehab", phone: true },
  { to: "/agents", label: "nav.agents", phone: false },
];
