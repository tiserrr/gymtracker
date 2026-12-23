import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ME_KEY } from "../api/client";
import { createWorkout, reduce } from "../features/workout/workoutMachine";
import { rememberUser } from "../offline/db";
import { loadSession, saveSession, saveSet, startDelete } from "../offline/queue";
import { fakeMe, renderScreen, stubFetch } from "../test/render";
import { benchWorkout } from "../test/workoutFixtures";
import { SignOutButton } from "./SignOut";

const offline = () => {
  throw new TypeError("Failed to fetch");
};
const loggedOut = () => new Response(null, { status: 204 });

async function oneSetOffline() {
  let state = createWorkout({ owner: fakeMe.id, sessionId: "s-1", planId: "plan-1", prepared: benchWorkout() });
  state = reduce(state, { type: "START" }, Date.now());
  state = reduce(state, { type: "SET_DONE", setId: "set-1" }, Date.now());
  await saveSession(state);
  await saveSet("s-1", state.sets["set-1"]!);
}

function renderButton(className?: string) {
  const result = renderScreen(<SignOutButton className={className}>Sign out</SignOutButton>);
  result.queryClient.setQueryData(ME_KEY, fakeMe);
  return result;
}

test("with everything synced, signs out straight away", async () => {
  const user = userEvent.setup();
  const fetchMock = stubFetch({ "POST /api/v1/auth/logout": loggedOut });
  const { router } = renderButton();

  await user.click(await screen.findByRole("button", { name: "Sign out" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/sign-in"));
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test("with sets not synced, asks first; Keep keeps them", async () => {
  const user = userEvent.setup();
  await oneSetOffline();
  const fetchMock = stubFetch({
    "GET /api/v1/auth/me": offline,
    "POST /api/v1/sync": offline,
    "POST /api/v1/auth/logout": loggedOut,
  });
  renderButton();

  await user.click(await screen.findByRole("button", { name: "Sign out" }));
  const dialog = await screen.findByRole("alertdialog");
  expect(dialog).toHaveTextContent(
    "1 set has not reached the server yet. Signing out deletes it from this phone.",
  );
  expect(screen.getByRole("button", { name: "Keep" })).toHaveFocus();

  // Tab stays inside the sheet.
  await user.tab();
  expect(screen.getByRole("button", { name: "Sign out anyway" })).toHaveFocus();
  await user.tab();
  expect(screen.getByRole("button", { name: "Keep" })).toHaveFocus();

  await user.click(screen.getByRole("button", { name: "Keep" }));
  expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Sign out" })).toHaveFocus();
  expect(await loadSession("s-1")).not.toBeNull();
  const paths = fetchMock.mock.calls.map(([url]) => String(url));
  expect(paths).not.toContain("/api/v1/auth/logout");
});

test("with sets not synced, Sign out anyway deletes them and signs out", async () => {
  const user = userEvent.setup();
  await oneSetOffline();
  stubFetch({
    "GET /api/v1/auth/me": offline,
    "POST /api/v1/sync": offline,
    "POST /api/v1/auth/logout": loggedOut,
  });
  const { router } = renderButton();

  await user.click(await screen.findByRole("button", { name: "Sign out" }));
  await user.click(await screen.findByRole("button", { name: "Sign out anyway" }));
  await waitFor(() => expect(router.state.location.pathname).toBe("/sign-in"));
  expect(await loadSession("s-1")).toBeNull();
});

describe("with a delete the server has not confirmed", () => {
  const noSignal = () =>
    stubFetch({ "GET /api/v1/auth/me": offline, "POST /api/v1/auth/logout": loggedOut });
  const message = async () => {
    await userEvent.setup().click(await screen.findByRole("button", { name: "Sign out" }));
    return screen.findByRole("alertdialog");
  };

  test("it says what may happen to it", async () => {
    await oneSetOffline();
    await rememberUser(fakeMe);
    await startDelete("s-1");
    noSignal();
    renderButton();
    expect(await message()).toHaveTextContent(
      "A workout is still being deleted. If you sign out now, it may come back.",
    );
  });

  test("and sets not synced: the sets are what would be lost", async () => {
    await rememberUser(fakeMe);
    await startDelete("s-9");
    await oneSetOffline();
    noSignal();
    renderButton();
    expect(await message()).toHaveTextContent("1 set has not reached the server yet.");
  });
});

test("a double tap signs out once", async () => {
  const user = userEvent.setup();
  const fetchMock = stubFetch({ "POST /api/v1/auth/logout": loggedOut });
  renderButton("sidebar__link");

  const button = await screen.findByRole("button", { name: "Sign out" });
  await user.dblClick(button);
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
  expect(fetchMock).toHaveBeenCalledTimes(1);
});
