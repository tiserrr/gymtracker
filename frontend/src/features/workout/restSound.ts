// The short tone at the end of a rest.
//
// iOS Safari only lets a page make sound from an AudioContext that was created or resumed inside
// a user gesture (a tap). The rest ends on a timer, not a tap, so one shared context is unlocked
// on the taps that start, extend or skip a rest ("Set done", "+30 sec", "Skip rest") and reused
// when the countdown reaches zero. Where sound is still not allowed, the tone is just skipped.

let context: AudioContext | null = null;

function audioContextClass(): typeof AudioContext | undefined {
  return window.AudioContext;
}

/** Call from a tap handler: creates (once) and resumes the shared context. */
export function unlockSound(): void {
  const AudioContextClass = audioContextClass();
  if (!AudioContextClass) return;
  try {
    context ??= new AudioContextClass();
    if (context.state === "suspended") void context.resume();
  } catch {
    context = null; // not allowed here: the vibration has to do
  }
}

/** A soft 880 Hz beep of a third of a second, on the unlocked context if there is one. */
export function playTone(): void {
  if (!context) unlockSound();
  const audio = context;
  if (!audio || audio.state !== "running") return;
  try {
    const oscillator = audio.createOscillator();
    const gain = audio.createGain();
    oscillator.frequency.value = 880;
    gain.gain.setValueAtTime(0.15, audio.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.35);
    oscillator.connect(gain).connect(audio.destination);
    oscillator.start();
    oscillator.stop(audio.currentTime + 0.35);
  } catch {
    // Audio output went away (headphones unplugged, say): nothing to do.
  }
}

/** Tests only: forget the shared context. */
export function resetSoundForTests(): void {
  context = null;
}
