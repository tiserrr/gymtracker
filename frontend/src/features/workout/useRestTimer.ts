// The rest countdown. It counts against the absolute `restEndsAt` (a timestamp), never by
// decrementing, so a phone that backgrounds the page or sleeps still shows the right time when it
// comes back, and the rest is over at the same moment either way.
//
// At zero: a short vibration and, unless muted, a short tone (where the device allows; a web app
// cannot alert reliably with the phone locked, spec §9.3), then `onElapsed`, once per rest.
import { useEffect, useRef, useState } from "react";

import { playTone } from "./restSound";

const TICK_MS = 250;

/** Seconds of rest left (rounded up), or null when not resting. */
export function useRestTimer(
  restEndsAt: number | undefined,
  onElapsed: () => void,
  muted: boolean,
): number | null {
  const [now, setNow] = useState(() => Date.now());
  const elapsedFor = useRef<number | undefined>(undefined);
  const onElapsedRef = useRef(onElapsed);
  const mutedRef = useRef(muted);

  useEffect(() => {
    onElapsedRef.current = onElapsed;
    mutedRef.current = muted;
  });

  useEffect(() => {
    if (restEndsAt === undefined) return;
    const tick = () => {
      const current = Date.now();
      setNow(current);
      if (current >= restEndsAt && elapsedFor.current !== restEndsAt) {
        elapsedFor.current = restEndsAt;
        navigator.vibrate?.(200);
        if (!mutedRef.current) playTone();
        onElapsedRef.current();
      }
    };
    tick();
    const interval = window.setInterval(tick, TICK_MS);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [restEndsAt]);

  if (restEndsAt === undefined) return null;
  return Math.max(0, Math.ceil((restEndsAt - now) / 1000));
}
