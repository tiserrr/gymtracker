import { screen, within } from "@testing-library/react";

import { ME_KEY } from "../../api/client";
import { expectInOrder, fakeMe, json, renderScreen, stubFetch } from "../../test/render";
import { ExerciseDetail } from "./ExerciseDetail";
import { detail } from "./testData";

const NO_PROGRESS = {
  measure: "weight_reps",
  unilateral: false,
  points: [],
  records: { heaviest: null, e1rm: null, volume: null },
  sessions: [],
};

function renderDetail() {
  stubFetch({
    "GET /api/v1/exercises/romanian-deadlift": () => json(detail()),
    "GET /api/v1/exercises/leg-press": () =>
      json(detail({ slug: "leg-press", name: "Leg press", images: ["leg-press/0.jpg"] })),
    "GET /api/v1/progress/exercises/romanian-deadlift": () => json(NO_PROGRESS),
  });
  const result = renderScreen(
    <ExerciseDetail />,
    "/exercises/$slug",
    "/exercises/romanian-deadlift",
  );
  result.queryClient.setQueryData(ME_KEY, fakeMe);
  return result;
}

test("reads as its picture: photos, progress, cues, how to, details, instead", async () => {
  renderDetail();

  const title = await screen.findByRole("heading", { level: 1, name: "Romanian deadlift" });
  const cues = await screen.findByRole("heading", { name: "Cues" });
  const headings = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
  expect(headings.slice(-4)).toEqual(["Cues", "How to do it", "Details", "Instead, you can do"]);
  expectInOrder(
    screen.getByRole("link", { name: "All exercises" }),
    title,
    screen.getByRole("img", { name: "Romanian deadlift, picture 1" }),
    screen.getByRole("img", { name: "Romanian deadlift, picture 2" }),
    cues,
    screen.getByText("Push your hips back, knees soft."),
    screen.getByRole("heading", { name: "How to do it" }),
    screen.getByText("Stand tall and hold the bar at your thighs."),
    screen.getByRole("heading", { name: "Details" }),
    screen.getByText("Main muscles"),
    screen.getByText("Also works"),
    screen.getByText("Equipment"),
    screen.getByRole("heading", { name: "Instead, you can do" }),
  );
  expect(screen.getByText("Glutes, lower back")).toBeVisible();
  const instead = screen.getByRole("link", { name: /Leg press/ });
  expect(instead).toHaveAttribute("href", "/exercises/leg-press");
  expect(within(instead).getByText("When your lower back needs a day off")).toBeVisible();
  // The photos are black and white squares.
  expect(screen.getByRole("img", { name: "Romanian deadlift, picture 1" })).toHaveClass("photo__img");
});
