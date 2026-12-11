import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ME_KEY } from "../../api/client";
import { fakeMe, json, renderScreen, stubFetch } from "../../test/render";
import { benchWorkout } from "../../test/workoutFixtures";
import { FinishSummary } from "./FinishSummary";
import type { Persister } from "./syncAdapter";
import { createWorkout, reduce } from "./workoutMachine";
import { loadLocal, saveLocal } from "./workoutStore";

const T0 = Date.UTC(2026, 11, 7, 18, 0, 0);

function finishedWorkout() {
  let state = createWorkout({ sessionId: "s-9", planId: "plan-1", prepared: benchWorkout() });
  state = reduce(state, { type: "START" }, T0);
  state = reduce(state, { type: "SET_DONE", setId: "set-1" }, T0 + 30_000);
  return reduce(state, { type: "FINISH" }, T0 + 60_000);
}

function fakePersister(online: boolean): Persister {
  return { persist: () => {}, flush: async () => online, waiting: () => (online ? 0 : 2) };
}

function renderSummary(online: boolean) {
  const state = finishedWorkout();
  saveLocal(state);
  stubFetch({
    "GET /api/v1/sessions/s-9/summary": () =>
      json({ duration_s: 60, predicted_s: 1800, items: [] }),
  });
  const result = renderScreen(
    <FinishSummary state={state} units="kg" persister={fakePersister(online)} />,
  );
  result.queryClient.setQueryData(ME_KEY, fakeMe);
  return result;
}

afterEach(() => localStorage.clear());

test("offline: the summary waits, and Done keeps this device's copy to send later", async () => {
  const user = userEvent.setup();
  const { router } = renderSummary(false);

  expect(await screen.findByText("Will appear when you're back online")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Done" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/"));
  expect(loadLocal("s-9")).not.toBeNull();
});

test("online: Done forgets the copy once the server has everything", async () => {
  const user = userEvent.setup();
  const { router } = renderSummary(true);

  expect(await screen.findByText("1 min · Predicted 30 min")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Done" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/"));
  expect(loadLocal("s-9")).toBeNull();
});
