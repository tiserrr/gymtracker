import { act, renderHook } from "@testing-library/react";
import { useEffect } from "react";

import { forgetAudioForTests, unlock } from "../../lib/sound/player";
import { defaultSounds, saveSounds } from "../../lib/sound/settings";
import { audio, installFakeAudio } from "../../test/fakeAudio";
import { useRestTimer } from "./useRestTimer";

// Gym metal (the default): a tick is a 900 Hz tone, the end ("go") rings from 620 Hz.
const HEARD: Record<number, string> = { 900: "tick", 620: "go" };

/** The moments heard so far, in order. */
function heard(): string[] {
  return audio()!
    .tones()
    .map((tone) => HEARD[tone.hz])
    .filter((moment) => moment !== undefined);
}

const T0 = Date.UTC(2026, 11, 9, 18, 0, 0);

/** A rest that ends `restS` seconds from T0, with the hook mounted at T0. */
function rest(restS: number) {
  const onElapsed = vi.fn();
  const hook = renderHook(({ endsAt }) => useRestTimer(endsAt, onElapsed), {
    initialProps: { endsAt: T0 + restS * 1000 as number | null },
  });
  return { ...hook, onElapsed };
}

/** Lets the clock run to `s` seconds after T0, firing timers on the way. */
const runTo = (s: number) => act(() => vi.advanceTimersByTime(T0 + s * 1000 - Date.now()));

/** The phone slept: the clock jumps to `s` without any timer firing, then the page is shown. */
function wakeAt(s: number) {
  vi.setSystemTime(T0 + s * 1000);
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

beforeEach(async () => {
  vi.useFakeTimers({ now: T0 });
  forgetAudioForTests();
  installFakeAudio();
  unlock(); // the first tap of the workout
  await Promise.resolve();
});

afterEach(() => {
  vi.useRealTimers();
});

test("counts down in whole seconds, rounded up", () => {
  const { result } = rest(90);
  expect(result.current).toBe(90);
  runTo(0.5);
  expect(result.current).toBe(90);
  runTo(1);
  expect(result.current).toBe(89);
  runTo(89.5);
  expect(result.current).toBe(1);
});

test("ticks once each at 3, 2 and 1 seconds left, then the end once, then onElapsed once", () => {
  const { onElapsed, result } = rest(10);
  runTo(6.9);
  expect(heard()).toEqual([]);
  runTo(7);
  expect(heard()).toEqual(["tick"]);
  runTo(8);
  runTo(9);
  expect(heard()).toEqual(["tick", "tick", "tick"]);
  expect(onElapsed).not.toHaveBeenCalled();
  runTo(10);
  expect(heard()).toEqual(["tick", "tick", "tick", "go"]);
  expect(onElapsed).toHaveBeenCalledTimes(1);
  expect(result.current).toBe(0);
  runTo(30);
  expect(heard()).toEqual(["tick", "tick", "tick", "go"]);
  expect(onElapsed).toHaveBeenCalledTimes(1);
});

test("+30 sec inside the last 3 s plays the ticks again later, not twice now", () => {
  const { rerender, onElapsed } = rest(10);
  runTo(7.5);
  expect(heard()).toEqual(["tick"]);
  rerender({ endsAt: T0 + 40_000 });
  expect(heard()).toEqual(["tick"]);
  runTo(36.9);
  expect(heard()).toEqual(["tick"]);
  runTo(40);
  expect(heard()).toEqual(["tick", "tick", "tick", "tick", "go"]);
  expect(onElapsed).toHaveBeenCalledTimes(1);
});

test("skip rest plays nothing and does not end the rest again", () => {
  const { rerender, onElapsed, result } = rest(10);
  runTo(8.5);
  expect(heard()).toEqual(["tick", "tick"]);
  rerender({ endsAt: null });
  expect(result.current).toBe(0);
  runTo(20);
  expect(heard()).toEqual(["tick", "tick"]);
  expect(onElapsed).not.toHaveBeenCalled();
});

test("waking 0.5 s late for a tick is silent; the next ticks still play", () => {
  rest(10);
  runTo(6.9);
  wakeAt(7.5);
  expect(heard()).toEqual([]);
  runTo(10);
  expect(heard()).toEqual(["tick", "tick", "go"]);
});

test("a tick 0.4 s late still plays", () => {
  rest(10);
  runTo(6.9);
  wakeAt(7.4);
  expect(heard()).toEqual(["tick"]);
});

test("waking 2.5 s late for the end is silent and still ends the rest", () => {
  const { onElapsed, result } = rest(10);
  runTo(9.5);
  expect(heard()).toEqual(["tick", "tick", "tick"]);
  wakeAt(12.5);
  expect(heard()).toEqual(["tick", "tick", "tick"]);
  expect(onElapsed).toHaveBeenCalledTimes(1);
  expect(result.current).toBe(0);
});

test("waking 2 s late for the end still plays it", () => {
  const { onElapsed } = rest(10);
  runTo(9.5);
  wakeAt(12);
  expect(heard()).toEqual(["tick", "tick", "tick", "go"]);
  expect(onElapsed).toHaveBeenCalledTimes(1);
});

test("a rest left open overnight stays silent on waking, and ends", () => {
  const { onElapsed } = rest(90);
  runTo(10);
  wakeAt(10 * 60 * 60);
  expect(heard()).toEqual([]);
  expect(onElapsed).toHaveBeenCalledTimes(1);
});

test("a rest of 2 s ticks at 2 and 1, then ends", () => {
  const { onElapsed } = rest(2);
  runTo(2);
  expect(heard()).toEqual(["tick", "tick", "go"]);
  expect(onElapsed).toHaveBeenCalledTimes(1);
});

test("muted: the rest is silent and still ends", () => {
  saveSounds({ ...defaultSounds(), muted: true });
  const { onElapsed } = rest(10);
  runTo(10);
  expect(heard()).toEqual([]);
  expect(onElapsed).toHaveBeenCalledTimes(1);
});

test("not resting: 0, and nothing plays", () => {
  const onElapsed = vi.fn();
  const { result } = renderHook(() => useRestTimer(null, onElapsed));
  expect(result.current).toBe(0);
  runTo(20);
  expect(heard()).toEqual([]);
  expect(onElapsed).not.toHaveBeenCalled();
});

test("unmounting stops the timer", () => {
  const { unmount, onElapsed } = rest(10);
  unmount();
  runTo(20);
  expect(heard()).toEqual([]);
  expect(onElapsed).not.toHaveBeenCalled();
});

test("a rest that began a while ago shows its real time left from the first drawing", () => {
  const drawn: number[] = [];
  const { rerender } = renderHook(
    ({ endsAt }) => {
      const left = useRestTimer(endsAt, () => {});
      useEffect(() => void drawn.push(left));
    },
    { initialProps: { endsAt: null as number | null } },
  );
  vi.setSystemTime(T0 + 40_000); // skipped 40 s after the set this rest is counted from
  drawn.length = 0;
  rerender({ endsAt: T0 + 60_000 });
  expect(drawn[0]).toBe(20);
});
