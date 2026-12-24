import { screen, waitFor, within } from "@testing-library/react";

import { ME_KEY } from "../../api/client";
import { type Lift, liftOf, liftProgress } from "../../test/progressServer";
import { expectInOrder, fakeMe, json, renderScreen, stubFetch } from "../../test/render";
import { ExerciseDetail } from "./ExerciseDetail";
import { detail } from "./testData";

const RDL = "romanian-deadlift";

/** An invented history: a best of 75 kg after three sessions. */
const trained = (over: Partial<Lift> = {}) =>
  liftOf(
    [
      { date: "2026-09-28", kg: 62.5, reps: 8 },
      { date: "2026-11-30", kg: 70, reps: 8, record: true },
      { date: "2026-12-07", kg: 75, reps: 6, record: true },
    ],
    {
      has_plate: true,
      goal: { slug: RDL, name: "Romanian deadlift", family: "weight", next: "80", now: "75", to_go: "5", fraction: 0.5 },
      records_count: 5,
      ...over,
    },
  );

function renderDetail(progress: Lift | Response = liftProgress(), me: unknown = fakeMe) {
  stubFetch({
    "GET /api/v1/exercises/romanian-deadlift": () => json(detail()),
    "GET /api/v1/exercises/leg-press": () =>
      json(detail({ slug: "leg-press", name: "Leg press", images: ["leg-press/0.jpg"] })),
    "GET /api/v1/progress/exercises/romanian-deadlift": () =>
      progress instanceof Response ? progress.clone() : json(progress),
  });
  const result = renderScreen(
    <ExerciseDetail />,
    "/exercises/$slug",
    "/exercises/romanian-deadlift",
  );
  result.queryClient.setQueryData(ME_KEY, me);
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

const summary = () => screen.findByRole("region", { name: "Your progress" });

test("shows the plate, how far it is, the best set and the chart, and a way to Progress", async () => {
  renderDetail(trained());
  const region = await summary();
  expect(await within(region).findByRole("heading", { level: 3, name: "5 kg to the 80" })).toBeInTheDocument();
  expect(region).toHaveTextContent("Best set 75 kg. 5 personal bests.");
  expect(
    within(region).getByRole("img", { name: "Romanian deadlift, 80 kg plate, 5 kg to go" }),
  ).toBeInTheDocument();
  expect(within(region).getByRole("heading", { level: 3, name: "Heaviest set" })).toBeInTheDocument();
  expect(
    within(region).getByRole("img", { name: /^Romanian deadlift: Heaviest set\..*75 kg/ }),
  ).toBeInTheDocument();
  expect(within(region).getByRole("link", { name: "Open in Progress" })).toHaveAttribute(
    "href",
    "/progress?view=strength&period=all&lift=romanian-deadlift",
  );
  expect(within(region).queryByRole("table")).not.toBeInTheDocument();
});

test.each([
  [1, "Best set 75 kg. 1 personal best."],
  [0, "Best set 75 kg."],
])("with %i personal bests", async (records_count, words) => {
  renderDetail(trained({ records_count }));
  expect(await screen.findByText(words)).toBeInTheDocument();
});

test.each([
  ["pain", { ...fakeMe, health_consent: true }, "Same weight as last time: you noted pain then."],
  ["pain", fakeMe, null],
  ["deload", fakeMe, "Deload week: same weight, fewer sets."],
] as const)("a lift held for %s has a plain plate and its best set", async (held, me, sentence) => {
  renderDetail(trained({ held, goal: null }), me);
  expect(await screen.findByRole("heading", { level: 3, name: "Best set 75 kg" })).toBeInTheDocument();
  expect(screen.getByRole("img", { name: "No new plate this time" })).toBeInTheDocument();
  if (sentence) expect(screen.getByText(sentence)).toBeInTheDocument();
  else expect(document.body).not.toHaveTextContent(/pain then|Deload/);
  expect(document.body).not.toHaveTextContent(/to go|to the/);
});

test.each([
  [{ kg: null, reps: 12, seconds: null, meters: null }, "Best set 12 reps"],
  [{ kg: null, reps: null, seconds: 40, meters: null }, "Best set 40 s"],
])("a lift without plates is headed by its best set, never 0 kg", async (best, words) => {
  const lift = liftOf(
    [
      { date: "2026-11-30", kg: null, reps: best.reps && 10, seconds: best.seconds ? 30 : undefined },
      { date: "2026-12-07", kg: null, reps: best.reps, seconds: best.seconds ?? undefined },
    ],
    { best, measure: best.reps ? "reps" : "time", records_count: 1 },
  );
  renderDetail(lift);
  expect(await screen.findByRole("heading", { level: 3, name: words })).toBeInTheDocument();
  expect(screen.getByText("1 personal best.")).toBeInTheDocument();
  const region = await summary();
  expect(region.querySelector(".plate")).toBeNull();
  expect(within(region).getByRole("heading", { name: best.reps ? "Most reps" : "Best time" })).toBeInTheDocument();
  expect(document.body).not.toHaveTextContent(/\b0 kg/);
});

test("one session has no chart, the rest stays", async () => {
  renderDetail(liftOf([{ date: "2026-12-07", kg: 75, reps: 6 }]));
  expect(await screen.findByRole("heading", { level: 3, name: "Best set 75 kg" })).toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "Heaviest set" })).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Open in Progress" })).toBeInTheDocument();
});

test("pound users read pounds", async () => {
  renderDetail(liftOf([{ date: "2026-12-07", kg: 61.235, reps: 6 }]), {
    ...fakeMe,
    settings: { ...fakeMe.settings, units: "lb" },
  });
  expect(await screen.findByRole("heading", { level: 3, name: "Best set 135 lb" })).toBeInTheDocument();
});

test("a lift never done has no progress at all", async () => {
  renderDetail();
  await screen.findByRole("heading", { name: "Cues" });
  await waitFor(() =>
    expect(screen.queryByRole("region", { name: "Your progress" })).not.toBeInTheDocument(),
  );
  expect(document.body).not.toHaveTextContent(/No sessions|Open in Progress|Best set/);
});

test("progress that did not load can be tried again", async () => {
  renderDetail(json({ error: { code: "internal", message: "no" } }, 500));
  const region = await summary();
  expect(await within(region).findByRole("button", { name: "Try again" })).toBeInTheDocument();
});
