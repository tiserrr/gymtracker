import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ME_KEY } from "../../api/client";
import type { Overview } from "../../api/queries";
import { rememberUser } from "../../offline/db";
import { fakeMe, json, renderScreen, stubFetch } from "../../test/render";
import { ProgressScreen } from "./ProgressScreen";

const SESSION = {
  id: "00000000-0000-4000-8000-0000000000c1",
  date: "2026-12-14",
  workout_name: "Day A",
  duration_s: 3600,
};

function renderProgress(overview: () => Overview, answers: Record<string, () => Response> = {}) {
  const fetchMock = stubFetch({
    "GET /api/v1/auth/me": () => json(fakeMe),
    "GET /api/v1/progress/overview": () => json(overview()),
    "GET /api/v1/progress/exercises": () => json([]),
    ...answers,
  });
  const result = renderScreen(<ProgressScreen />);
  result.queryClient.setQueryData(ME_KEY, fakeMe);
  return { ...result, fetchMock };
}

const week = (done: number) => ({ week_start: "2026-12-14", done, planned: 3 });

test("before the first workout it says so instead of listing empty weeks", async () => {
  renderProgress(() => ({ weeks: [week(0)], recent_sessions: [] }));

  expect(
    await screen.findByText("Your weeks appear here after your first finished workout."),
  ).toBeVisible();
  expect(screen.queryByRole("table")).not.toBeInTheDocument();
});

test("a workout is deleted only after confirming, and progress is asked for again", async () => {
  const user = userEvent.setup();
  await rememberUser(fakeMe);
  let deleted = false;
  const { fetchMock } = renderProgress(
    () => ({ weeks: [week(deleted ? 0 : 1)], recent_sessions: deleted ? [] : [SESSION] }),
    {
      [`DELETE /api/v1/sessions/${SESSION.id}`]: () => {
        deleted = true;
        return new Response(null, { status: 204 });
      },
    },
  );
  const open = await screen.findByRole("button", { name: "Delete Day A, Dec 14" });

  await user.click(open);
  const dialog = screen.getByRole("alertdialog", { name: "Delete Day A from Dec 14?" });
  expect(within(dialog).getByRole("button", { name: "Keep" })).toHaveFocus();
  await user.click(within(dialog).getByRole("button", { name: "Keep" }));
  expect(deleted).toBe(false);
  expect(open).toHaveFocus();

  await user.click(open);
  await user.click(screen.getByRole("button", { name: "Delete workout" }));

  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Deleted Day A"));
  await waitFor(() => expect(screen.getByRole("status")).toHaveFocus());
  expect(screen.queryByRole("button", { name: "Delete Day A, Dec 14" })).not.toBeInTheDocument();
  expect(
    fetchMock.mock.calls.filter(([url]) => String(url).includes("/progress/overview")),
  ).toHaveLength(2);
});

test("without signal a workout can be deleted, and leaves the list", async () => {
  const user = userEvent.setup();
  await rememberUser(fakeMe);
  renderProgress(() => ({ weeks: [week(1)], recent_sessions: [SESSION] }), {
    [`DELETE /api/v1/sessions/${SESSION.id}`]: () => {
      throw new TypeError("Failed to fetch");
    },
  });

  await user.click(await screen.findByRole("button", { name: "Delete Day A, Dec 14" }));
  await user.click(screen.getByRole("button", { name: "Delete workout" }));

  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Deleted Day A"));
  expect(screen.queryByRole("button", { name: "Delete Day A, Dec 14" })).not.toBeInTheDocument();
});

test("a delete the server refuses says so and keeps the workout", async () => {
  const user = userEvent.setup();
  await rememberUser(fakeMe);
  renderProgress(() => ({ weeks: [week(1)], recent_sessions: [SESSION] }), {
    [`DELETE /api/v1/sessions/${SESSION.id}`]: () => json({ error: { code: "no" } }, 409),
  });

  await user.click(await screen.findByRole("button", { name: "Delete Day A, Dec 14" }));
  await user.click(screen.getByRole("button", { name: "Delete workout" }));

  expect(await screen.findByRole("alert")).toHaveTextContent("It could not be deleted. It is still here.");
  await user.click(screen.getByRole("button", { name: "Keep" }));
  expect(await screen.findByRole("button", { name: "Delete Day A, Dec 14" })).toBeVisible();
});
