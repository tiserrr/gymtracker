import { QueryClient } from "@tanstack/react-query";

import { forgetPlanQueues, planQueue } from "./planQueues";

test("one queue per client and plan, forgotten on sign-out", () => {
  const forget = vi.fn();
  const queue = (n: number) => ({ n, forget });
  const client = new QueryClient();
  const first = planQueue(client, "plan-1", () => queue(1));
  expect(planQueue(client, "plan-1", () => queue(2))).toBe(first);
  expect(planQueue(client, "plan-2", () => queue(3))).not.toBe(first);
  expect(planQueue(new QueryClient(), "plan-1", () => queue(4))).not.toBe(first);
  forgetPlanQueues(client);
  expect(forget).toHaveBeenCalledTimes(2);
  expect(planQueue(client, "plan-1", () => queue(5))).toMatchObject({ n: 5 });
});
