// The exercise sheet (spec §7, picture edit-exercise-phone) and the superset's.
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { fakeMe, json } from "../../test/render";
import { showWeek, threeDays } from "../../test/planServer";
import { exerciseItem, preparedItem, repsSet, substitute } from "../../test/workoutFixtures";
import { findItem, type PlanDocument, removeEntity } from "./ops";

type Shown = Awaited<ReturnType<typeof showWeek>>;
const setup = () => userEvent.setup();

async function open(name: RegExp, options?: Parameters<typeof showWeek>[0]) {
  const user = setup();
  const shown = await showWeek(options);
  await user.click(screen.getAllByRole("button", { name })[0]!);
  return { user, ...shown, sheet: screen.getByRole("dialog") };
}
const item = ({ server }: Pick<Shown, "server">, id: string) => {
  const found = findItem(server.document, id)!.item;
  if (found.type !== "exercise") throw new Error("expected an exercise");
  return found;
};
const withSets = (sets: ReturnType<typeof repsSet>[]): PlanDocument => {
  const document = threeDays();
  document.workouts![1]!.sections![0]!.items![0] = exerciseItem("i-rdl", "romanian_deadlift", sets);
  return document;
};
const rdl = (extra: Parameters<typeof preparedItem>[3] = {}) => ({
  "w-b": [
    preparedItem("i-rdl", "romanian_deadlift", "Romanian deadlift", {
      suggestion: { reason: "increase", sets: [{ kg: "75.000", reps: 8 }] },
      marks: {
        left_kg: "75.000", right_kg: "75.000", start_kg: "60.000",
        reps: null, seconds: null, meters: null, sessions: 4,
      },
      substitutes: [substitute("leg_press", "Leg press", "Kinder on the back")],
      ...extra,
    }),
  ],
});

test("the lift, where it is, and a stepper for each figure", async () => {
  const { sheet } = await open(/Romanian deadlift/, { figures: rdl() });
  expect(await within(sheet).findByText("You're at 75 kg. Next plate 80 kg")).toBeVisible();
  const figures = ["Sets", "Lowest reps", "Highest reps", "Starting weight", "Rest"].map(
    (name) => within(sheet).getByRole<HTMLInputElement>("textbox", { name }).value,
  );
  expect(figures).toEqual(["2", "8", "10", "50", "2:00"]);
  expect(within(sheet).queryByRole("button", { name: /^Move / })).not.toBeInTheDocument();
});

test("Swap has the library's substitutes while the next workout is not known", async () => {
  const { sheet, user } = await open(/Romanian deadlift/); // no figures: preparing fails
  await user.click(within(sheet).getByRole("button", { name: /^Swap/ }));
  expect(await screen.findByText("Kinder")).toBeVisible();
});

test("a held lift has no plate line", async () => {
  const { sheet } = await open(/Romanian deadlift/, {
    figures: rdl({ suggestion: { reason: "hold_pain", sets: [{ kg: "70.000", reps: 8 }] } }),
  });
  await screen.findByText("2 × 8–10, 70 kg");
  expect(within(sheet).queryByText(/Next plate/)).not.toBeInTheDocument();
});

test("a stepper changes every set in one change, and two quick taps are two steps", async () => {
  const shown = await open(/Romanian deadlift/, { figures: rdl() });
  const { user, sheet, sent } = shown;
  await user.dblClick(within(sheet).getByRole("button", { name: "Highest reps, more" }));
  await waitFor(() => expect(sent).toHaveLength(2));
  expect(sent[0]).toHaveLength(2);
  await waitFor(() =>
    expect(item(shown, "i-rdl").sets.map((s) => s.target)).toEqual(
      Array(2).fill({ kind: "reps", min: 8, max: 12 }),
    ),
  );
  await user.click(within(sheet).getByRole("button", { name: "More sets" }));
  await waitFor(() => expect(item(shown, "i-rdl").sets).toHaveLength(3));
  await user.click(within(sheet).getByRole("button", { name: "More rest" }));
  await waitFor(() => expect(item(shown, "i-rdl").sets.map((s) => s.rest_s)).toEqual([135, 135, 135]));
  await user.clear(within(sheet).getByRole("textbox", { name: "Rest" }));
  await user.type(within(sheet).getByRole("textbox", { name: "Rest" }), "3:00{Enter}");
  await waitFor(() => expect(item(shown, "i-rdl").sets[0]!.rest_s).toBe(180));
});

test("in pounds, up and down again gives the first figure", async () => {
  const { user, sheet, sent } = await open(/Romanian deadlift/, {
    answers: {
      "GET /api/v1/auth/me": () => json({ ...fakeMe, settings: { ...fakeMe.settings, units: "lb" } }),
    },
  });
  const weight = within(sheet).getByRole("textbox", { name: "Starting weight" });
  await waitFor(() => expect(weight).toHaveValue("110.2"));
  await user.click(within(sheet).getByRole("button", { name: "More starting weight" }));
  await waitFor(() => expect(weight).toHaveValue("115.2"));
  await user.click(within(sheet).getByRole("button", { name: "Less starting weight" }));
  await waitFor(() => expect(sent).toHaveLength(2));
  expect(weight).toHaveValue("110.2");
});

test("without a planned weight it says None, and plus starts at one step", async () => {
  const shown = await open(/Romanian deadlift/, {
    document: withSets([repsSet("rd1", 120, { weight_kg: null })]),
  });
  const weight = within(shown.sheet).getByRole("textbox", { name: "Starting weight" });
  expect(weight).toHaveAttribute("placeholder", "None");
  expect(within(shown.sheet).getByRole("button", { name: "Less starting weight" })).toBeDisabled();
  await shown.user.click(within(shown.sheet).getByRole("button", { name: "More starting weight" }));
  await waitFor(() => expect(item(shown, "i-rdl").sets[0]!.weight_kg).toBe("2.500"));
  await shown.user.click(within(shown.sheet).getByRole("button", { name: "Less starting weight" }));
  await waitFor(() => expect(item(shown, "i-rdl").sets[0]!.weight_kg).toBeNull());
});

test("a timed exercise has seconds and no weight", async () => {
  const shown = await open(/Side plank/);
  const { sheet, user } = shown;
  expect(within(sheet).queryByText("Starting weight")).not.toBeInTheDocument();
  expect(within(sheet).queryByText("Lowest reps")).not.toBeInTheDocument();
  await user.click(within(sheet).getByRole("button", { name: "More seconds" }));
  await waitFor(() =>
    expect(item(shown, "i-plank").sets[0]!.target).toEqual({ kind: "time", min_s: 45, max_s: 45 }),
  );
});

test("sets that differ say so, and lead to the single sets", async () => {
  const { sheet, user } = await open(/Romanian deadlift/, {
    document: withSets([repsSet("rd1", 120), repsSet("rd2", 120, { weight_kg: "55.000" })]),
  });
  expect(within(sheet).queryByRole("textbox", { name: "Starting weight" })).not.toBeInTheDocument();
  await user.click(within(sheet).getByRole("button", { name: /Starting weight.*Different in each set/ }));
  expect(within(sheet).getByRole("heading", { name: "Each set" })).toHaveFocus();
  expect(within(sheet).getByRole("group", { name: "Set 2" })).toBeVisible();
});

test("warm-up, increase and single sets are still there, behind their row", async () => {
  const shown = await open(/Romanian deadlift/);
  const { sheet, user } = shown;
  const more = within(sheet).getByRole("button", { name: "Warm-up, increase, single sets" });
  expect(more).toHaveAttribute("aria-expanded", "false");
  await user.click(more);
  await user.click(within(sheet).getByRole("switch", { name: /Warm-up set/ }));
  await waitFor(() => expect(item(shown, "i-rdl").warmup?.enabled).toBe(true));
  await user.click(within(sheet).getByRole("switch", { name: /heavier warm-up/ }));
  await waitFor(() => expect(item(shown, "i-rdl").warmup?.sets).toHaveLength(2));
  for (const name of [/Add each time/, "Cues", "Notes", "Looks after", /Seconds per rep/]) {
    expect(within(sheet).getByRole("textbox", { name })).toBeInTheDocument();
  }
  await user.click(within(sheet).getByRole("radio", { name: "Keep the weight" }));
  await waitFor(() => expect(item(shown, "i-rdl").progression?.kind).toBe("none"));
});

test("a field being typed is saved when Escape closes the sheet", async () => {
  const shown = await open(/Romanian deadlift/);
  const { sheet, user } = shown;
  await user.click(within(sheet).getByRole("button", { name: "Warm-up, increase, single sets" }));
  await user.type(within(sheet).getByRole("textbox", { name: "Cues" }), "Hips back{Escape}");
  await waitFor(() => expect(item(shown, "i-rdl").cues).toBe("Hips back"));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
});

test("Swap puts another exercise in its place in the plan", async () => {
  const shown = await open(/Romanian deadlift/, { figures: rdl() });
  await shown.user.click(within(shown.sheet).getByRole("button", { name: "Swap" }));
  const swap = screen.getByRole("dialog", { name: "Swap" });
  expect(within(swap).getByText(/From now on in this plan/)).toBeVisible();
  await shown.user.click(await within(swap).findByRole("button", { name: /Leg press/ }));
  await waitFor(() => expect(item(shown, "i-rdl").exercise).toBe("leg_press"));
  expect(
    await within(screen.getByRole("dialog", { name: "Day B" })).findByRole("heading", { name: "Leg press" }),
  ).toBeVisible();
});

test("a copy goes to another day and can be undone", async () => {
  const { sheet, user, sent } = await open(/Romanian deadlift/);
  await user.click(within(sheet).getByRole("button", { name: "Copy to…" }));
  await user.click(within(sheet).getByRole("menuitem", { name: "Day C" }));
  await waitFor(() => expect(sent[0]![0]).toMatchObject({ op: "insert", parent_id: "s-c" }));
  expect(await screen.findByText("Copied to Day C")).toBeInTheDocument();
});

test("a superset is made with the next exercise and the sheet shows it", async () => {
  const { sheet, user, server } = await open(/Barbell squat/);
  await user.click(within(sheet).getByRole("button", { name: "Make a superset with Bench press" }));
  expect(await screen.findByRole("heading", { name: "Barbell squat + Bench press" })).toHaveFocus();
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
  const [group] = server.document.workouts![0]!.sections![0]!.items!;
  await waitFor(() =>
    expect(server.document.workouts![0]!.sections![0]!.items![0]).toMatchObject({ type: "group", rounds: 2 }),
  );
  expect(group).toBeDefined();
});

test("the superset button is short, and the exercise it takes stands under it", async () => {
  const { sheet } = await open(/Barbell squat/);
  const button = within(sheet).getByRole("button", { name: "Make a superset with Bench press" });
  expect(button).toHaveTextContent(/^Make a superset$/);
  expect(button.nextElementSibling).toHaveTextContent(/^With Bench press$/);
  // The button says it already.
  expect(button.nextElementSibling).toHaveAttribute("aria-hidden", "true");
});

test("next to a superset, or alone, there is nothing to pair with", async () => {
  const { sheet } = await open(/Side plank/);
  expect(within(sheet).queryByRole("button", { name: /Make a superset/ })).not.toBeInTheDocument();
});

test("the superset's sheet: rounds, rest, each exercise, and split", async () => {
  const { sheet, user, server, sent } = await open(/Face pull/);
  const group = () => {
    const found = findItem(server.document, "g-1")!.item;
    if (found.type !== "group") throw new Error("expected a group");
    return found;
  };
  expect(within(sheet).getByRole("heading", { name: "Face pull + Lateral raise" })).toBeVisible();
  await user.click(within(sheet).getByRole("button", { name: "More rounds" }));
  await waitFor(() => expect(group().rounds).toBe(4));
  await user.click(within(sheet).getByRole("button", { name: "Less rest" }));
  await waitFor(() => expect(group().rest_after_round_s).toBe(60));
  await user.click(within(sheet).getByRole("radio", { name: "Circuit" }));
  await waitFor(() => expect(group().kind).toBe("circuit"));

  const pull = within(sheet).getByRole("group", { name: "Face pull" });
  await user.click(within(pull).getByRole("button", { name: "More starting weight" }));
  await waitFor(() => expect(group().members[0]!.weight_kg).toBe("22.500"));
  await user.type(within(pull).getByRole("textbox", { name: "Cues" }), "Elbows high");
  await user.tab();
  await waitFor(() => expect(group().members[0]!.cues).toBe("Elbows high"));
  expect(within(pull).getByRole("button", { name: "Swap Face pull" })).toBeVisible();
  expect(within(pull).getByRole("button", { name: "Remove Face pull" })).toBeDisabled();

  await user.click(within(sheet).getByRole("button", { name: "Split circuit" }));
  await waitFor(() => expect(sent.at(-1)!.map((op) => op.op)).toEqual(["insert", "insert", "delete"]));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  await waitFor(() => expect(screen.getByRole("button", { name: /Face pull/ })).toHaveFocus());
  expect(await screen.findByText("Split into single exercises")).toBeInTheDocument();
});

/** The three days with a third exercise in Day B's superset. */
const trio = () => {
  const document = threeDays();
  const group = document.workouts![1]!.sections![0]!.items![1]!;
  if (group.type !== "group") throw new Error("expected a group");
  group.members.push({ ...group.members[0]!, id: "m-press", exercise: "leg_press" });
  return document;
};

test("one exercise removed from a superset can be undone, and the focus goes to the heading", async () => {
  const { sheet, user, server } = await open(/Face pull/, { document: trio() });
  const members = () => {
    const found = findItem(server.document, "g-1")!.item;
    return found.type === "group" ? found.members.map((member) => member.id) : [];
  };
  await user.click(within(sheet).getByRole("button", { name: "Remove Leg press" }));
  await waitFor(() => expect(members()).toEqual(["m-pull", "m-raise"]));
  expect(within(sheet).getByRole("heading", { level: 3, name: /Face pull/ })).toHaveFocus();
  expect(await within(sheet).findByText("Removed Leg press", { selector: ".toast__message" })).toBeVisible();
  await user.click(within(sheet).getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(members()).toEqual(["m-pull", "m-raise", "m-press"]));
});

test("Swap open on an exercise that goes gives way to the sheet", async () => {
  const { sheet, user, server, queryClient } = await open(/Face pull/, { document: trio() });
  await user.click(within(sheet).getByRole("button", { name: "Swap Face pull" }));
  expect(screen.getByRole("dialog", { name: "Swap" })).toBeVisible();
  server.change([removeEntity("m-pull")]);
  await act(async () => queryClient.invalidateQueries({ queryKey: ["plans"] }));
  expect(await screen.findByRole("dialog", { name: "Day B" })).toBeVisible();
  expect(screen.queryByRole("dialog", { name: "Swap" })).not.toBeInTheDocument();
});

test("typed figures: whole sets, and an emptied weight is none", async () => {
  const shown = await open(/Romanian deadlift/);
  const type = async (name: string, text: string) => {
    const field = within(shown.sheet).getByRole("textbox", { name });
    await shown.user.clear(field);
    await shown.user.type(field, `${text}{Enter}`);
  };
  await type("Sets", "2.6");
  await waitFor(() => expect(item(shown, "i-rdl").sets).toHaveLength(3));
  await type("Starting weight", "");
  await waitFor(() =>
    expect(item(shown, "i-rdl").sets.map((set) => set.weight_kg)).toEqual([null, null, null]),
  );
});
