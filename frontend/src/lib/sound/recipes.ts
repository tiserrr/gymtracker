// What each sound is made of (spec §4.5, numbers in build plan 2 Task 7). The owner chose these
// by ear, so every number here is exactly the one heard. Only data: `player.ts` turns a recipe
// into Web Audio nodes.
//
// A recipe is a list of voices, each starting `at` seconds after the moment:
// - a tone: an oscillator whose gain rises in 3 ms, then falls exponentially to silence;
// - a noise burst: white noise shaped by (1 − x)³ and band-passed around `hz`, the "clank".
import type { Moment, Style } from "./settings";

export interface Tone {
  kind: "tone";
  at: number;
  hz: number;
  /** Seconds. */
  length: number;
  gain: number;
  wave: OscillatorType;
}

export interface Noise {
  kind: "noise";
  at: number;
  /** Seconds. */
  length: number;
  gain: number;
  /** The centre of the band-pass filter. */
  hz: number;
}

export type Voice = Tone | Noise;

export function tone(
  at: number,
  hz: number,
  length: number,
  gain: number,
  wave: OscillatorType = "sine",
): Tone {
  return { kind: "tone", at, hz, length, gain, wave };
}

export function noise(at: number, length: number, gain: number, hz: number): Noise {
  return { kind: "noise", at, length, gain, hz };
}

/** The partials of struck metal, each shorter and quieter than the one before. */
const METAL_PARTIALS = [1, 2.76, 5.4, 8.93];

/** A struck iron plate: four partials of `f`, lasting `d` seconds at gain `g`. */
export function metal(at: number, f: number, d: number, g: number): Tone[] {
  return METAL_PARTIALS.map((ratio, i) => tone(at, f * ratio, d / (1 + 0.6 * i), g / (1 + 1.3 * i)));
}

/** A small bell: the note and, shorter and softer, its octave. */
export function bell(at: number, f: number, d: number, g: number): Tone[] {
  return [tone(at, f, d, g), tone(at, 2 * f, 0.6 * d, 0.3 * g)];
}

const beep = (at: number, hz: number, length: number, gain: number) =>
  tone(at, hz, length, gain, "triangle");

const RECIPES: Record<Style, Record<Moment, Voice[]>> = {
  metal: {
    set: [noise(0, 0.06, 0.9, 1800), ...metal(0, 310, 0.16, 0.2)],
    tick: [noise(0, 0.03, 0.5, 3200), tone(0, 900, 0.05, 0.1)],
    go: [noise(0, 0.04, 0.5, 2600), ...metal(0, 620, 0.7, 0.24)],
    win: [...metal(0, 440, 1.5, 0.22), ...metal(0.14, 587, 1.6, 0.2), ...metal(0.28, 880, 1.9, 0.18)],
  },
  bells: {
    set: bell(0, 523, 0.35, 0.2),
    tick: bell(0, 784, 0.12, 0.12),
    go: [...bell(0, 659, 0.7, 0.2), ...bell(0.13, 880, 0.8, 0.18)],
    win: [
      ...bell(0, 523, 1.1, 0.18),
      ...bell(0.12, 659, 1.1, 0.18),
      ...bell(0.24, 784, 1.1, 0.18),
      ...bell(0.36, 1047, 1.1, 0.18),
    ],
  },
  beeps: {
    set: [beep(0, 660, 0.09, 0.18)],
    tick: [beep(0, 880, 0.06, 0.14)],
    go: [beep(0, 1175, 0.28, 0.22)],
    win: [beep(0, 880, 0.18, 0.2), beep(0.11, 1109, 0.18, 0.2), beep(0.22, 1319, 0.18, 0.2)],
  },
};

/** The voices of one moment in one style, every gain times `volume` (0 to 1). */
export function recipe(style: Style, moment: Moment, volume: number): Voice[] {
  return RECIPES[style][moment].map((voice) => ({ ...voice, gain: voice.gain * volume }));
}

/** Vibration patterns in milliseconds (on, off, on...); a tick does not vibrate. */
export const VIBRATION: Record<Moment, number[] | null> = {
  set: [15],
  tick: null,
  go: [60, 40, 60],
  win: [40, 40, 40, 40, 120],
};
