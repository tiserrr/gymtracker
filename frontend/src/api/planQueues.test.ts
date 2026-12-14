import { QueryClient } from "@tanstack/react-query";

import { forgetPlanQueues, planQueue } from "./planQueues";

test("one queue per client and plan, forgotten on sign-out", () => {
  const client = new QueryClient();
  const first = planQueue(client, "plan-1", () => ({ n: 1 }));
  expect(planQueue(client, "plan-1", () => ({ n: 2 }))).toBe(first);
  expect(planQueue(client, "plan-2", () => ({ n: 3 }))).not.toBe(first);
  expect(planQueue(new QueryClient(), "plan-1", () => ({ n: 4 }))).not.toBe(first);
  forgetPlanQueues(client);
  expect(planQueue(client, "plan-1", () => ({ n: 5 }))).toEqual({ n: 5 });
});
