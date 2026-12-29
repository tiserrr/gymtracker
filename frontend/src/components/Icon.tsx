// The few icons the app allows (spec §2.4): the menu's places, and minus, plus, close, back,
// chevrons, search, sound, play and a tick. Drawn on a 24 grid with a 1.75 stroke in the text
// colour; a menu icon is filled when its place is selected. Icons are decoration: the button or
// link around one carries the name.
import type { ReactNode } from "react";

export const ICON_NAMES = [
  "minus",
  "plus",
  "close",
  "back",
  "chevron-right",
  "chevron-down",
  "chevron-up",
  "search",
  "sound",
  "sound-off",
  "play",
  "tick",
  "settings",
  "today",
  "plan",
  "progress",
  "exercises",
  "agents",
] as const;

export type IconName = (typeof ICON_NAMES)[number];

const solid = { fill: "currentColor", stroke: "none" } as const;

/** The outline drawing of each icon. */
const OUTLINE: Record<IconName, ReactNode> = {
  minus: <path d="M5.5 12h13" />,
  plus: <path d="M5.5 12h13M12 5.5v13" />,
  close: <path d="M6 6l12 12M18 6 6 18" />,
  back: <path d="M15 5.5 8.5 12l6.5 6.5" />,
  "chevron-right": <path d="m9 5.5 6.5 6.5L9 18.5" />,
  "chevron-down": <path d="m5 9 7 7 7-7" />,
  "chevron-up": <path d="m5 15 7-7 7 7" />,
  search: (
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="m16 16 4 4" />
    </>
  ),
  // A speaker, then two waves (sound) or a cross (no sound).
  sound: <path d="M4 9.5v5h3.5l4.5 4v-13l-4.5 4ZM15.5 9a4.25 4.25 0 0 1 0 6M18 6.5a8 8 0 0 1 0 11" />,
  "sound-off": <path d="M4 9.5v5h3.5l4.5 4v-13l-4.5 4ZM15.5 9.5l5 5M20.5 9.5l-5 5" />,
  play: <path {...solid} d="M8 5.5v13l10.5-6.5Z" />,
  tick: <path d="m5 12.5 4.5 4.5L19 7.5" />,
  // Two sliders.
  settings: (
    <>
      <path d="M4 8h8.5M17.5 8H20M4 16h2.5M11.5 16H20" />
      <circle cx="15" cy="8" r="2.5" />
      <circle cx="9" cy="16" r="2.5" />
    </>
  ),
  // A plate seen from the front.
  today: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <circle cx="12" cy="12" r="3.5" />
    </>
  ),
  // A calendar page.
  plan: (
    <>
      <rect x="4" y="5" width="16" height="15" rx="3" />
      <path d="M4 10h16M8.5 3v4M15.5 3v4" />
    </>
  ),
  // Three rising bars.
  progress: (
    <>
      <rect x="4" y="13" width="4" height="7" rx="1" />
      <rect x="10" y="9" width="4" height="11" rx="1" />
      <rect x="16" y="4" width="4" height="16" rx="1" />
    </>
  ),
  // A barbell seen from the side.
  exercises: <path d="M9 12h6M6.5 7.5v9M9 6v12M15 6v12M17.5 7.5v9M4 10.5v3M20 10.5v3" />,
  // A plug.
  agents: <path d="M9 3v5M15 3v5M12 17v4M6.5 8h11v3.5a5.5 5.5 0 0 1-11 0Z" />,
};

/** The selected form of the menu icons. */
const FILLED: Partial<Record<IconName, ReactNode>> = {
  settings: (
    <>
      <path d="M4 8h8.5M17.5 8H20M4 16h2.5M11.5 16H20" />
      <circle cx="15" cy="8" r="2.5" fill="currentColor" />
      <circle cx="9" cy="16" r="2.5" fill="currentColor" />
    </>
  ),
  today: (
    <>
      <path
        {...solid}
        fillRule="evenodd"
        d="M12 2.6a9.4 9.4 0 1 0 0 18.8 9.4 9.4 0 0 0 0-18.8Zm0 4.9a4.5 4.5 0 1 1 0 9 4.5 4.5 0 0 1 0-9Z"
      />
      <circle cx="12" cy="12" r="1.9" strokeWidth="1.7" />
    </>
  ),
  plan: (
    <>
      <path {...solid} d="M4 10h16v7a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3Z" />
      <rect x="4" y="5" width="16" height="15" rx="3" />
      <path d="M8.5 3v4M15.5 3v4" />
    </>
  ),
  progress: (
    <g fill="currentColor">
      <rect x="4" y="13" width="4" height="7" rx="1" />
      <rect x="10" y="9" width="4" height="11" rx="1" />
      <rect x="16" y="4" width="4" height="16" rx="1" />
    </g>
  ),
  // The barbell's plates drawn solid.
  exercises: (
    <>
      <path d="M9 12h6M4 10.5v3M20 10.5v3" />
      <g fill="currentColor">
        <rect x="5.5" y="6.5" width="4.25" height="11" rx="1.25" />
        <rect x="14.25" y="6.5" width="4.25" height="11" rx="1.25" />
      </g>
    </>
  ),
  agents: (
    <>
      <path d="M9 3v5M15 3v5M12 17v4" />
      <path d="M6.5 8h11v3.5a5.5 5.5 0 0 1-11 0Z" fill="currentColor" />
    </>
  ),
};

export function Icon({ name, filled = false }: { name: IconName; filled?: boolean }) {
  return (
    <svg
      className="icon"
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {(filled && FILLED[name]) || OUTLINE[name]}
    </svg>
  );
}
