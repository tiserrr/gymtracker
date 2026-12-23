import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ME_KEY } from "../../api/client";
import type { ExerciseProgress as Progress } from "../../api/queries";
import { fakeMe, json, renderScreen, stubFetch } from "../../test/render";
import { ExerciseProgress } from "./ExerciseProgress";

type Point = Progress["points"][number];

function point(date: string, over: Partial<Point> = {}): Point {
  return {
    session_id: `s-${date}`,
    date,
    side: null,
    heaviest_kg: null,
    e1rm_kg: null,
    volume_kg: null,
    best_reps: null,
    best_time_s: null,
    best_distance_m: null,
    max_pain: null,
    records: [],
    ...over,
  };
}

function progress(over: Partial<Progress>): Progress {
  return {
    measure: "weight_reps",
    unilateral: false,
    points: [],
    records: { heaviest: null, e1rm: null, volume: null },
    sessions: [],
    rep_bests: [],
    held: null,
    goal: null,
    pace_weeks: null,
    results: [],
    records_count: 0,
    ...over,
  };
}

function renderProgress(body: Progress, me = fakeMe) {
  stubFetch({ "GET /api/v1/progress/exercises/thing": () => json(body) });
  const result = renderScreen(<ExerciseProgress slug="thing" name="Thing" />);
  result.queryClient.setQueryData(ME_KEY, me);
  return result;
}

const pushups = progress({
  measure: "reps",
  points: [point("2026-10-05", { best_reps: 12 }), point("2026-12-07", { best_reps: 15 })],
  sessions: [
    {
      session_id: "s-2026-12-07",
      date: "2026-12-07",
      record: false,
      e1rm_kg: null,
      heaviest_kg: null,
      best: false,
      sets: [
        {
          set_index: 0,
          side: null,
          weight_kg: "0.000",
          reps: 15,
          duration_s: null,
          distance_m: null,
          pain: null,
          completed_at: "2026-12-07T18:10:00Z",
        },
      ],
    },
  ],
});

test("a bodyweight exercise shows reps, never 0 kg (Review Focus 5)", async () => {
  renderProgress(pushups);
  expect(await screen.findByText("3 reps more than in October")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Most reps" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.queryByRole("button", { name: "Heaviest set" })).not.toBeInTheDocument();
  expect(screen.getByRole("img")).toHaveAccessibleName(/15 reps/);
  expect(screen.getByText("15 reps")).toBeInTheDocument(); // the set in the history
  expect(document.body).not.toHaveTextContent(/\b0 kg/);
});

test("a weighted exercise switches between heaviest, estimated max and total", async () => {
  const user = userEvent.setup();
  renderProgress(
    progress({
      points: [
        point("2026-10-05", { heaviest_kg: "50.000", e1rm_kg: "63.333", volume_kg: "1200.000" }),
        point("2026-12-07", {
          heaviest_kg: "60.000",
          e1rm_kg: "76.000",
          volume_kg: "1475.000",
          records: ["heaviest"],
        }),
      ],
    }),
  );
  expect(await screen.findByText("10 kg more than in October")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Estimated max" }));
  expect(screen.getByText("12.667 kg more than in October")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Total lifted" }));
  expect(screen.getByText("275 kg more than in October")).toBeInTheDocument();
});

test("weights follow the user's units", async () => {
  renderProgress(
    progress({
      points: [
        point("2026-10-05", { heaviest_kg: "56.699" }),
        point("2026-12-07", { heaviest_kg: "61.235" }),
      ],
    }),
    { ...fakeMe, settings: { ...fakeMe.settings, units: "lb" } },
  );
  expect(await screen.findByText("10 lb more than in October")).toBeInTheDocument();
  expect(screen.getByRole("img")).toHaveAccessibleName(/135 lb/);
});

test("no history says No sessions yet, with no comparison", async () => {
  renderProgress(progress({}));
  expect(await screen.findByText("No sessions yet")).toBeInTheDocument();
  expect(document.body).not.toHaveTextContent(/more than|less than|kg/);
});

test("one session only: no comparison and no division by zero", async () => {
  renderProgress(progress({ points: [point("2026-12-07", { heaviest_kg: "0.000", best_reps: 8 })] }));
  expect(await screen.findByRole("img")).toBeInTheDocument();
  expect(document.body).not.toHaveTextContent(/NaN|Infinity|more than|less than|0 kg/);
});

test("a one-sided exercise switches between left and right", async () => {
  const user = userEvent.setup();
  renderProgress(
    progress({
      unilateral: true,
      points: [
        point("2026-12-07", { side: "left", heaviest_kg: "20.000" }),
        point("2026-12-07", { side: "right", heaviest_kg: "22.000" }),
      ],
    }),
  );
  expect(await screen.findByRole("img")).toHaveAccessibleName(/20 kg/);
  await user.click(screen.getByRole("button", { name: "Right" }));
  expect(screen.getByRole("img")).toHaveAccessibleName(/22 kg/);
});

test("the set history starts with the newest five sessions", async () => {
  const user = userEvent.setup();
  const days = ["2026-11-02", "2026-11-09", "2026-11-16", "2026-11-23", "2026-11-30", "2026-12-07"];
  renderProgress(
    progress({
      measure: "reps",
      points: days.map((d) => point(d, { best_reps: 10 })),
      sessions: days.map((date) => ({ session_id: `s-${date}`, date, record: false, e1rm_kg: null, heaviest_kg: null, best: false, sets: [] })),
    }),
  );
  expect(await screen.findByRole("heading", { name: "Dec 7, 2026" })).toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "Nov 2, 2026" })).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Show all 6 sessions" }));
  expect(screen.getByRole("heading", { name: "Nov 2, 2026" })).toBeInTheDocument();
});

test("a one-sided set keeps its own number on both sides", async () => {
  const row = (set_index: number, side: string, kg: string) => ({
    set_index,
    side,
    weight_kg: kg,
    reps: 10,
    duration_s: null,
    distance_m: null,
    pain: null,
    completed_at: "2026-12-07T18:10:00Z",
  });
  renderProgress(
    progress({
      unilateral: true,
      points: [point("2026-12-07", { side: "left", heaviest_kg: "20.000" })],
      sessions: [
        {
          session_id: "s-1",
          date: "2026-12-07",
          record: false,
          e1rm_kg: null,
          heaviest_kg: null,
          best: false,
          sets: [row(0, "left", "20.000"), row(0, "right", "20.000"), row(1, "left", "22.000")],
        },
      ],
    }),
  );
  expect(await screen.findAllByText("Set 1, left side")).toHaveLength(1);
  expect(screen.getByText("Set 1, right side")).toBeInTheDocument();
  expect(screen.getByText("Set 2, left side")).toBeInTheDocument();
  expect(screen.queryByText(/^Set 3/)).not.toBeInTheDocument();
});
