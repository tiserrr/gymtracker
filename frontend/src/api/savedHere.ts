// Whether what Today shows came from this phone because there was no signal (spec redesign §3,
// "Offline, saved here"). Each of its two answers says where it came from when it is asked for,
// so the line goes with the first fresh answer. `navigator.onLine` cannot tell this: it says
// "online" on a network that reaches nothing. Kept in the query cache, so signing out clears it.
import { useQuery } from "@tanstack/react-query";

import { getQueryClient } from "./client";

type Source = "today" | "board";

const query = (source: Source) => ({
  queryKey: ["saved-here", source],
  queryFn: () => false,
  enabled: false,
});

export function noteSource(source: Source, fromPhone: boolean): void {
  getQueryClient().setQueryData(query(source).queryKey, fromPhone);
}

export function useSavedHere(): boolean {
  const today = useQuery(query("today")).data;
  const board = useQuery(query("board")).data;
  return Boolean(today || board);
}
