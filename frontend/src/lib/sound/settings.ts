// The sound choices (spec §4.5). They belong to the device, not the account: a phone at the gym
// and a laptop at home can sound different. Kept in localStorage under one key; anything stored
// there that does not read as a whole, valid set of choices gives the defaults.

export const MOMENTS = ["set", "tick", "go", "win"] as const;
/** Set done; each of the last 3 seconds of a rest; rest over; plate won or workout done. */
export type Moment = (typeof MOMENTS)[number];

export const STYLES = ["metal", "bells", "beeps"] as const;
/** Gym metal, soft bells, clean beeps. */
export type Style = (typeof STYLES)[number];

export interface SoundSettings {
  style: Style;
  /** 0 to 1. */
  volume: number;
  on: Record<Moment, boolean>;
  /** The switch on Rest: silences every sound and vibration. */
  muted: boolean;
  /** Only does something where the device can vibrate (`canVibrate`). */
  vibrate: boolean;
}

const KEY = "gt.sounds";
/** Before Sounds existed the Rest screen kept its mute here ("1" muted). */
const OLD_MUTE_KEY = "gt.rest-sound-off";

export function defaultSounds(): SoundSettings {
  return {
    style: "metal",
    volume: 0.7,
    on: { set: true, tick: true, go: true, win: true },
    muted: false,
    vibrate: true,
  };
}

export function readSounds(): SoundSettings {
  try {
    const stored = localStorage.getItem(KEY);
    if (stored !== null) return parse(stored) ?? defaultSounds();
    const oldMute = localStorage.getItem(OLD_MUTE_KEY);
    if (oldMute === null) return defaultSounds();
    // Read the old mute once: from now on the new key holds it.
    const settings = { ...defaultSounds(), muted: oldMute === "1" };
    saveSounds(settings);
    localStorage.removeItem(OLD_MUTE_KEY);
    return settings;
  } catch {
    return defaultSounds(); // storage switched off (some private modes)
  }
}

export function saveSounds(settings: SoundSettings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(settings));
  } catch {
    // Storage full or switched off: the choice lasts until the page closes.
  }
}

/** The stored text as settings, or null if any part of it is missing or wrong. */
function parse(text: string): SoundSettings | null {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(data) || !isRecord(data.on)) return null;
  const { style, volume, on, muted, vibrate } = data;
  if (!STYLES.includes(style as Style)) return null;
  if (typeof volume !== "number" || !(volume >= 0 && volume <= 1)) return null;
  if (!MOMENTS.every((moment) => typeof on[moment] === "boolean")) return null;
  if (typeof muted !== "boolean" || typeof vibrate !== "boolean") return null;
  return {
    style: style as Style,
    volume,
    on: { set: on.set as boolean, tick: on.tick as boolean, go: on.go as boolean, win: on.win as boolean },
    muted,
    vibrate,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
