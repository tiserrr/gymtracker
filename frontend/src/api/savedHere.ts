// Whether what Today shows came from this phone because there was no signal (spec redesign §3,
// "Offline, saved here"). Each answer says where it came from when it is asked for, under its own
// query key, so only the answers on screen count and a fresh one takes the line away.
// `navigator.onLine` cannot tell this: it says "online" on a network that reaches nothing. Kept in
// the query cache, so signing out clears it.
import { hashKey, type QueryKey, useQueries } from "@tanstack/react-query";

import { getQueryClient } from "./client";

const query = (asked: QueryKey) => ({
  queryKey: ["saved-here", hashKey(asked)],
  queryFn: () => false,
  enabled: false,
});

export function noteSource(asked: QueryKey, fromPhone: boolean): void {
  getQueryClient().setQueryData(query(asked).queryKey, fromPhone);
}

/** Whether the last answer under this key came from this phone. */
export const cameFromPhone = (asked: QueryKey): boolean =>
  getQueryClient().getQueryData<boolean>(query(asked).queryKey) === true;

/** `onScreen`: the keys of the answers shown now; one without an answer is passed as nothing. */
export function useSavedHere(...onScreen: (QueryKey | undefined)[]): boolean {
  const queries = onScreen.filter((key) => key !== undefined).map(query);
  return useQueries({ queries }).some((source) => source.data);
}
