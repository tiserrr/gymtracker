// The reward on Rest (spec §4.2): a won plate, the next plate's ring grown, or the sets done
// when the round has no goal; the ring lands only while `landing`. Invented figures.
import { render, screen } from "@testing-library/react";

import type { Goal } from "../../lib/plates";
import type { Reward } from "./rewards";
import { RewardStage } from "./RewardStage";

const NOTHING: Reward = { plates: [], goal: null, goalBefore: null, blocks: [], records: [] };
const goal = (fraction: number): Goal => ({
  family: "weight",
  next: 80,
  base: 70,
  now: 70 + fraction * 10,
  fraction,
  toGo: 10 - fraction * 10,
});

function renderStage(reward: Reward, landing = false, units: "kg" | "lb" = "kg") {
  return render(
    <RewardStage reward={reward} work={{ done: 8, total: 24 }} units={units} landing={landing} />,
  );
}

test("a round without a goal shows the sets done, and its ring grows by the round", () => {
  const { container } = renderStage({ ...NOTHING, blocks: [false] }, true);

  expect(screen.getByRole("img", { name: "8 of 24 sets done" })).toBeVisible();
  expect(container.querySelector(".plate__ring--landing")).toBeInTheDocument();
});

test("the ring grows from where the same goal stood; without landing it is still", () => {
  const reward = { ...NOTHING, goal: goal(0.5), goalBefore: goal(0.25), blocks: [false] };
  const { container, rerender } = renderStage(reward, true);
  expect(screen.getByText("5 kg to your 80 kg plate")).toBeVisible();
  expect(container.querySelector(".plate__ring--landing")).toBeInTheDocument();

  rerender(<RewardStage reward={reward} work={{ done: 8, total: 24 }} units="kg" landing={false} />);
  expect(container.querySelector(".plate__ring--landing")).not.toBeInTheDocument();
});

test("a weight lifted milestone is named by its tonnes or tons", () => {
  const lifted = { family: "lifted" as const, value: 10, slug: null, name: null };
  renderStage({ ...NOTHING, plates: [lifted] });
  expect(screen.getByText("10 tonnes is yours")).toBeVisible();
  expect(screen.getByRole("img", { name: "10 tonnes plate, won" })).toBeVisible();
});

test("in pounds, the weights say lb and the milestone tons", () => {
  const lifted = { family: "lifted" as const, value: 10, slug: null, name: null };
  renderStage({ ...NOTHING, plates: [lifted] }, false, "lb");
  expect(screen.getByText("10 tons is yours")).toBeVisible();
});

test("a workouts milestone is named by its count", () => {
  const workouts = { family: "workouts" as const, value: 25, slug: null, name: null };
  renderStage({ ...NOTHING, plates: [workouts] });
  expect(screen.getByText("25 workouts is yours")).toBeVisible();
});

test("a round that wins two plates shows the highest and names the other", () => {
  const rdl = { family: "weight" as const, value: 80, slug: "rdl", name: "Romanian deadlift" };
  const press = { family: "weight" as const, value: 20, slug: "press", name: "Shoulder press" };
  const lifted = { family: "lifted" as const, value: 10, slug: null, name: null };
  renderStage({ ...NOTHING, plates: [rdl, press, lifted] });

  expect(screen.getByRole("img", { name: "Romanian deadlift, 80 kg plate, won" })).toBeVisible();
  expect(screen.getByText("80 kg is yours")).toBeVisible();
  expect(screen.getByText("Also yours: Shoulder press 20 kg, 10 tonnes")).toBeVisible();
});

test("one plate won: no other line", () => {
  const rdl = { family: "weight" as const, value: 80, slug: "rdl", name: "Romanian deadlift" };
  renderStage({ ...NOTHING, plates: [rdl] });
  expect(screen.queryByText(/Also yours/)).not.toBeInTheDocument();
});
