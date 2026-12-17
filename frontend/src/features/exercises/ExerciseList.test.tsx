import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ME_KEY } from "../../api/client";
import { expectInOrder, fakeMe, json, renderScreen, stubFetch } from "../../test/render";
import { ExerciseList } from "./ExerciseList";
import { summary } from "./testData";

const LIBRARY = [
  summary({ slug: "band-pull-apart", name: "Band pull-apart", primary_muscles: ["shoulders"] }),
  summary({ slug: "plank", name: "Plank", primary_muscles: ["abdominals"], images: [] }),
  summary(),
];

function renderList() {
  const fetchMock = stubFetch({
    "GET /api/v1/muscles": () => json(["hamstrings", "shoulders"]),
    "GET /api/v1/exercises": () => json(LIBRARY),
  });
  const result = renderScreen(<ExerciseList />, "/exercises");
  result.queryClient.setQueryData(ME_KEY, fakeMe);
  return { ...result, fetchMock };
}

test("reads as its picture: create, title, search, muscle filter, then the rows", async () => {
  renderList();

  const rows = await screen.findByRole("list", { name: "Exercises found" });
  await within(rows).findByRole("link", { name: /Band pull-apart/ });
  expectInOrder(
    screen.getByRole("button", { name: "Create an exercise" }),
    screen.getByRole("heading", { level: 1, name: "Exercises" }),
    screen.getByRole("searchbox", { name: "Search exercises" }),
    screen.getByRole("radiogroup", { name: "Filter by muscle" }),
    rows,
  );
  const names = within(rows)
    .getAllByRole("link")
    .map((link) => link.querySelector(".row__title")?.textContent);
  expect(names).toEqual(["Band pull-apart", "Plank", "Romanian deadlift"]);
  // Each row: a black and white photo, its main muscle under the name.
  const deadlift = within(rows).getByRole("link", { name: /Romanian deadlift/ });
  expect(deadlift).toHaveAttribute("href", "/exercises/romanian-deadlift");
  expect(within(deadlift).getByText("Hamstrings")).toBeVisible();
  expect(deadlift.querySelector("img.photo__img")).toHaveAttribute(
    "src",
    "/media/romanian-deadlift/0.jpg",
  );
  // Without a photo: a disc with the initials.
  const plank = within(rows).getByRole("link", { name: /Plank/ });
  expect(plank.querySelector(".photo--disc")).toHaveTextContent("P");
});

test("a muscle filters the list", async () => {
  const user = userEvent.setup();
  const { fetchMock } = renderList();

  await user.click(await screen.findByRole("radio", { name: "Hamstrings" }));
  expect(screen.getByRole("radio", { name: "Hamstrings" })).toBeChecked();
  await waitFor(() =>
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("muscle=hamstrings"))).toBe(
      true,
    ),
  );
});

test("without a connection the whole screen says so and offers to try again", async () => {
  stubFetch({
    "GET /api/v1/muscles": () => json([]),
    "GET /api/v1/exercises": () => {
      throw new TypeError("offline");
    },
  });
  renderScreen(<ExerciseList />, "/exercises");

  const heading = await screen.findByRole("heading", { name: "Could not reach GymTracker" });
  const retry = screen.getByRole("button", { name: "Try again" });
  expectInOrder(
    heading,
    screen.getByText("Check your connection and try again. Workouts you log now are kept on this phone."),
    retry,
  );
  expect(retry).toHaveClass("button--primary");
});

test("a server error says something went wrong, not that the connection is gone", async () => {
  stubFetch({
    "GET /api/v1/muscles": () => json([]),
    "GET /api/v1/exercises": () => json({ detail: "boom" }, 500),
  });
  renderScreen(<ExerciseList />, "/exercises");

  expect(await screen.findByRole("heading", { name: "Something went wrong" })).toBeInTheDocument();
  expect(screen.queryByText("Could not reach GymTracker")).toBeNull();
  expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
});
