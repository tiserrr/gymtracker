// The note after a change ("Sets: 4. Undo") and the error of one not saved: always about the latest
// change, in the open sheet, said once.
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { refused } from "../../test/planStore";
import { PLAN, showWeek, threeDays } from "../../test/planServer";
import { onItsWay } from "../../test/render";
import { applyOps, findItem, type PlanOp, removeEntity, update } from "./ops";

const PATCH = `PATCH /api/v1/plans/${PLAN}`;
const note = () => document.querySelector(".toast__message")?.textContent ?? null;
const undo = () => screen.getByRole("button", { name: "Undo" });
const press = (sheet: HTMLElement, name: string) =>
  fireEvent.click(within(sheet).getByRole("button", { name }));

async function open(name: RegExp, options?: Parameters<typeof showWeek>[0]) {
  const user = userEvent.setup();
  const shown = await showWeek(options);
  await user.click(screen.getAllByRole("button", { name })[0]!);
  return { user, ...shown, sheet: screen.getByRole("dialog") };
}
const setsOf = ({ server }: Pick<Awaited<ReturnType<typeof showWeek>>, "server">, id: string) => {
  const item = findItem(server.document, id)?.item;
  return item?.type === "exercise" ? item.sets : [];
};

const withOps = (ops: PlanOp[]) => applyOps(threeDays(), ops);

/** Everything screen readers were told, in order. */
function listen() {
  const said: string[] = [];
  const observer = new MutationObserver(() => {
    for (const region of document.querySelectorAll('[role="status"], [role="alert"]')) {
      const text = region.textContent!.trim();
      if (text && said.at(-1) !== text) said.push(text);
    }
  });
  observer.observe(document.body, { subtree: true, childList: true, characterData: true });
  return said;
}

test("a step says what it made, and Undo takes back that one step", async () => {
  const shown = await open(/Romanian deadlift/);
  press(shown.sheet, "More sets");
  expect(note()).toBe("Sets: 3");
  const button = undo();
  press(shown.sheet, "More sets");
  expect(note()).toBe("Sets: 4");
  expect(undo()).toBe(button); // the same note, so nothing flickers
  await shown.user.click(button);
  await waitFor(() => expect(setsOf(shown, "i-rdl")).toHaveLength(3));
  press(shown.sheet, "More rest");
  expect(note()).toBe("Rest: 2:15");
});

test("quick steps are said once, with the last figure", async () => {
  const { sheet } = await open(/Romanian deadlift/);
  const said = listen();
  for (let i = 0; i < 3; i++) press(sheet, "Highest reps, more");
  await waitFor(() => expect(said).toEqual(["Highest reps: 13"]), { timeout: 2000 });
});

test("another change takes an older note away", async () => {
  const { sheet, user, sent } = await open(/Romanian deadlift/);
  await user.click(within(sheet).getByRole("button", { name: "Copy to…" }));
  await user.click(within(sheet).getByRole("menuitem", { name: "Day C" }));
  expect(note()).toBe("Copied to Day C");
  await user.click(within(sheet).getByRole("button", { name: "Warm-up, increase, single sets" }));
  await user.click(within(sheet).getByRole("switch", { name: /Warm-up set/ }));
  expect(note()).toBeNull();
  await waitFor(() => expect(sent).toHaveLength(2));
  expect(note()).toBeNull();
});

test("a figure typed again as it was changes nothing, so the note stays", async () => {
  const { sheet, user } = await open(/Romanian deadlift/);
  press(sheet, "More sets");
  const rest = within(sheet).getByRole("textbox", { name: "Rest" });
  await user.clear(rest);
  await user.type(rest, "2:00{Enter}");
  expect(note()).toBe("Sets: 3");
});

test("the note is in the open sheet, where Tab reaches it, and on the page after it", async () => {
  const { sheet, user } = await open(/Romanian deadlift/);
  press(sheet, "More sets");
  expect(sheet).toContainElement(undo());
  expect(undo()).toHaveAccessibleDescription("Sets: 3");
  within(sheet).getByRole("button", { name: "Close" }).focus();
  await user.tab({ shift: true });
  expect(undo()).toHaveFocus(); // the last thing in the sheet
  await user.click(within(sheet).getByRole("button", { name: "Close" }));
  expect(note()).toBe("Sets: 3");
  expect(screen.getAllByRole("button", { name: "Undo" })).toHaveLength(1);
});

test("a change that was not saved says so in the open sheet, and its note goes", async () => {
  const { sheet, user } = await open(/Barbell squat/, {
    answers: { [PATCH]: () => refused("internal", 500) },
  });
  await user.click(within(sheet).getByRole("button", { name: "Make a superset with Bench press" }));
  const alert = await within(screen.getByRole("dialog")).findByRole("alert");
  expect(alert).toHaveTextContent("That change was not saved. Reload, then try again.");
  expect(screen.getAllByRole("alert")).toHaveLength(1);
  expect(note()).toBeNull();
  // The sheet is back at the exercise it was made from.
  expect(within(screen.getByRole("dialog")).getByRole("heading", { name: "Barbell squat" })).toHaveFocus();
  // Read there, it does not come again on the page.
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

test("a failed save in the settings says so there", async () => {
  const user = userEvent.setup();
  await showWeek({ answers: { [PATCH]: () => refused("internal", 500) } });
  await user.click(screen.getByRole("button", { name: "Edit" }));
  await user.click(screen.getByRole("button", { name: "Plan settings" }));
  const dialog = screen.getByRole("dialog");
  await user.click(within(dialog).getByRole("radio", { name: "Rotation" }));
  expect(await within(dialog).findByRole("alert")).toBeVisible();
  expect(screen.getAllByRole("alert")).toHaveLength(1);
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

test("a save that fails late leaves the note of the change after it", async () => {
  const first = onItsWay({ error: { code: "internal", detail: null } });
  let patches = 0;
  const { sheet } = await open(/Romanian deadlift/, {
    answers: {
      [PATCH]: async () =>
        patches++ === 0
          ? first.answer().then(() => refused("internal", 500))
          : new Promise<Response>(() => {}),
    },
  });
  press(sheet, "More sets");
  press(sheet, "More rest");
  await act(async () => first.arrive());
  await screen.findByRole("alert");
  expect(note()).toBe("Rest: 2:15");
});

test("the note stays while the pointer is on it, then has its time again", async () => {
  const { sheet } = await open(/Romanian deadlift/);
  vi.useFakeTimers();
  try {
    press(sheet, "More sets");
    const region = document.querySelector(".toast-region")!;
    await act(async () => vi.advanceTimersByTime(5000));
    fireEvent.mouseEnter(region);
    await act(async () => vi.advanceTimersByTime(20_000));
    expect(note()).toBe("Sets: 3");
    fireEvent.mouseLeave(region);
    await act(async () => vi.advanceTimersByTime(5900));
    expect(note()).toBe("Sets: 3");
    await act(async () => vi.advanceTimersByTime(200));
    expect(note()).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

test("a superset says what it left out, and only what was there", async () => {
  const shown = await open(/Barbell squat/);
  await shown.user.click(within(shown.sheet).getByRole("button", { name: /Make a superset/ }));
  expect(note()).toBe("Superset made. Differences between sets left out.");
  shown.unmount();

  const plain = await open(/Barbell squat/, {
    document: withOps([removeEntity("sq2")]),
  });
  await plain.user.click(within(plain.sheet).getByRole("button", { name: /Make a superset/ }));
  expect(note()).toBe("Superset made");
  plain.unmount();

  const full = await open(/Barbell squat/, {
    document: withOps([
      removeEntity("sq2"),
      update("i-squat", { warmup: { enabled: true, sets: [{ percent: 40, reps: 10 }] } }),
      update("i-bench", { notes: "Second hole", cues: "Shoulders back" }),
    ]),
  });
  await full.user.click(within(full.sheet).getByRole("button", { name: /Make a superset/ }));
  expect(note()).toBe("Superset made. Warm-up and notes left out.");
});

test("when the workout of open settings goes, the note is on the page", async () => {
  const user = userEvent.setup();
  const { server, queryClient } = await showWeek();
  await user.click(screen.getByRole("button", { name: "Edit" }));
  await user.click(screen.getByRole("button", { name: "Move Bench press up" }));
  await user.click(screen.getAllByRole("button", { name: /Workout settings/ })[2]!);
  server.change([removeEntity("w-c")]);
  await act(async () => queryClient.invalidateQueries({ queryKey: ["plans"] }));
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  await user.click(screen.getByRole("button", { name: /^Barbell squat/ }));
  await user.click(screen.getByRole("button", { name: "Remove from Day A" }));
  expect(note()).toBe("Removed Barbell squat");
});

test("Undo of a change that is not known yet says so until it is done", async () => {
  const shown = await open(/Romanian deadlift/);
  const answered = fetch;
  vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    press(shown.sheet, "More sets");
    await act(async () => void (await vi.advanceTimersByTimeAsync(100)));
    fireEvent.click(undo());
    expect(note()).toBe("Putting it back");
    await act(async () => void (await vi.advanceTimersByTimeAsync(30_000)));
    expect(note()).toBe("Putting it back");
    vi.stubGlobal("fetch", answered);
    await act(async () => void (await vi.advanceTimersByTimeAsync(41_000)));
    expect(setsOf(shown, "i-rdl")).toHaveLength(2);
    expect(shown.server.revision).toBe(3);
  } finally {
    vi.useRealTimers();
  }
});
