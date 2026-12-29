// The rest countdown and its sounds (spec §4.5). It counts against the absolute `restEndsAt` (a
// timestamp), never by decrementing, so a phone that backgrounds the page or sleeps still shows
// the right time when it comes back, and the rest is over at the same moment either way.
//
// Sounds: a tick as the clock reaches 3, 2 and 1, then "go" at zero, each once per rest. A moment
// that passed while the phone slept is not replayed: a tick more than 0.4 s late and an end more
// than 2 s late stay silent, though the rest still ends. `onElapsed` runs once per rest.
import { useEffect, useRef, useState } from "react";

import { play } from "../../lib/sound/player";

/** The ticks, in seconds before the end. */
const TICKS_S = [3, 2, 1];
export const TICK_LATE_MS = 400;
export const END_LATE_MS = 2000;

/** Seconds of rest left (rounded up); 0 when not resting. */
export function useRestTimer(restEndsAt: number | null, onElapsed: () => void): number {
  const [read, setRead] = useState(() => ({ restEndsAt, now: Date.now() }));
  // A new rest is read before it is drawn: one that a skip starts can have begun a while ago.
  if (read.restEndsAt !== restEndsAt) setRead(() => ({ restEndsAt, now: Date.now() }));
  const onElapsedRef = useRef(onElapsed);
  // The moments already dealt with, for this rest only. A ref, so they survive the effect running
  // twice (React's strict mode) and are never played twice.
  const done = useRef({ restEndsAt, moments: new Set<number>() });

  useEffect(() => {
    onElapsedRef.current = onElapsed;
  });

  useEffect(() => {
    if (restEndsAt === null) return;
    if (done.current.restEndsAt !== restEndsAt) done.current = { restEndsAt, moments: new Set() };
    const { moments } = done.current;

    /** True the first time `at` has passed; then the caller plays it, if not too late. */
    const due = (at: number, current: number) => {
      if (current < at || moments.has(at)) return false;
      moments.add(at);
      return true;
    };

    const check = () => {
      const current = Date.now();
      setRead({ restEndsAt, now: current });
      for (const tickS of TICKS_S) {
        const at = restEndsAt - tickS * 1000;
        if (due(at, current) && current - at <= TICK_LATE_MS) play("tick");
      }
      if (due(restEndsAt, current)) {
        if (current - restEndsAt <= END_LATE_MS) play("go");
        onElapsedRef.current();
      }
    };

    // Wake at each whole second left, when the clock changes and a tick may be due.
    let timer: number | undefined;
    const run = () => {
      check();
      const left = restEndsAt - Date.now();
      if (left > 0) timer = window.setTimeout(run, left % 1000 || 1000);
    };
    run();
    document.addEventListener("visibilitychange", check);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [restEndsAt]);

  if (restEndsAt === null) return 0;
  return Math.max(0, Math.ceil((restEndsAt - read.now) / 1000));
}
