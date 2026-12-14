import { playTone, resetSoundForTests, unlockSound } from "./restSound";

class FakeAudioContext {
  static created = 0;
  static last: FakeAudioContext | null = null;
  state: "suspended" | "running" = "suspended";
  currentTime = 0;
  destination = {};
  started = 0;
  constructor() {
    FakeAudioContext.created += 1;
    FakeAudioContext.last = this;
  }
  resume = vi.fn(async () => {
    this.state = "running";
  });
  createOscillator() {
    return {
      frequency: { value: 0 },
      connect: (node: unknown) => node,
      start: () => {
        this.started += 1;
      },
      stop: () => {},
    };
  }
  createGain() {
    return {
      gain: { setValueAtTime: () => {}, exponentialRampToValueAtTime: () => {} },
      connect: (node: unknown) => node,
    };
  }
}

beforeEach(() => {
  resetSoundForTests();
  FakeAudioContext.created = 0;
  vi.stubGlobal("AudioContext", FakeAudioContext);
});

test("a tap unlocks one shared context, and the tone at zero reuses it", async () => {
  unlockSound();
  unlockSound();
  expect(FakeAudioContext.created).toBe(1);
  await Promise.resolve();

  playTone();
  expect(FakeAudioContext.created).toBe(1);
  expect(FakeAudioContext.last?.state).toBe("running");
  expect(FakeAudioContext.last?.started).toBe(1);
});

test("without an unlocked (running) context the tone stays silent instead of failing", () => {
  class NeverRunning extends FakeAudioContext {
    resume = vi.fn(async () => {});
  }
  vi.stubGlobal("AudioContext", NeverRunning);
  expect(() => playTone()).not.toThrow();
});
