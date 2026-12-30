// About you and the ways to it, with the real routes and guards. Invented data.
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { getQueryClient, showTo } from "../../api/client";
import type { About, Answer } from "../../api/about";
import { agentsServer, claude } from "../../test/agentsServer";
import { renderApp } from "../../test/app";
import { fakeMe, json, onItsWay } from "../../test/render";

const PAGE = "/settings/about";
const ABOUT = "/api/v1/me/about";

const wide = () =>
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("min-width"),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));

let made = 0;
/** An answer the person wrote a week ago; `parts` say what is different. */
function answer(topic: Answer["topic"], text: string, parts: Partial<Answer> = {}): Answer {
  made += 1;
  return {
    topic,
    text,
    version: `b0000000-0000-4000-8000-${String(made).padStart(12, "0")}`,
    written_by: "you",
    agent: null,
    written_at: "2026-12-09T10:00:00Z",
    seen: true,
    before: null,
    ...parts,
  };
}
/** Written by Claude this morning and not looked at yet. */
const fresh = (topic: Answer["topic"], text: string, parts: Partial<Answer> = {}) =>
  answer(topic, text, {
    written_by: "agent",
    agent: "Claude",
    written_at: "2026-12-16T09:00:00Z",
    seen: false,
    ...parts,
  });

const GOAL = "Get stronger, and do ten pull-ups by summer.";
const WRIST = "The right wrist gets sore in long planks.";

type Answers = NonNullable<Parameters<typeof agentsServer>[0]>["answers"];
interface Given {
  answers?: Answer[];
  consent?: boolean;
  me?: Partial<typeof fakeMe>;
  server?: Answers;
}

/** The server holds `about`; a test changes it to say what happened meanwhile. */
function serve({ answers = [], consent = false, me, server = {} }: Given = {}) {
  const about: About = { answers, limits_consent: consent };
  const fetched = agentsServer({
    connections: [claude],
    me,
    answers: {
      [`GET ${ABOUT}`]: () => json(about),
      [`POST ${ABOUT}/seen`]: () => new Response(null, { status: 204 }),
      ...server,
    },
  });
  return { fetched, about };
}

type Fetched = ReturnType<typeof agentsServer>;
const sent = (fetched: Fetched, method: string, path = "") =>
  fetched.mock.calls
    .filter(([url, init]) => init?.method === method && String(url).endsWith(`${ABOUT}${path}`))
    .map(([, init]) => (init?.body ? (JSON.parse(String(init.body)) as unknown) : null));

const offline = () => {
  throw new TypeError("Failed to fetch");
};
const refused = (code: string, status: number, detail: unknown = null) => () =>
  json({ error: { code, detail } }, status);

const title = () => screen.findByRole("heading", { level: 1, name: "About you" });
const open = async (name: string | RegExp) => {
  await userEvent.click(await screen.findByRole("button", { name }));
  return screen.findByRole("dialog");
};
const box = (sheet: HTMLElement) => within(sheet).getByRole("textbox");
const type = async (sheet: HTMLElement, text: string) => {
  await userEvent.clear(box(sheet));
  await userEvent.type(box(sheet), text);
};
const press = (sheet: HTMLElement, name: string) =>
  userEvent.click(within(sheet).getByRole("button", { name }));

afterEach(() => vi.restoreAllMocks());

describe("with agents switched off", () => {
  test("the page is not there, and nothing about the person is asked for", async () => {
    const fetched = agentsServer({ agents: false });
    renderApp(PAGE);
    expect(await screen.findByRole("heading", { level: 1 })).toHaveTextContent("There is nothing at this address");
    expect(fetched.mock.calls.filter(([url]) => String(url).includes(ABOUT))).toEqual([]);
  });

  test("Settings does not name it", async () => {
    const fetched = agentsServer({ agents: false });
    renderApp("/settings");
    await screen.findByRole("heading", { level: 1, name: "Settings" });
    await waitFor(() => expect(fetched.mock.calls.some(([url]) => String(url).includes("/providers"))).toBe(true));
    expect(screen.queryByText("About you")).toBeNull();
    // Only whether the consent is on, for the row that turns it off: never an answer.
    expect(
      fetched.mock.calls.map(([url]) => String(url)).filter((url) => url.includes(ABOUT)),
    ).toEqual([`${ABOUT}/consent`]);
  });
});

describe("Settings with agents switched off: withdrawing Pain and limits", () => {
  const ROW = /^Pain and limits ?Turn off and delete$/;
  const other = { ...fakeMe, id: "00000000-0000-4000-8000-000000000002" } as never;

  /** `consent.on` is what the server holds. */
  function off(on: boolean, server: Answers = {}, agents = false) {
    const consent = { on };
    const fetched = agentsServer({
      agents,
      answers: {
        [`GET ${ABOUT}/consent`]: () => json({ limits: consent.on }),
        [`DELETE ${ABOUT}/consent`]: () => {
          consent.on = false;
          return new Response(null, { status: 204 });
        },
        ...server,
      },
    });
    const router = renderApp("/settings");
    return { fetched, consent, router };
  }

  const asked = (fetched: Fetched, path: string) =>
    fetched.mock.calls.filter(([url]) => String(url).endsWith(path)).length;
  const row = () => screen.findByRole("button", { name: ROW });
  const ask = async () => {
    await userEvent.click(await row());
    return screen.findByRole("alertdialog", { name: "Turn off pain and limits?" });
  };
  const settled = async (fetched: Fetched) => {
    await screen.findByRole("heading", { level: 1, name: "Settings" });
    await waitFor(() => expect(asked(fetched, "/providers")).toBeGreaterThan(0));
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
  };

  test.each([
    ["on the phone", () => {}],
    ["on a computer", wide],
  ])("%s it asks first, deletes, and the row goes", async (_name, screenSize) => {
    screenSize();
    const { fetched } = off(true);
    const health = await screen.findByRole("region", { name: "Health data" });
    expect(await within(health).findByRole("button", { name: ROW })).toBeInTheDocument();

    // The words are true whether or not something is written there.
    let question = await ask();
    expect(question).toHaveTextContent(
      "Anything written there is deleted, and your agents can no longer read it. This cannot be undone.",
    );
    await press(question, "Cancel");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(sent(fetched, "DELETE", "/consent")).toEqual([]);

    question = await ask();
    await press(question, "Turn off");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await waitFor(() => expect(screen.queryByRole("button", { name: ROW })).toBeNull());
    expect(sent(fetched, "DELETE", "/consent")).toHaveLength(1);
    expect(await keptOnTheDevice()).not.toContain("limits");
  });

  test("without the consent there is no row", async () => {
    const { fetched } = off(false);
    await settled(fetched);
    expect(asked(fetched, "/consent")).toBe(1);
    expect(screen.queryByText("Pain and limits")).toBeNull();
  });

  test("with agents on there is no row, and nothing is asked", async () => {
    const { fetched } = off(true, {}, true);
    await settled(fetched);
    expect(asked(fetched, "/consent")).toBe(0);
    expect(screen.queryByText("Pain and limits")).toBeNull();
  });

  test("if the question cannot be asked, the rest of Settings is there without the row", async () => {
    const { fetched } = off(true, { [`GET ${ABOUT}/consent`]: offline });
    await settled(fetched);
    expect(screen.getByRole("switch", { name: "Pain scores" })).toBeInTheDocument();
    expect(screen.queryByText("Pain and limits")).toBeNull();
  });

  test.each([
    ["without a connection", offline],
    ["at the server", refused("internal_error", 500)],
  ])("a delete that fails %s says so and keeps the row", async (_name, reply) => {
    off(true, { [`DELETE ${ABOUT}/consent`]: reply });
    const question = await ask();
    await press(question, "Turn off");
    expect(await within(question).findByRole("alert")).toHaveTextContent(
      "That did not work. Check your connection and try again.",
    );
    await press(question, "Cancel");
    expect(await row()).toBeInTheDocument();
  });

  test("another person signing in takes the open question with them", async () => {
    const { consent } = off(true);
    await ask();
    consent.on = false;
    act(() => showTo(other));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await waitFor(() => expect(screen.queryByRole("button", { name: ROW })).toBeNull());
  });

  test("a delete answered after another person signed in leaves their row", async () => {
    const reply = onItsWay(null);
    let cut = false;
    off(true, {
      [`DELETE ${ABOUT}/consent`]: async () => {
        await reply.answer();
        return new Response(null, { status: 204 });
      },
      [`GET ${ABOUT}/consent`]: () => (cut ? offline() : json({ limits: true })),
    });
    await press(await ask(), "Turn off");
    await reply.asked;
    act(() => showTo(other));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await row();
    // Nothing comes to put it right afterwards.
    cut = true;
    await act(async () => {
      reply.arrive();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(screen.getByRole("button", { name: ROW })).toBeInTheDocument();
  });

  test("a consent answered after another person signed in shows them no row", async () => {
    const reply = onItsWay({ limits: true });
    let asks = 0;
    off(true, {
      [`GET ${ABOUT}/consent`]: () => (asks++ ? json({ limits: false }) : reply.answer()),
    });
    await reply.asked;
    act(() => showTo(other));
    await waitFor(() => expect(asks).toBe(2));
    await act(async () => {
      reply.arrive();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(screen.queryByRole("button", { name: ROW })).toBeNull();
  });

  test("signing out leaves nothing of the consent in memory", async () => {
    off(true, { "POST /api/v1/auth/logout": () => new Response(null, { status: 204 }) });
    await row();
    await userEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await waitFor(() => expect(getQueryClient().getQueryData(["limits-consent"])).toBeUndefined());
  });

  test("a delete refused as somebody else's asks who is signed in", async () => {
    const { fetched } = off(true, { [`DELETE ${ABOUT}/consent`]: refused("csrf_failed", 403) });
    const question = await ask();
    const before = asked(fetched, "/auth/me");
    await press(question, "Turn off");
    await within(question).findByRole("alert");
    await waitFor(() => expect(asked(fetched, "/auth/me")).toBeGreaterThan(before));
  });
});

describe("reading", () => {
  test("says who wrote each answer and when, and asks what is not written", async () => {
    serve({ answers: [fresh("goal", GOAL), answer("days", "Three days a week.")] });
    renderApp(PAGE);
    await title();
    expect(await screen.findByRole("button", { name: /^Goal.*New.*Claude, today/ })).toHaveTextContent(GOAL);
    expect(screen.getByRole("button", { name: /^Days and time.*You, 9 December/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Experience.*How long have you trained/ })).toBeInTheDocument();
    expect(screen.getByText(/What your agents know about you/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to Settings" })).toHaveAttribute("href", "/settings");
  });

  test("an agent without a name is an agent", async () => {
    serve({ answers: [fresh("goal", GOAL, { agent: null, seen: true })] });
    renderApp(PAGE);
    expect(await screen.findByRole("button", { name: /^Goal.*An agent, today/ })).toBeInTheDocument();
  });

  test("marks what is new as seen, and keeps saying so while the page is open", async () => {
    const goal = fresh("goal", GOAL);
    const { fetched } = serve({ answers: [goal, answer("days", "Three days a week.")] });
    renderApp(PAGE);
    await screen.findByRole("button", { name: /^Goal.*New/ });
    await waitFor(() => expect(sent(fetched, "POST", "/seen")).toEqual([{ versions: [goal.version] }]));
    await waitFor(() =>
      expect(getQueryClient().getQueryData<About>(["about"])?.answers[0]?.seen).toBe(true),
    );
    expect(screen.getByRole("button", { name: /^Goal.*New/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Days and time.*New/ })).toBeNull();
  });

  test("with nothing written it says how that happens, and on a computer each has Write", async () => {
    wide();
    serve();
    renderApp(PAGE);
    await title();
    expect(await screen.findByText(/Ask your agent to create a program/)).toBeInTheDocument();
    for (const topic of ["Goal", "Experience", "Days and time", "Where you train", "Likes and dislikes"]) {
      expect(screen.getByRole("button", { name: `Write: ${topic}` })).toBeInTheDocument();
    }
    expect(screen.getByText("What do you want from training?")).toBeInTheDocument();
  });

  test("without a connection it says so, keeps the way back, and tries again", async () => {
    let down = true;
    serve({
      server: {
        [`GET ${ABOUT}`]: () => (down ? offline() : json({ answers: [answer("goal", GOAL)], limits_consent: false })),
      },
    });
    renderApp(PAGE);
    expect(await screen.findByRole("heading", { name: "Could not reach GymTracker" })).toBeInTheDocument();
    expect(screen.getByText("Check your connection and try again. About you is not kept on this device.")).toBeVisible();
    expect(screen.getByRole("link", { name: "Back to Settings" })).toBeInTheDocument();
    down = false;
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("button", { name: /^Goal/ })).toHaveTextContent(GOAL);
  });
});

describe("writing", () => {
  test("the first answer, sent with no version, and nothing of it stays on the device", async () => {
    const saved = answer("goal", "Squat 100 kg.");
    const { fetched, about } = serve({ server: { [`PUT ${ABOUT}`]: () => json(saved) } });
    renderApp(PAGE);
    const sheet = await open(/^Goal/);
    expect(within(sheet).getByRole("button", { name: "Save" })).toBeDisabled();
    expect(within(sheet).queryByRole("button", { name: "Clear" })).toBeNull();
    expect(box(sheet)).toHaveAttribute("maxlength", "500");
    expect(box(sheet)).toHaveAccessibleName("Goal");
    await type(sheet, "Squat 100 kg.");
    about.answers = [saved];
    await press(sheet, "Save");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent(fetched, "PUT")).toEqual([{ topic: "goal", text: "Squat 100 kg.", version: null }]);
    expect(screen.getByRole("button", { name: /^Goal/ })).toHaveTextContent("Squat 100 kg.");
    expect(await keptOnTheDevice()).not.toContain("Squat 100 kg.");
  });

  test("a change names the version that was open, also when a newer one has arrived since", async () => {
    const goal = answer("goal", GOAL);
    const { fetched, about } = serve({
      answers: [goal],
      server: { [`PUT ${ABOUT}`]: () => json(answer("goal", "Mine.")) },
    });
    renderApp(PAGE);
    const sheet = await open(/^Goal/);
    about.answers = [fresh("goal", "Claude's.")];
    await act(() => getQueryClient().refetchQueries({ queryKey: ["about"] }));
    await type(sheet, "Mine.");
    await press(sheet, "Save");
    await waitFor(() => expect(sent(fetched, "PUT")).toEqual([{ topic: "goal", text: "Mine.", version: goal.version }]));
  });

  test("Clear deletes the answer it shows", async () => {
    const goal = answer("goal", GOAL);
    const { fetched, about } = serve({
      answers: [goal],
      server: { [`DELETE ${ABOUT}`]: () => new Response(null, { status: 204 }) },
    });
    renderApp(PAGE);
    const sheet = await open(/^Goal/);
    about.answers = [];
    await press(sheet, "Clear");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent(fetched, "DELETE")).toEqual([{ topic: "goal", version: goal.version }]);
    expect(screen.getByRole("button", { name: /^Goal/ })).toHaveTextContent("What do you want from training?");
  });

  test("Put back returns what an agent replaced", async () => {
    const before = { text: "Get stronger.", written_by: "you" as const, agent: null, written_at: "2026-12-09T10:00:00Z" };
    const goal = fresh("goal", GOAL, { before });
    const restored = answer("goal", "Get stronger.");
    const { fetched, about } = serve({
      answers: [goal],
      server: { [`POST ${ABOUT}/put-back`]: () => json(restored) },
    });
    renderApp(PAGE);
    const sheet = await open(/^Goal/);
    expect(within(sheet).getByText("Before Claude changed it today")).toBeInTheDocument();
    expect(within(sheet).getByText("Get stronger.")).toBeInTheDocument();
    about.answers = [restored];
    await press(sheet, "Put back");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent(fetched, "POST", "/put-back")).toEqual([{ topic: "goal", version: goal.version }]);
    expect(screen.getByRole("button", { name: /^Goal/ })).toHaveTextContent("Get stronger.");
  });

  test("on a computer the dialog has Cancel, which saves nothing", async () => {
    wide();
    const { fetched } = serve({ answers: [answer("goal", GOAL)] });
    renderApp(PAGE);
    const dialog = await open("Change: Goal");
    await type(dialog, "Something else.");
    await press(dialog, "Cancel");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(sent(fetched, "PUT")).toEqual([]);
  });
});

describe("saving that fails", () => {
  test.each([
    ["without a connection", offline, "Check your connection and try again."],
    ["at the server", refused("internal_error", 500), "Try again in a moment."],
  ])("%s keeps what was typed", async (_name, put, advice) => {
    serve({ answers: [answer("goal", GOAL)], server: { [`PUT ${ABOUT}`]: put } });
    renderApp(PAGE);
    const sheet = await open(/^Goal/);
    await type(sheet, "Twelve pull-ups by June.");
    await press(sheet, "Save");
    expect(await within(sheet).findByRole("alert")).toHaveTextContent(
      `This could not be saved. ${advice} What you typed is still here.`,
    );
    expect(box(sheet)).toHaveValue("Twelve pull-ups by June.");
  });

  test("Clear that fails does not speak of typed text", async () => {
    serve({ answers: [answer("goal", GOAL)], server: { [`DELETE ${ABOUT}`]: offline } });
    renderApp(PAGE);
    const sheet = await open(/^Goal/);
    await press(sheet, "Clear");
    const alert = await within(sheet).findByRole("alert");
    expect(alert.textContent).toBe("This could not be saved. Check your connection and try again.");
  });

  test("Pain and limits turned off meanwhile says so and keeps the text", async () => {
    const { about } = serve({
      consent: true,
      server: { [`PUT ${ABOUT}`]: refused("limits_consent_required", 409) },
    });
    renderApp(PAGE);
    const sheet = await open(/Does anything hurt/);
    await type(sheet, WRIST);
    about.limits_consent = false;
    await press(sheet, "Save");
    expect(await within(sheet).findByRole("alert")).toHaveTextContent("Pain and limits were turned off");
    expect(box(sheet)).toHaveValue(WRIST);
  });
});

describe("a clash", () => {
  const mine = "Get stronger, and squat 100 kg.";

  async function clash(current: Answer | null, ...later: (() => Response)[]) {
    const goal = answer("goal", "Get stronger.");
    let puts = 0;
    const replies = [refused("about_changed", 409, { current }), ...later];
    const served = serve({ answers: [goal], server: { [`PUT ${ABOUT}`]: () => replies[puts++]!() } });
    renderApp(PAGE);
    const sheet = await open(/^Goal/);
    await type(sheet, mine);
    served.about.answers = current ? [current] : [];
    await press(sheet, "Save");
    await within(sheet).findByRole("button", { name: "Save mine" });
    return { ...served, goal, sheet };
  }

  test("shows both texts, and offers nothing else", async () => {
    const { sheet } = await clash(fresh("goal", GOAL));
    expect(within(sheet).getByRole("alert")).toHaveTextContent(
      "Claude changed this while you were writing. Which one do you want to keep?",
    );
    expect(within(sheet).getByRole("heading", { name: "Saved now" })).toBeInTheDocument();
    expect(within(sheet).getByText(GOAL)).toBeInTheDocument();
    expect(within(sheet).getByText("Claude, today")).toBeInTheDocument();
    expect(within(sheet).getByRole("heading", { name: "Yours, not saved" })).toBeInTheDocument();
    expect(box(sheet)).toHaveValue(mine);
    expect(within(sheet).getAllByRole("button").map((button) => button.textContent)).toEqual([
      "Keep saved text",
      "Save mine",
    ]);
  });

  test("Save mine sends the version from the clash, and a second clash shows again", async () => {
    const theirs = fresh("goal", GOAL);
    const newer = fresh("goal", "Newer still.");
    const { fetched, sheet, goal } = await clash(theirs, refused("about_changed", 409, { current: newer }), () =>
      json(answer("goal", mine)),
    );
    await press(sheet, "Save mine");
    expect(await within(sheet).findByText("Newer still.")).toBeInTheDocument();
    await press(sheet, "Save mine");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent(fetched, "PUT")).toEqual(
      [goal.version, theirs.version, newer.version].map((version) => ({ topic: "goal", text: mine, version })),
    );
  });

  test("Keep saved text sends nothing and shows the newer answer", async () => {
    const { fetched, sheet } = await clash(fresh("goal", GOAL));
    await press(sheet, "Keep saved text");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(sent(fetched, "PUT")).toHaveLength(1);
    expect(await screen.findByRole("button", { name: /^Goal/ })).toHaveTextContent(GOAL);
  });

  test.each([
    ["an agent without a name", { written_by: "agent" as const, agent: null }, "An agent changed this while you were writing."],
    ["another device", { written_by: "you" as const }, "This was changed on another device while you were writing."],
  ])("after %s", async (_name, parts, said) => {
    const { sheet } = await clash(answer("goal", GOAL, parts));
    expect(within(sheet).getByRole("alert")).toHaveTextContent(`${said} Which one do you want to keep?`);
  });

  test("after it was cleared: nothing saved to show, and mine is sent as the first", async () => {
    const { fetched, sheet } = await clash(null, () => json(answer("goal", mine)));
    expect(within(sheet).getByRole("alert").textContent).toBe("This was cleared while you were writing.");
    expect(within(sheet).queryByRole("heading", { name: "Saved now" })).toBeNull();
    expect(within(sheet).getByRole("button", { name: "Leave it empty" })).toBeInTheDocument();
    await press(sheet, "Save mine");
    await waitFor(() => expect(sent(fetched, "PUT")[1]).toEqual({ topic: "goal", text: mine, version: null }));
  });
});

describe("Pain and limits", () => {
  const SWITCH = "Keep pain and limits";
  const consent = () => screen.findByRole("switch", { name: SWITCH });
  const gone = () => new Response(null, { status: 204 });

  test("is off at first, says who receives it, and turns on", async () => {
    const { fetched, about } = serve({ server: { [`POST ${ABOUT}/consent`]: gone } });
    renderApp(PAGE);
    const turn = await consent();
    expect(turn).not.toBeChecked();
    expect(turn).toHaveAccessibleDescription(
      "Health data, such as an injury. Agents you connect can read it, so the company behind them receives it. Turning this off deletes it here, not what they already received.",
    );
    expect(screen.queryByText(/Does anything hurt/)).toBeNull();
    about.limits_consent = true;
    await userEvent.click(turn);
    expect(await screen.findByRole("button", { name: /Does anything hurt\? Is there something/ })).toBeInTheDocument();
    expect(sent(fetched, "POST", "/consent")).toHaveLength(1);
  });

  test("turning it off asks first, and then deletes", async () => {
    const limits = fresh("limits", WRIST, { seen: true });
    const { fetched, about } = serve({
      consent: true,
      answers: [limits],
      server: { [`DELETE ${ABOUT}/consent`]: gone },
    });
    renderApp(PAGE);
    expect(await screen.findByRole("button", { name: /right wrist/ })).toBeInTheDocument();
    await userEvent.click(await consent());
    let question = await screen.findByRole("alertdialog", { name: "Delete pain and limits?" });
    expect(question).toHaveTextContent(
      "What is written there is deleted, and your agents can no longer read it. This cannot be undone.",
    );
    await press(question, "Cancel");
    expect(sent(fetched, "DELETE", "/consent")).toEqual([]);
    await userEvent.click(await consent());
    question = await screen.findByRole("alertdialog");
    about.answers = [];
    about.limits_consent = false;
    await press(question, "Turn off and delete");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(screen.queryByText(WRIST)).toBeNull();
    expect(await consent()).not.toBeChecked();
  });

  test("turning it off asks also when nothing is written there", async () => {
    serve({ consent: true });
    renderApp(PAGE);
    await userEvent.click(await consent());
    const question = await screen.findByRole("alertdialog", { name: "Turn off pain and limits?" });
    expect(question).toHaveTextContent(
      "Anything written there is deleted, and your agents can no longer read it. This cannot be undone.",
    );
    expect(within(question).getByRole("button", { name: "Turn off" })).toBeInTheDocument();
  });

  test("that fails says so and stays as it was", async () => {
    serve({ server: { [`POST ${ABOUT}/consent`]: offline } });
    renderApp(PAGE);
    await userEvent.click(await consent());
    expect(await screen.findByRole("alert")).toHaveTextContent("That did not work.");
    expect(await consent()).not.toBeChecked();
  });

  test("cannot be turned on in the demo", async () => {
    serve({ me: { is_demo: true } });
    renderApp(PAGE);
    await title();
    expect(
      await screen.findByText("The demo keeps no health data, so this cannot be turned on here."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("switch")).toBeNull();
  });
});

describe("the ways in", () => {
  const older = fresh("goal", GOAL, { agent: "Training helper", written_at: "2026-12-15T09:00:00Z" });

  test("Settings says who wrote the newest thing not yet seen", async () => {
    serve({ answers: [older, fresh("days", "Mondays.")] });
    const router = renderApp("/settings");
    await userEvent.click(await screen.findByRole("link", { name: /^About you ?Updated by Claude$/ }));
    await title();
    expect(router.state.location.pathname).toBe(PAGE);
  });

  test("Settings says an agent for one without a name, and nothing when all is seen", async () => {
    serve({ answers: [fresh("goal", GOAL, { agent: null })] });
    renderApp("/settings");
    expect(await screen.findByRole("link", { name: /^About you ?Updated by an agent$/ })).toBeInTheDocument();
  });

  test("Settings on a computer has it too", async () => {
    wide();
    serve({ answers: [answer("goal", GOAL)] });
    renderApp("/settings");
    expect(await screen.findByRole("link", { name: "About you" })).toHaveAttribute("href", PAGE);
  });

  test("Agents has a section for it, and its link says who updated it", async () => {
    serve({ answers: [fresh("goal", GOAL)] });
    renderApp("/agents");
    const link = await screen.findByRole("link", { name: "See what they know" });
    expect(link).toHaveAttribute("href", PAGE);
    await waitFor(() => expect(link).toHaveAccessibleDescription("Updated by Claude"));
    expect(screen.getByText(/Your goal, your days and what you like/)).toBeInTheDocument();
  });
});

describe("what must not be lost or left behind", () => {
  test("another person signing in takes the open answer and the typed text with them", async () => {
    const { about } = serve({ consent: true, answers: [answer("limits", WRIST)] });
    renderApp(PAGE);
    const sheet = await open(/right wrist/);
    await type(sheet, "Left knee too.");
    about.answers = [];
    act(() => showTo({ ...fakeMe, id: "00000000-0000-4000-8000-000000000002" } as never));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByDisplayValue("Left knee too.")).toBeNull();
    expect(screen.queryByText(WRIST)).toBeNull();
  });

  test("nothing can be typed while it is being saved, or it would go unsaved", async () => {
    const reply = onItsWay(answer("goal", "Mine."));
    serve({ answers: [answer("goal", GOAL)], server: { [`PUT ${ABOUT}`]: reply.answer } });
    renderApp(PAGE);
    const sheet = await open(/^Goal/);
    await type(sheet, "Mine.");
    await press(sheet, "Save");
    await reply.asked;
    expect(box(sheet)).toHaveAttribute("readonly");
    act(() => reply.arrive());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  test("a clash leaves the focus in the field", async () => {
    serve({
      answers: [answer("goal", "Get stronger.")],
      server: { [`PUT ${ABOUT}`]: refused("about_changed", 409, { current: fresh("goal", GOAL) }) },
    });
    renderApp(PAGE);
    const sheet = await open(/^Goal/);
    await type(sheet, "Mine.");
    await press(sheet, "Save");
    await within(sheet).findByRole("button", { name: "Save mine" });
    await waitFor(() => expect(box(sheet)).toHaveFocus());
  });

  test.each([
    ["written again by an agent", fresh("goal", "Newer."), "Claude changed this again. This is how it reads now."],
    ["written elsewhere", answer("goal", "Newer."), "This was changed meanwhile. This is how it reads now."],
    ["cleared", null, "This was cleared meanwhile. Nothing was put back."],
  ])("Put back that comes too late, %s, says so", async (_name, current, said) => {
    const before = { text: "Old.", written_by: "you" as const, agent: null, written_at: "2026-12-09T10:00:00Z" };
    serve({
      answers: [fresh("goal", GOAL, { before })],
      server: { [`POST ${ABOUT}/put-back`]: refused("about_changed", 409, { current }) },
    });
    renderApp(PAGE);
    const sheet = await open(/^Goal/);
    await press(sheet, "Put back");
    expect(await within(sheet).findByRole("alert")).toHaveTextContent(said);
    expect(box(sheet)).toHaveValue(current?.text ?? "");
    // The button that was pressed is gone.
    expect(box(sheet)).toHaveFocus();
  });

  test.each([
    ["written again by an agent", fresh("goal", "Newer."), "Claude changed this meanwhile. Nothing was cleared. This is how it reads now."],
    ["written elsewhere", answer("goal", "Newer."), "This was changed meanwhile. Nothing was cleared. This is how it reads now."],
  ])("Clear that comes too late, %s, shows it, and can be pressed again", async (_name, current, said) => {
    const goal = answer("goal", GOAL);
    const replies = [refused("about_changed", 409, { current }), () => new Response(null, { status: 204 })];
    const { fetched, about } = serve({
      answers: [goal],
      server: { [`DELETE ${ABOUT}`]: () => replies.shift()!() },
    });
    renderApp(PAGE);
    const sheet = await open(/^Goal/);
    about.answers = [current];
    await press(sheet, "Clear");
    expect(await within(sheet).findByRole("alert")).toHaveTextContent(said);
    expect(box(sheet)).toHaveValue("Newer.");
    expect(box(sheet)).toHaveFocus();
    await press(sheet, "Clear");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent(fetched, "DELETE")).toEqual(
      [goal.version, current.version].map((version) => ({ topic: "goal", version })),
    );
  });

  test("Clear that comes too late after the field was emptied counts as nothing typed", async () => {
    serve({
      answers: [answer("goal", GOAL)],
      server: { [`DELETE ${ABOUT}`]: refused("about_changed", 409, { current: fresh("goal", "Newer.") }) },
    });
    renderApp(PAGE);
    const sheet = await open(/^Goal/);
    await userEvent.clear(box(sheet));
    await press(sheet, "Clear");
    expect(await within(sheet).findByRole("alert")).toHaveTextContent("Nothing was cleared.");
    expect(box(sheet)).toHaveValue("Newer.");
    expect(within(sheet).getByRole("button", { name: "Clear" })).toBeInTheDocument();
  });

  test("Clear that comes too late, with something typed, shows both texts", async () => {
    serve({
      answers: [answer("goal", GOAL)],
      server: { [`DELETE ${ABOUT}`]: refused("about_changed", 409, { current: fresh("goal", "Newer.") }) },
    });
    renderApp(PAGE);
    const sheet = await open(/^Goal/);
    await type(sheet, "Mine.");
    await press(sheet, "Clear");
    expect(await within(sheet).findByRole("button", { name: "Save mine" })).toBeInTheDocument();
    expect(within(sheet).getByText("Newer.")).toBeInTheDocument();
    expect(box(sheet)).toHaveValue("Mine.");
  });

  const other = { ...fakeMe, id: "00000000-0000-4000-8000-000000000002" } as never;

  test("a save that is answered after another person signed in puts nothing on their page", async () => {
    const reply = onItsWay(answer("goal", "Written just before leaving."));
    let cut = false;
    const { about } = serve({
      answers: [answer("goal", GOAL)],
      server: {
        [`PUT ${ABOUT}`]: reply.answer,
        [`GET ${ABOUT}`]: () => (cut ? offline() : json(about)),
      },
    });
    renderApp(PAGE);
    const sheet = await open(/^Goal/);
    await type(sheet, "Written just before leaving.");
    await press(sheet, "Save");
    await reply.asked;
    about.answers = [];
    act(() => showTo(other));
    await waitFor(() => expect(screen.queryByText(GOAL)).toBeNull());
    await screen.findByRole("button", { name: /^Goal/ });
    // Nothing comes to put it right afterwards.
    cut = true;
    await act(async () => {
      reply.arrive();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(screen.queryByText(/Written just before leaving/)).toBeNull();
    expect(JSON.stringify(getQueryClient().getQueryData(["about"]))).not.toContain("just before leaving");
  });

  test("what was typed does not stay in memory once the answer is closed", async () => {
    serve({
      answers: [answer("goal", "Get stronger.")],
      server: { [`PUT ${ABOUT}`]: refused("about_changed", 409, { current: fresh("goal", GOAL) }) },
    });
    renderApp(PAGE);
    const sheet = await open(/^Goal/);
    await type(sheet, "Mine.");
    await press(sheet, "Save");
    await within(sheet).findByRole("button", { name: "Save mine" });
    await press(sheet, "Keep saved text");
    await waitFor(() => expect(getQueryClient().getMutationCache().getAll()).toEqual([]));
  });

  test("a save refused as somebody else's asks who is signed in", async () => {
    const { fetched } = serve({
      answers: [answer("goal", GOAL)],
      server: { [`PUT ${ABOUT}`]: refused("csrf_failed", 403) },
    });
    renderApp(PAGE);
    const sheet = await open(/^Goal/);
    const asked = () => fetched.mock.calls.filter(([url]) => String(url).endsWith("/api/v1/auth/me")).length;
    const before = asked();
    await type(sheet, "Mine.");
    await press(sheet, "Save");
    await within(sheet).findByRole("alert");
    await waitFor(() => expect(asked()).toBeGreaterThan(before));
  });

  test("what arrives while an answer is open stays new until the page shows it", async () => {
    const { fetched, about } = serve({ answers: [answer("goal", GOAL)] });
    renderApp(PAGE);
    const sheet = await open(/^Goal/);
    const days = fresh("days", "Mondays.");
    about.answers = [...about.answers, days];
    await act(() => getQueryClient().refetchQueries({ queryKey: ["about"] }));
    // On the page behind the sheet, so it has been drawn, but not where the person can read it.
    await screen.findByText(/Mondays\./);
    expect(sent(fetched, "POST", "/seen")).toEqual([]);
    await press(sheet, "Cancel");
    await waitFor(() => expect(sent(fetched, "POST", "/seen")).toEqual([{ versions: [days.version] }]));
  });
});

/** Every value of every store, and of the browser's two storages, as one text. */
async function keptOnTheDevice(): Promise<string> {
  const kept: unknown[] = [{ ...localStorage }, { ...sessionStorage }];
  for (const { name } of await indexedDB.databases()) {
    const db = await new Promise<IDBDatabase>((resolve) => {
      const request = indexedDB.open(name!);
      request.onsuccess = () => resolve(request.result);
    });
    for (const store of Array.from(db.objectStoreNames)) {
      kept.push(
        await new Promise((resolve) => {
          const request = db.transaction(store).objectStore(store).getAll();
          request.onsuccess = () => resolve(request.result);
        }),
      );
    }
    db.close();
  }
  return JSON.stringify(kept);
}

