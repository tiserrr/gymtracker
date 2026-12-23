import { useQuery } from "@tanstack/react-query";

import { meQuery } from "../../api/queries";
import type { Units } from "../../lib/units";

export function useUnits(): Units {
  return useQuery(meQuery).data?.settings.units === "lb" ? "lb" : "kg";
}
