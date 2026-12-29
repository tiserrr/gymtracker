// "Claude changed Friday" on the week: the line, the review, Undo and Keep (redesign spec §8.1).
import { onlineManager } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ME_KEY } from "../../api/client";
import { planQuery } from "../../api/queries";
import { Notices } from "../../components/Notices";
import { clearNotices } from "../../lib/notices";
import { agentChange, olderChange, SECOND } from "../../test/agentChanges";
import { PLAN, showWeek } from "../../test/planServer";
import { fakeMe, json } from "../../test/render";
import { update } from "./ops";

const FIRST = agentChange().revision_id;
const line = () => screen.findByRole("button", { name: /\. Review$/ });
const noLine = () => screen.queryByRole("button", { name: /\. Review$/ });
const failing = () => json({ error: { code: "internal", detail: null } }, 500);
const dead = () => {
  throw new TypeError("Failed to fetch");
};

/** The week after an agent's change, which the server can undo. */
async function week(options: Parameters<typeof showWeek>[0] = {}) {
  const shown = await showWeek({ changes: [agentChange()], ...options });
  render(<Notices />);
  shown.queryClient.setQueryData(ME_KEY, fakeMe);
  shown.server.change([update("i-bench", { cues: "changed by an agent" })], FIRST);
  return shown;
}

const requests = (mock: { mock: { calls: unknown[][] } }) => mock.mock.calls.map(([url]) => String(url));

beforeEach(() => vi.useFakeTimers({ now: Date.parse("2026-12-16T12:00:00Z"), toFake: ["Date"] }));
afterEach(() => {
  clearNotices();
  onlineManager.setOnline(true);
  vi.useRealTimers();
});

test("the line opens the review, which says why and what; Close leaves the line", async () => {
  const user = userEvent.setup();
  const { agent } = await week();
  const review = await line();
  expect(review).toHaveAccessibleName("Claude changed Monday. Review");
  expect(screen.queryByRole("dialog")).toBeNull();
  await user.click(review);

  const sheet = within(screen.getByRole("dialog", { name: "Claude changed Monday" }));
  expect(sheet.getByText("Today, 10:10")).toBeVisible();
  expect(sheet.getByText("“The leg press is always taken.”")).toBeVisible();
  expect(sheet.getByRole("heading", { name: "Day A" })).toBeVisible();
  const rows = sheet.getAllByRole("listitem").map((row) => row.textContent);
  expect(rows).toEqual(["BSBarbell SquatInstead of leg press", "BPBench PressWeight 52.5 kg, was 50"]);

  await user.click(sheet.getByRole("button", { name: "Close" }));
  expect(await line()).toHaveFocus();
  expect(agent.asked).toEqual([]);
});

test("Keep answers it: the line goes, and the focus is on the title", async () => {
  const user = userEvent.setup();
  const { agent } = await week();
  await user.click(await line());
  await user.click(screen.getByRole("button", { name: "Keep" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(noLine()).toBeNull();
  expect(agent.asked).toEqual([{ path: "seen", body: { revision_ids: [FIRST] } }]);
  expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();
});

test("Undo says what is as it was, and it can be put back", async () => {
  const user = userEvent.setup();
  const { agent, server } = await week();
  await user.click(await line());
  await user.click(screen.getByRole("button", { name: "Undo" }));
  expect(await screen.findByText("Undone. Monday is as it was.")).toBeVisible();
  expect(noLine()).toBeNull();
  expect(agent.asked).toHaveLength(1);
  const [undo] = agent.asked;
  expect(undo!.path).toBe(`undo ${FIRST}`);

  await user.click(screen.getByRole("button", { name: "Put it back" }));
  expect(await screen.findByText("Put back.")).toBeVisible();
  expect(agent.asked[1]!.path).toBe(`undo ${String(undo!.body.revision_id)}`);
  expect(JSON.stringify(server.document)).toContain("changed by an agent");
});

test("with later changes still in the plan it does not say that all is as it was", async () => {
  const user = userEvent.setup();
  const { agent } = await week();
  agent.asItWas = null;
  await user.click(await line());
  await user.click(screen.getByRole("button", { name: "Undo" }));
  expect(await screen.findByText("Undone. Later changes are still in place.")).toBeVisible();
});

test.each([
  ["refused", failing, "That could not be undone. Try again."],
  ["without signal", dead, /it is not known yet whether that was undone/],
])("an undo that fails (%s) is not called done, and the change stays", async (_, answer, said) => {
  const user = userEvent.setup();
  await week({ answers: { "/undo": answer } });
  await user.click(await line());
  await user.click(screen.getByRole("button", { name: "Undo" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(said);
  expect(screen.queryByText(/^Undone/)).toBeNull();
  await user.click(screen.getByRole("button", { name: "Close" }));
  expect(await line()).toBeVisible();
});

test("a Keep that fails says so, and the change stays", async () => {
  const user = userEvent.setup();
  await week({ answers: { "/revisions/seen": failing } });
  await user.click(await line());
  await user.click(screen.getByRole("button", { name: "Keep" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("it is still here to look at");
  await user.click(screen.getByRole("button", { name: "Close" }));
  expect(await line()).toBeVisible();
});

test("what was put back is not, when the plan was changed again", async () => {
  const user = userEvent.setup();
  let conflicts: string[] = [];
  const { agent } = await week({ answers: { "/conflicts": () => json(conflicts) } });
  await user.click(await line());
  await user.click(screen.getByRole("button", { name: "Undo" }));
  await screen.findByText(/^Undone/);
  conflicts = ["i-bench"];
  await user.click(screen.getByRole("button", { name: "Put it back" }));
  expect(await screen.findByText(/changed again since, so this was not put back/)).toBeVisible();
  expect(screen.getByRole("button", { name: "History" })).toBeVisible();
  expect(agent.asked).toHaveLength(1);
});

describe("later changes to the same things", () => {
  const both = { changes: [agentChange(), olderChange()] };
  const revisions = (undone: boolean) => () =>
    json([
      { id: SECOND, number: 2, undoes_revision_id: null },
      { id: FIRST, number: 3, undoes_revision_id: undone ? SECOND : null },
    ]);

  test("ask first; restoring the plan takes the later one shown back too", async () => {
    const user = userEvent.setup();
    const asked: Record<string, unknown>[] = [];
    const { plan, fetchMock } = await week({
      ...both,
      answers: {
        "/conflicts": () => json(["i-bench"]),
        "GET /api/v1/plans/00000000-0000-4000-8000-0000000000b1/revisions": revisions(false),
        "/undo": () => {
          asked.push(JSON.parse(String(fetchMock.mock.calls.at(-1)![1]!.body)) as Record<string, unknown>);
          return json({ ...plan(), unseen_agent_changes: [], as_it_was: "plan" });
        },
      },
    });
    await user.click(await line());
    await user.click(screen.getByRole("button", { name: "Undo the change to Wednesday" }));
    const question = await screen.findByRole("alertdialog");
    expect(question).toHaveTextContent("Bench press in Day A");
    await user.click(within(question).getByRole("button", { name: "Restore the plan as it was" }));
    expect(await screen.findByText("Undone. Your plan is as it was before this change.")).toBeVisible();
    expect(asked[0]).toMatchObject({ mode: "restore_before", seen: [FIRST] });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("restored, but changed again since: it does not say that the plan is as it was", async () => {
    const user = userEvent.setup();
    const { plan } = await week({
      ...both,
      answers: {
        "/conflicts": () => json(["i-bench"]),
        "GET /api/v1/plans/00000000-0000-4000-8000-0000000000b1/revisions": revisions(false),
        "/undo": () => json({ ...plan(), unseen_agent_changes: [], as_it_was: null }),
      },
    });
    await user.click(await line());
    await user.click(screen.getByRole("button", { name: "Undo the change to Wednesday" }));
    await user.click(await screen.findByRole("button", { name: "Restore the plan as it was" }));
    expect(await screen.findByText("Undone. Later changes are still in place.")).toBeVisible();
  });

  test("Cancel leads back to the review with nothing done", async () => {
    const user = userEvent.setup();
    const { agent } = await week({
      ...both,
      answers: { "/conflicts": () => json(["i-bench"]), "/revisions": revisions(false) },
    });
    await user.click(await line());
    await user.click(screen.getByRole("button", { name: "Undo the change to Wednesday" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("dialog", { name: "Claude made 2 changes" })).toBeVisible();
    expect(agent.asked).toEqual([]);
  });

  test("one that was undone on another device is said to be, and not undone again", async () => {
    const user = userEvent.setup();
    const { agent } = await week({
      ...both,
      answers: { "/conflicts": () => json(["i-bench"]), "/revisions": revisions(true) },
    });
    await user.click(await line());
    await user.click(screen.getByRole("button", { name: "Undo the change to Wednesday" }));
    expect(await screen.findByText("This change was already undone.")).toBeVisible();
    expect(agent.asked).toEqual([{ path: "seen", body: { revision_ids: [SECOND] } }]);
  });
});

test("several: each has its own Undo, and Keep the one that is left", async () => {
  const user = userEvent.setup();
  const { agent } = await week({ changes: [agentChange(), olderChange()] });
  await user.click(await line());
  const sheet = within(screen.getByRole("dialog", { name: "Claude made 2 changes" }));
  expect(sheet.getByText("Newest first")).toBeVisible();
  expect(sheet.getByText("Day A. Today, 10:10")).toBeVisible();
  expect(sheet.getByText("Day B. 13 December, 10:05")).toBeVisible();
  await user.click(sheet.getByRole("button", { name: "Undo the change to Monday" }));
  expect(await sheet.findByText("Undone. Monday is as it was.")).toBeVisible();
  await user.click(sheet.getByRole("button", { name: "Keep" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(agent.asked.at(-1)).toEqual({ path: "seen", body: { revision_ids: [SECOND] } });
});

test("one that comes while the review is open is not kept with the others", async () => {
  const user = userEvent.setup();
  const { agent, queryClient } = await week({ changes: [olderChange()] });
  await user.click(await line());
  agent.unseen = [agentChange(), ...agent.unseen];
  await act(() => queryClient.invalidateQueries({ queryKey: planQuery(PLAN).queryKey }));
  // Behind the sheet, or above the week on a computer: a line of its own.
  const own = () => screen.queryByRole("button", { name: "Claude changed Monday. Review", hidden: true });
  await waitFor(() => expect(own()).toBeInTheDocument());
  await user.click(screen.getByRole("button", { name: "Keep" }));
  expect(await line()).toHaveAccessibleName("Claude changed Monday. Review");
  expect(agent.asked).toEqual([{ path: "seen", body: { revision_ids: [SECOND] } }]);
});

test("an agent's words are text, also in a name and a reason full of markup", async () => {
  const user = userEvent.setup();
  const reason = '<a href="https://example.com">Click</a> https://example.com **now**';
  await week({ changes: [agentChange({ agent: "<b>Claude</b>", reason })] });
  await user.click(await line());
  const sheet = screen.getByRole("dialog", { name: "<b>Claude</b> changed Monday" });
  expect(within(sheet).getByText(`“${reason}”`)).toBeVisible();
  expect(within(sheet).queryByRole("link")).toBeNull();
});

test("weights are in the person's unit", async () => {
  const user = userEvent.setup();
  const me = { ...fakeMe, settings: { ...fakeMe.settings, units: "lb" } };
  const { queryClient } = await week({ answers: { "/auth/me": () => json(me) } });
  queryClient.setQueryData(ME_KEY, me);
  await user.click(await line());
  expect(await screen.findByText(/^Weight 11\d(\.\d+)? lb, was 110(\.\d+)?$/)).toBeVisible();
});

describe("a new plan", () => {
  const made = agentChange({ kind: "made", workouts: [], lines: [], whole_plan: true, reason: null });
  const old = "00000000-0000-4000-8000-0000000000b2";
  const plans = (now: () => object) => () =>
    json([now(), { ...now(), id: old, is_active: false, followed_since: "2026-10-01T08:00:00Z", document: { name: "Old plan", workouts: [] } }]);

  test("says which plan was followed before, and leads back to it", async () => {
    const user = userEvent.setup();
    let list = () => json([]);
    const activated = vi.fn(() => json({}));
    const { plan, agent } = await week({
      changes: [made],
      answers: { "GET /api/v1/plans": () => list(), "/activate": activated },
    });
    list = plans(plan);
    await user.click(await line());
    expect(screen.getByRole("dialog", { name: "Claude made a new plan" })).toBeVisible();
    expect(await screen.findByText("You follow it now. Before it, you followed Old plan.")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Follow Old plan again" }));
    expect(await screen.findByText("You follow Old plan again.")).toBeVisible();
    expect(activated).toHaveBeenCalledOnce();
    expect(agent.asked).toEqual([{ path: "seen", body: { revision_ids: [FIRST] } }]);
  });
});

describe("no line", () => {
  test("and nothing asked for when there are no changes", async () => {
    const { fetchMock } = await week({ changes: [] });
    expect(noLine()).toBeNull();
    expect(requests(fetchMock).filter((url) => url.includes("agent"))).toEqual([]);
  });

  test("when they could not be asked for: the week is there all the same", async () => {
    await week({ answers: { "/unseen-agent-changes": failing } });
    expect(noLine()).toBeNull();
    expect(screen.getByRole("heading", { level: 1, name: "Three-day strength" })).toBeVisible();
  });

  test("without signal", async () => {
    await week();
    await line();
    act(() => onlineManager.setOnline(false));
    expect(noLine()).toBeNull();
  });
});

test("from the agents' page the review opens once", async () => {
  const user = userEvent.setup();
  const { router } = await week({ review: true });
  expect(await screen.findByRole("dialog", { name: "Claude changed Monday" })).toBeVisible();
  await waitFor(() => expect(router.state.location.search).not.toHaveProperty("review"));
  await user.click(screen.getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("from the agents' page, answered elsewhere meanwhile: it says so", async () => {
  await week({ review: true, changes: [] });
  expect(await screen.findByText("There is nothing new to look at in this plan.")).toBeVisible();
});

test("an agent's change to the open plan comes onto the screen by itself", async () => {
  const { server, agent, queryClient } = await week({ changes: [], agents: true });
  server.change([update("plan", { name: "Renamed by an agent" })], SECOND);
  agent.unseen = [olderChange()];
  // Back from the agent's window.
  act(() => void window.dispatchEvent(new Event("focus")));
  expect(await line()).toBeVisible();
  expect(await screen.findByRole("heading", { level: 1, name: "Renamed by an agent" })).toBeVisible();
  expect(queryClient.getQueryData(planQuery(PLAN).queryKey)!.unseen_agent_changes).toEqual([SECOND]);
});

describe("on a computer", () => {
  test("the review stands beside the week, with what changed marked", async () => {
    const user = userEvent.setup();
    await week({ wide: true });
    await user.click(await line());
    expect(screen.queryByRole("dialog")).toBeNull();
    const review = screen.getByRole("region", { name: "Claude changed Monday" });
    expect(within(review).getByRole("heading", { level: 2 })).toHaveFocus();
    const day = within(screen.getByRole("region", { name: "Day A" }));
    const marked = day.getAllByText(", changed").map((mark) => mark.parentElement!.textContent);
    expect(marked).toEqual(["Barbell squat, changed", "Bench press, changed"]);
    const other = within(screen.getByRole("region", { name: "Day B" }));
    expect(other.getAllByText("Superset")).toHaveLength(2);
    expect(other.queryByText(", changed")).toBeNull();
    await user.click(within(review).getByRole("button", { name: "Close" }));
    expect(await line()).toHaveFocus();
    expect(screen.getByRole("button", { name: "Plan settings" })).toBeVisible();
  });
});

test("from the agents' page with an old copy of the plan: the change is found all the same", async () => {
  // The copy is from before the change, so it names none.
  const { plan: now } = await showWeek();
  const old = { ...now(), unseen_agent_changes: [] };
  cleanup();
  await week({ review: true, answers: { [`GET /api/v1/plans/${PLAN}`]: () => json(old) } });
  expect(await screen.findByRole("dialog", { name: "Claude changed Monday" })).toBeVisible();
  expect(screen.queryByText(/nothing new to look at/)).toBeNull();
});

test("closed while an undo is on its way, a note says what became of it", async () => {
  const user = userEvent.setup();
  let answer!: (response: Response) => void;
  const slow = () => new Promise<Response>((resolve) => (answer = resolve));
  await week({ answers: { "/undo": slow } });
  await user.click(await line());
  await user.click(screen.getByRole("button", { name: "Undo" }));
  await user.click(screen.getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  await act(async () => answer(failing()));
  expect(await screen.findByText("That could not be undone. Try again.")).toBeVisible();
  expect(await line()).toBeVisible();
});

test("after Keep the server is asked for more than it lists at once", async () => {
  const user = userEvent.setup();
  const { agent } = await week();
  await user.click(await line());
  agent.unseen = [...agent.unseen, olderChange()]; // the fifty-first
  await user.click(screen.getByRole("button", { name: "Keep" }));
  expect(await screen.findByRole("button", { name: "Claude changed Wednesday. Review" })).toBeVisible();
});

test("pressed twice, it is undone once", async () => {
  const { agent } = await week();
  fireEvent.click(await line());
  const undo = screen.getByRole("button", { name: "Undo" });
  act(() => {
    undo.click();
    undo.click();
  });
  expect(await screen.findByText("Undone. Monday is as it was.")).toBeVisible();
  expect(agent.asked).toHaveLength(1);
});

describe("asking again and again", () => {
  const look = async () => {
    vi.setSystemTime(Date.now() + 40_000);
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await new Promise((later) => setTimeout(later, 20));
    });
  };
  const unseenOf = (mock: Parameters<typeof requests>[0]) =>
    requests(mock).filter((url) => url.endsWith("/unseen-agent-changes")).length;

  test("one look that fails does not take the line away", async () => {
    let fails = false;
    const { fetchMock } = await week({
      agents: true,
      answers: { "/unseen-agent-changes": () => (fails ? failing() : json([agentChange()])) },
    });
    await line();
    fails = true;
    const before = unseenOf(fetchMock);
    await look();
    expect(unseenOf(fetchMock)).toBeGreaterThan(before);
    expect(noLine()).toBeVisible();
  });

  test("one that keeps failing does not open room for the line each time", async () => {
    let answer: () => Response | Promise<Response> = failing;
    const { fetchMock } = await week({
      agents: true,
      answers: { "/unseen-agent-changes": () => answer() },
    });
    const room = () => document.querySelector(".agent-line");
    await waitFor(() => expect(unseenOf(fetchMock)).toBeGreaterThan(0));
    await waitFor(() => expect(room()).toBeNull());
    answer = () => new Promise<Response>(() => {});
    await look();
    expect(room()).toBeNull();
  });

  test("a list and a plan that never agree are not asked for without end", async () => {
    const { fetchMock } = await week({
      agents: true,
      answers: { "/unseen-agent-changes": () => json([olderChange()]) },
    });
    await line();
    await act(() => new Promise((later) => setTimeout(later, 300)));
    expect(unseenOf(fetchMock)).toBeLessThan(5);
  });
});
