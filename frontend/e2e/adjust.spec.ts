// Adjusting a workout on the phone (adjust-today design §4 to §9): leaving out a body part, sets
// added and taken away, skipping half of a superset, and swapping for any exercise, also without
// signal. Invented plans. The same without signal is in offline.spec.ts, on the built app.
import { devices, expect, type Page, test } from "@playwright/test";

import {
  expectLift,
  followPlan,
  planOf,
  readSession,
  serverSession,
  sessionIdOf,
  signUp,
  skipExercises,
} from "./helpers";

test.use({ ...devices["Pixel 7"] });

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const lift = (page: Page) => page.getByRole("heading", { level: 1 });

/** Set done, and its rest skipped if there is one. */
async function setDone(page: Page) {
  await button(page, "Set done").click();
  await expect(
    button(page, "Skip rest").or(button(page, "Set done")).or(page.getByRole("heading", { name: / done$/ })),
  ).toBeVisible();
  if (await button(page, "Skip rest").isVisible()) await button(page, "Skip rest").click();
}

/** The active plan as the server has it. */
async function planNow(page: Page) {
  const plans = (await (await page.request.get("/api/v1/plans")).json()) as { id: string; is_active: boolean }[];
  const { id } = plans.find((plan) => plan.is_active)!;
  const plan = (await (await page.request.get(`/api/v1/plans/${id}`)).json()) as {
    revision_id: string;
    document: { workouts: { sections: { items: { exercise: string; sets: { side: string | null; weight_kg: string | null }[] }[] }[] }[] };
  };
  return { revision: plan.revision_id, items: plan.document.workouts[0]!.sections[0]!.items };
}

const legsAndShoulders = planOf("Day A", [
  { exercise: "barbell_squat", sets: 2, reps: [8, 8], kg: "60", rest: 60 },
  { exercise: "dumbbell_shoulder_press", sets: 2, reps: [10, 10], kg: "12", rest: 60 },
]);

test("leave out legs before Start, train, finish: the plan is not asked about, and unchanged", async ({ page }) => {
  await signUp(page, "e2e-adjust");
  await followPlan(page, legsAndShoulders);
  const before = await planNow(page);

  await button(page, "Adjust").click();
  const sheet = page.getByRole("dialog", { name: "Adjust today" });
  await sheet.getByRole("button", { name: "Legs" }).click();
  await expect(sheet.getByRole("switch", { name: "Barbell Squat" })).not.toBeChecked();
  await sheet.getByRole("button", { name: "Start workout" }).click();

  await expectLift(page);
  await expect(lift(page)).toHaveText("Dumbbell Shoulder Press");
  const id = await sessionIdOf(page);
  await setDone(page);
  await setDone(page);
  await expect(page.getByRole("heading", { level: 1, name: "Day A done" })).toBeVisible();
  await expect(button(page, "Save to plan")).toHaveCount(0);

  const session = await serverSession(page, id, 2);
  expect(new Set(session.sets.map((set) => set.exercise_slug))).toEqual(new Set(["dumbbell_shoulder_press"]));
  await expect.poll(async () => (await readSession(page, id))?.status).toBe("finished");
  expect(await planNow(page)).toEqual(before);
});

test("one more set after the last, then − Set and Undo", async ({ page }) => {
  await signUp(page, "e2e-adjust");
  await followPlan(page, legsAndShoulders);
  await button(page, "Start workout").click();
  await expectLift(page);
  await setDone(page);
  await button(page, "Set done").click();
  await button(page, "One more set").click();
  await button(page, "Skip rest").click();
  await expect(lift(page)).toHaveText("Barbell Squat");
  await expect(page.getByText("Set 3 of 3")).toBeVisible();

  await button(page, "One set fewer").click();
  await expect(lift(page)).toHaveText("Dumbbell Shoulder Press");
  await expect(page.getByText("Removed a set")).toBeVisible();
  await button(page, "Undo").click();
  await expect(lift(page)).toHaveText("Barbell Squat");
  await expect(page.getByText("Set 3 of 3")).toBeVisible();
});

test("skip one half of a superset, bring it back from All sets", async ({ page }) => {
  await signUp(page, "e2e-adjust");
  await followPlan(
    page,
    planOf("Day A", [
      {
        superset: [
          { exercise: "face_pull", reps: [12, 12], kg: "20" },
          { exercise: "side_lateral_raise", reps: [12, 12], kg: "8" },
        ],
        rounds: 2,
        rest: 60,
      },
    ]),
  );
  await button(page, "Start workout").click();
  await expect(lift(page)).toHaveText("Face Pull");
  await skipExercises(page, 1);
  await expect(lift(page)).toHaveText("Side Lateral Raise");

  await button(page, "All sets").click();
  const sheet = page.getByRole("dialog", { name: "All sets" });
  await sheet.getByRole("button", { name: "Bring back" }).click();
  await sheet.getByRole("button", { name: "Close" }).click();
  await expect(lift(page)).toHaveText("Face Pull");
});

test("swap, finish, save to the plan: the plan has the new exercise with its sides", async ({ page }) => {
  await signUp(page, "e2e-adjust");
  await followPlan(page, planOf("Day A", [{ exercise: "barbell_squat", sets: 2, reps: [8, 8], kg: "60", rest: 60 }]));
  await button(page, "Start workout").click();
  await expectLift(page);

  await button(page, "All sets").click();
  await button(page, "Swap exercise").click();
  const swap = page.getByRole("dialog", { name: "Swap" });
  await swap.getByRole("searchbox").fill("one arm row");
  await swap.getByRole("button", { name: /^One-Arm Dumbbell Row/ }).click();
  await expect(swap.getByRole("switch", { name: "Each side" })).toBeChecked();
  await swap.getByRole("textbox", { name: "Weight" }).fill("20");
  await swap.getByRole("button", { name: "Swap", exact: true }).click();

  await expect(lift(page)).toHaveText("One-Arm Dumbbell Row");
  for (let i = 0; i < 4; i++) await setDone(page);
  await button(page, "Save to plan").click();
  await expect(page.getByText("Saved to your plan.")).toBeVisible();
  await expect
    .poll(async () => (await planNow(page)).items)
    .toMatchObject([
      {
        exercise: "one-arm_dumbbell_row",
        sets: [
          { side: "each", weight_kg: expect.stringMatching(/^20(\.0+)?$/) },
          { side: "each", weight_kg: expect.stringMatching(/^20(\.0+)?$/) },
        ],
      },
    ]);
});
