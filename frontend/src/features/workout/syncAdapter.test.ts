import { benchWorkout } from "../../test/workoutFixtures";
import { createSyncPersister, type SyncIn, toSessionUpsert, toSetUpsert } from "./syncAdapter";
import { createWorkout, reduce } from "./workoutMachine";

const T0 = Date.UTC(2026, 11, 7, 18, 0, 0);

function loggedWorkout() {
  let state = createWorkout({ sessionId: "s-1", planId: "plan-1", prepared: benchWorkout() });
  state = reduce(state, { type: "START" }, T0);
  return reduce(state, { type: "SET_DONE", setId: "set-1" }, T0 + 30_000);
}

test("sets go to the API with kg as decimal strings and ISO times", () => {
  const state = loggedWorkout();
  expect(toSetUpsert(state.sets["set-1"]!, "s-1")).toMatchObject({
    id: "set-1",
    session_id: "s-1",
    item_id: "i-bench",
    exercise_slug: "bench_press",
    set_index: 0,
    kind: "working",
    weight_kg: "52.500",
    reps: 8,
    started_at: "2026-12-07T18:00:00.000Z",
    completed_at: "2026-12-07T18:00:30.000Z",
  });
  expect(toSessionUpsert(state)).toMatchObject({ id: "s-1", status: "active", workout_id: "w-a" });
});

test("what fails to send waits and goes with the next try; accepted ids are forgotten", async () => {
  const state = loggedWorkout();
  const sent: SyncIn[] = [];
  let online = false;
  const persister = createSyncPersister(async (body) => {
    sent.push(body);
    if (!online) throw new Error("offline");
    return {
      accepted_ids: [...body.sessions.map((s) => s.id), ...body.sets.map((s) => s.id)],
      rejected: [],
    };
  });

  persister.persist({ kind: "session", session: toSessionUpsert(state) });
  persister.persist({ kind: "set", set: toSetUpsert(state.sets["set-1"]!, "s-1") });
  expect(await persister.flush()).toBe(false);
  expect(persister.waiting()).toBe(2);

  online = true;
  expect(await persister.flush()).toBe(true);
  expect(persister.waiting()).toBe(0);
  const last = sent[sent.length - 1]!;
  expect(last.sessions.map((s) => s.id)).toEqual(["s-1"]);
  expect(last.sets.map((s) => s.id)).toEqual(["set-1"]);
});
