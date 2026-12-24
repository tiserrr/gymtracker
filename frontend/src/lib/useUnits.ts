// The units weights are said in: the account's, kilograms until it is known.
import { useQuery } from "@tanstack/react-query";

import { meQuery } from "../api/queries";
import type { Units } from "./units";

export function useUnits(): Units {
  return useQuery(meQuery).data?.settings.units === "lb" ? "lb" : "kg";
}
