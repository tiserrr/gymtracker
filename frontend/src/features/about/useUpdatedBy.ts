// For the ways into About you: the line that says an agent wrote something the person has not seen.
import { useQuery } from "@tanstack/react-query";

import { aboutQuery } from "../../api/about";
import { providersQuery } from "../../api/queries";
import { useReader } from "../agents/parts";
import { updatedBy } from "./words";

export function useUpdatedBy(): { on: boolean; said: string | null } {
  const on = useQuery(providersQuery).data?.agents === true;
  const about = useQuery({ ...aboutQuery, enabled: on }).data;
  const reader = useReader();
  return { on, said: about ? updatedBy(about.answers, reader) : null };
}
