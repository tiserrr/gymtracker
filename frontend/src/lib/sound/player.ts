// Plays the workout's sounds (spec §4.5), made in the browser with Web Audio from the recipes,
// and vibrates where the device can.
//
// Browsers, iOS Safari most strictly, only let a page make sound from an AudioContext created or
// resumed inside a user gesture. So the workout calls `unlock()` on its taps, and one shared
// context is reused for sounds that come from a timer (the rest's ticks and end). Before that
// first tap there is no context and sounds are skipped; vibration still works.
//
// Nothing here waits: `play` schedules nodes and returns, so a sound never delays a tap (§2.8).
import { recipe, VIBRATION, type Voice } from "./recipes";
import { type Moment, readSounds } from "./settings";

/** Silence for an exponential ramp, which cannot reach 0. */
const SILENT = 0.0001;
/** How long a tone takes to reach its gain. */
const RISE_S = 0.003;

let context: AudioContext | null = null;

/** Call from a tap: creates (once) and resumes the shared context. Throws nothing. */
export function unlock(): void {
  const AudioContextClass = window.AudioContext;
  if (!AudioContextClass) return;
  try {
    context ??= new AudioContextClass();
    if (context.state !== "running") context.resume().catch(() => undefined);
  } catch {
    context = null; // not allowed here: vibration has to do
  }
}

/**
 * Whether this device vibrates for a web app: a vibrate function and a touch screen. iPhones have
 * no vibrate function; a computer's browser may have one, but no motor.
 */
export function canVibrate(): boolean {
  return (
    typeof navigator.vibrate === "function" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(pointer: coarse)").matches
  );
}

/**
 * Plays one moment as chosen in Sounds. A moment switched off, or the mute on Rest, keeps it
 * silent, unless `force` (a play button in Sounds, which is itself a tap).
 */
export function play(moment: Moment, force = false): void {
  const settings = readSounds();
  if (!force && (settings.muted || !settings.on[moment])) return;

  const pattern = VIBRATION[moment];
  if (settings.vibrate && pattern && canVibrate()) navigator.vibrate(pattern);

  if (settings.volume <= 0) return;
  if (force) unlock();
  const audio = context;
  // A context the phone suspended (locked, a call) would play this when it wakes: a moment that
  // has passed. Only inside a tap, when the context is still resuming from that tap, may a sound
  // wait for it.
  const inTap = force || navigator.userActivation?.isActive === true;
  if (!audio || (audio.state !== "running" && !inTap)) return;
  try {
    for (const voice of recipe(settings.style, moment, settings.volume)) schedule(audio, voice);
  } catch {
    // Audio output went away (headphones unplugged, say): nothing to do.
  }
}

function schedule(audio: AudioContext, voice: Voice): void {
  const start = audio.currentTime + voice.at;
  const gain = audio.createGain();
  gain.connect(audio.destination);

  if (voice.kind === "tone") {
    const oscillator = audio.createOscillator();
    oscillator.type = voice.wave;
    oscillator.frequency.value = voice.hz;
    gain.gain.setValueAtTime(SILENT, start);
    gain.gain.linearRampToValueAtTime(voice.gain, start + RISE_S);
    gain.gain.exponentialRampToValueAtTime(SILENT, start + voice.length);
    oscillator.connect(gain);
    oscillator.start(start);
    oscillator.stop(start + voice.length);
    return;
  }

  const frames = Math.round(voice.length * audio.sampleRate);
  const buffer = audio.createBuffer(1, frames, audio.sampleRate);
  const samples = buffer.getChannelData(0);
  for (let i = 0; i < frames; i++) {
    samples[i] = (Math.random() * 2 - 1) * (1 - i / frames) ** 3;
  }
  const source = audio.createBufferSource();
  source.buffer = buffer;
  const filter = audio.createBiquadFilter();
  filter.type = "bandpass";
  filter.frequency.value = voice.hz;
  gain.gain.value = voice.gain;
  source.connect(filter).connect(gain);
  source.start(start);
}

/** Tests only: forget the shared context. */
export function forgetAudioForTests(): void {
  context = null;
}
