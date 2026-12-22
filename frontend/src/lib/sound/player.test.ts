import { audio, installFakeAudio, rounded } from "../../test/fakeAudio";
import { canVibrate, forgetAudioForTests, play, unlock } from "./player";
import { recipe, type Voice } from "./recipes";
import { defaultSounds, saveSounds, type SoundSettings } from "./settings";

/** A phone that can vibrate (a vibrate function and a touch screen), with a spy on it. */
function phoneThatVibrates() {
  const vibrate = vi.fn(() => true);
  vi.stubGlobal("navigator", { ...navigator, vibrate });
  touchScreen(true);
  return vibrate;
}

function touchScreen(coarse: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: coarse && query === "(pointer: coarse)",
  }));
}

function choose(patch: Partial<SoundSettings>) {
  saveSounds({ ...defaultSounds(), ...patch });
}

/** Unlocks as a tap would, and lets the browser's resume finish. */
async function unlocked() {
  unlock();
  await Promise.resolve();
}

const split = (voices: Voice[]) => ({
  tones: rounded(voices.filter((v) => v.kind === "tone")),
  noises: rounded(voices.filter((v) => v.kind === "noise")),
});

beforeEach(() => {
  forgetAudioForTests();
  installFakeAudio();
});

describe("unlock", () => {
  test("makes one shared context and resumes it", async () => {
    await unlocked();
    unlock();
    await Promise.resolve();
    expect(audio()!.state).toBe("running");
    expect(audio()!.resume).toHaveBeenCalledTimes(1);
  });

  test("throws nothing when there is no AudioContext, and play stays silent", () => {
    vi.stubGlobal("AudioContext", undefined);
    expect(() => unlock()).not.toThrow();
    expect(() => play("go")).not.toThrow();
  });

  test("throws nothing when the browser refuses to resume", async () => {
    installFakeAudio("refuse");
    expect(() => unlock()).not.toThrow();
    await Promise.resolve();
    expect(audio()!.state).toBe("suspended");
    play("go");
    expect(audio()!.tones()).toEqual([]);
  });

  test("throws nothing when making the context throws", () => {
    vi.stubGlobal(
      "AudioContext",
      class {
        constructor() {
          throw new Error("too many contexts");
        }
      },
    );
    expect(() => unlock()).not.toThrow();
    expect(() => play("go", true)).not.toThrow();
  });
});

describe("play", () => {
  test("schedules the recipe of the chosen style at the chosen volume", async () => {
    choose({ style: "metal", volume: 0.5 });
    await unlocked();
    audio()!.currentTime = 12;
    play("set");
    const expected = split(recipe("metal", "set", 0.5));
    expect(rounded(audio()!.tones())).toEqual(expected.tones);
    expect(rounded(audio()!.noises())).toEqual(expected.noises);
  });

  test.each(["metal", "bells", "beeps"] as const)("plays every moment of %s", async (style) => {
    choose({ style });
    await unlocked();
    for (const moment of ["set", "tick", "go", "win"] as const) {
      audio()!.oscillators.length = 0;
      audio()!.sources.length = 0;
      play(moment);
      const expected = split(recipe(style, moment, 0.7));
      expect(rounded(audio()!.tones())).toEqual(expected.tones);
      expect(rounded(audio()!.noises())).toEqual(expected.noises);
    }
  });

  test("a tone rises in 3 ms, then falls exponentially to 0.0001", async () => {
    choose({ style: "beeps", volume: 1 });
    await unlocked();
    audio()!.currentTime = 2;
    play("tick");
    const oscillator = audio()!.oscillators[0]!;
    const gain = oscillator.output as unknown as { gain: { calls: unknown[] } };
    expect(gain.gain.calls).toEqual([
      ["set", 0.0001, 2],
      ["linear", 0.14, 2.003],
      ["exp", 0.0001, 2.06],
    ]);
    expect(oscillator.output!.output).toBe(audio()!.destination);
  });

  test("a noise burst is white noise shaped by (1 − x)³, band-passed", async () => {
    choose({ style: "metal", volume: 1 });
    vi.spyOn(Math, "random").mockReturnValue(1); // every sample at its loudest
    try {
      await unlocked();
      play("tick");
    } finally {
      vi.restoreAllMocks();
    }
    const source = audio()!.sources[0]!;
    const samples = source.buffer!.getChannelData();
    expect(samples.length).toBe(30); // 0.03 s at the fake's 1000 samples a second
    expect(samples[0]).toBeCloseTo(1, 6);
    expect(samples[15]).toBeCloseTo(0.125, 6);
    expect(samples[29]).toBeCloseTo((1 / 30) ** 3, 6);
    const filter = source.output as unknown as { type: string; output: { output: unknown } };
    expect(filter.type).toBe("bandpass");
    expect(filter.output.output).toBe(audio()!.destination);
  });

  test("volume 0 plays nothing", async () => {
    choose({ volume: 0 });
    await unlocked();
    play("win", true);
    expect(audio()!.tones()).toEqual([]);
    expect(audio()!.noises()).toEqual([]);
  });

  test("a moment switched off is silent; force (a play button) plays it anyway", async () => {
    choose({ on: { set: true, tick: false, go: true, win: true } });
    await unlocked();
    play("tick");
    expect(audio()!.tones()).toEqual([]);
    play("tick", true);
    expect(audio()!.tones()).toHaveLength(1);
  });

  test("muted is silent and does not vibrate; force plays anyway", async () => {
    const vibrate = phoneThatVibrates();
    choose({ muted: true });
    await unlocked();
    play("go");
    expect(audio()!.tones()).toEqual([]);
    expect(vibrate).not.toHaveBeenCalled();
    play("go", true);
    expect(audio()!.tones().length).toBeGreaterThan(0);
  });

  test("before any tap there is no context, so nothing plays and none is made", () => {
    play("go");
    expect(audio()).toBeUndefined();
  });

  test("a context the phone suspended plays nothing later (no replay)", async () => {
    await unlocked();
    audio()!.state = "suspended";
    play("go");
    expect(audio()!.tones()).toEqual([]);
  });

  test("inside a tap a context that is still resuming plays (the first Set done)", () => {
    vi.stubGlobal("navigator", { ...navigator, userActivation: { isActive: true } });
    unlock(); // the workout unlocks on the tap, just before the tap's own work
    expect(audio()!.state).toBe("suspended");
    play("set");
    expect(audio()!.tones().length).toBeGreaterThan(0);
  });

  test("a play button is a tap: it unlocks and plays at once", () => {
    play("set", true);
    expect(audio()!.resume).toHaveBeenCalled();
    expect(audio()!.tones().length).toBeGreaterThan(0);
  });

  test("audio that fails while scheduling throws nothing", async () => {
    await unlocked();
    audio()!.createOscillator = () => {
      throw new Error("output gone");
    };
    expect(() => play("go")).not.toThrow();
  });
});

describe("vibration", () => {
  test("set 15 ms, go 60-40-60, win 40-40-40-40-120, tick none", async () => {
    const vibrate = phoneThatVibrates();
    await unlocked();
    for (const moment of ["set", "tick", "go", "win"] as const) play(moment);
    expect(vibrate.mock.calls).toEqual([[[15]], [[60, 40, 60]], [[40, 40, 40, 40, 120]]]);
  });

  test("vibrates without sound too (before any tap, or at volume 0)", () => {
    const vibrate = phoneThatVibrates();
    choose({ volume: 0 });
    play("go");
    expect(vibrate).toHaveBeenCalledWith([60, 40, 60]);
  });

  test("the vibration switch off: no vibration", () => {
    const vibrate = phoneThatVibrates();
    choose({ vibrate: false });
    play("go");
    expect(vibrate).not.toHaveBeenCalled();
  });

  test("canVibrate: a vibrate function on a touch screen", () => {
    vi.stubGlobal("navigator", { ...navigator, vibrate: undefined });
    touchScreen(true);
    expect(canVibrate()).toBe(false); // an iPhone
    phoneThatVibrates();
    expect(canVibrate()).toBe(true); // an Android phone
    touchScreen(false);
    expect(canVibrate()).toBe(false); // a computer: its browser may have vibrate, but no motor
    vi.stubGlobal("matchMedia", undefined);
    expect(canVibrate()).toBe(false);
  });

  test("a computer does not try to vibrate", () => {
    const vibrate = vi.fn(() => true);
    vi.stubGlobal("navigator", { ...navigator, vibrate });
    touchScreen(false);
    play("go");
    expect(vibrate).not.toHaveBeenCalled();
  });
});
