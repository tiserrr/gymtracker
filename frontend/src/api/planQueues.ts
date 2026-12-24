// Where each plan's change queue lives (see features/plan/usePlanMutation): one per query client
// and plan, so every screen editing a plan shares it. Signing out forgets them with the cache.
import type { QueryClient } from "@tanstack/react-query";

/** Told when it is forgotten, so that it stops what it does by itself. */
interface Forgettable {
  forget: () => void;
}

const queues = new WeakMap<QueryClient, Map<string, Forgettable>>();

/** The queue for `planId`, made by `create` the first time. */
export function planQueue<T extends Forgettable>(client: QueryClient, planId: string, create: () => T): T {
  let plans = queues.get(client);
  if (!plans) queues.set(client, (plans = new Map()));
  if (!plans.has(planId)) plans.set(planId, create());
  return plans.get(planId) as T;
}

/** Forget every plan's queue (on sign-out, with the rest of the cache). */
export function forgetPlanQueues(client: QueryClient): void {
  const forgotten = queues.get(client);
  queues.delete(client);
  forgotten?.forEach((queue) => queue.forget());
}
