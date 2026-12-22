// The user's calendar date, kept current while the app stays open: an installed app is often
// opened again the next morning without loading, and yesterday's workout is not today's then.
import { useSyncExternalStore } from "react";

import { userDate } from "../../offline/today";

const CHECK_MS = 60_000;

function subscribe(check: () => void): () => void {
  const timer = window.setInterval(check, CHECK_MS);
  document.addEventListener("visibilitychange", check);
  return () => {
    window.clearInterval(timer);
    document.removeEventListener("visibilitychange", check);
  };
}

export function useUserDate(): string {
  return useSyncExternalStore(subscribe, () => userDate());
}
