// The Agents pages as the app opens them, with the real routes and guards.
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { clearNotices } from "../../lib/notices";
import { ADDRESS, agentsServer, changed, claude, helper, line, logged } from "../../test/agentsServer";
import { renderApp } from "../../test/app";
import { expectInOrder, json, onItsWay } from "../../test/render";

const PAGE = `/agents/${claude.id}`;
const ONE = `/api/v1/agents/connections/${claude.id}`;

const wide = () =>
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("min-width"),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
const heading = (name: string, level = 1) => screen.findByRole("heading", { name, level });
const refused = (code: string, status: number) => () => json({ error: { code, detail: null } }, status);

type Server = ReturnType<typeof agentsServer>;
const sent = (server: Server, method: string) =>
  server.mock.calls
    .filter(([, init]) => init?.method === method)
    .map(([url, init]) => ({ url: String(url), body: init?.body ? (JSON.parse(String(init.body)) as unknown) : null }));
const askedFor = (server: Server, path: string) =>
  server.mock.calls.map(([url]) => String(url)).filter((url) => url.includes(path));

afterEach(() => {
  act(() => clearNotices());
  vi.restoreAllMocks();
});

describe("with agents switched off", () => {
  test.each(["/agents", "/agents/activity", "/agents/connect", PAGE])("%s is not there", async (path) => {
    const server = agentsServer({ agents: false });
    renderApp(path);
    expect(await screen.findByRole("heading", { level: 1 })).toHaveTextContent("There is nothing at this address");
    expect(askedFor(server, "/agents/")).toEqual([]);
  });

  test("Settings and the menu do not name them", async () => {
    const server = agentsServer({ agents: false });
    renderApp("/settings");
    await heading("Settings");
    await waitFor(() => expect(askedFor(server, "/providers")).not.toEqual([]));
    expect(screen.queryByText("Agents")).toBeNull();
    expect(askedFor(server, "/agents/")).toEqual([]);
  });
});

describe("the ways in", () => {
  test("the computer's menu has Agents after Exercises, the phone's bar does not", async () => {
    agentsServer({ connections: [claude] });
    renderApp(PAGE);
    await heading("Claude");
    const [sidebar, bar] = screen.getAllByRole("navigation", { name: "Main" });
    const names = (nav: HTMLElement) => within(nav).getAllByRole("link").map((link) => link.textContent);
    expect(names(sidebar!)).toEqual(["Today", "Plan", "Progress", "Exercises", "Agents", "Settings"]);
    expect(names(bar!)).toEqual(["Today", "Plan", "Progress", "Exercises"]);
    expect(within(sidebar!).getByRole("link", { name: "Agents" })).toHaveAttribute("aria-current", "page");
  });

  test("one that signed itself out says so, and Settings does not count it", async () => {
    agentsServer({ connections: [claude, { ...helper, signed_in: false }] });
    const router = renderApp("/settings");
    await userEvent.click(await screen.findByRole("link", { name: /^Agents ?1 connected$/ }));
    expect(await screen.findByText("Signed out. Last used 9 December")).toBeInTheDocument();
    await router.navigate({ to: "/agents/$connectionId", params: { connectionId: helper.id } });
    await heading("Training helper");
    expect(screen.getByText(/Signed out\. Last used 9 December$/)).toBeInTheDocument();
  });

  test("Settings on the phone says how many are connected", async () => {
    agentsServer({ connections: [claude, helper] });
    const router = renderApp("/settings");
    await userEvent.click(await screen.findByRole("link", { name: /^Agents ?2 connected$/ }));
    await heading("Agents");
    expect(router.state.location.pathname).toBe("/agents");
    expect(screen.getByRole("link", { name: "Back to Settings" })).toHaveAttribute("href", "/settings");
  });

  test("Settings on a computer leaves them to the menu", async () => {
    wide();
    const server = agentsServer({ connections: [claude] });
    renderApp("/settings");
    await heading("Settings");
    await waitFor(() => expect(screen.getAllByRole("link", { name: "Agents" })).toHaveLength(1));
    expect(askedFor(server, "/agents/")).toEqual([]);
  });
});

describe("the list", () => {
  test("says who is connected, what each may do and when it was last here", async () => {
    agentsServer({ connections: [claude, helper], lines: [changed(), line(), logged()] });
    renderApp("/agents");
    const first = await screen.findByRole("link", { name: /^Claude ?claude\.ai/ });
    expect(first).toHaveAttribute("href", PAGE);
    expect(first).toHaveTextContent("Read history, edit plans, log workouts");
    expect(first).toHaveTextContent("Last used today, 10:10");
    const second = screen.getByRole("link", { name: /^Training helper ?Address not verified/ });
    expect(second).toHaveTextContent("Last used 9 December");
    const did = await heading("What they did", 2);
    expectInOrder(first, second, did, await heading("Connect another agent", 2));
    expect(screen.queryByText("How to connect")).toBeNull();
  });

  test("a change leads to the plan's history, a workout opens, a read leads nowhere", async () => {
    agentsServer({ connections: [claude], lines: [changed(), line(), logged()] });
    renderApp("/agents");
    expect(await screen.findByRole("link", { name: /^Claude changed Friday/ })).toHaveAttribute(
      "href",
      "/plan/91a00000-0000-4000-8000-000000000001/history",
    );
    expect(screen.getByText("Claude read your plan").closest("a, button")).toBeNull();
    const workout = screen.getByRole("button", { name: /^Claude logged Day C/ });
    expect(workout).toHaveAccessibleName(/1 personal best/);
    await userEvent.click(workout);
    expect(await screen.findByRole("dialog", { name: "Day C, 11 December" })).toBeInTheDocument();
  });

  test("a change that waits for an answer leads to its review", async () => {
    agentsServer({ connections: [claude], lines: [changed({ unseen: true })] });
    renderApp("/agents");
    expect(await screen.findByRole("link", { name: /^Claude changed Friday/ })).toHaveAttribute(
      "href",
      "/plan/91a00000-0000-4000-8000-000000000001?review=true",
    );
  });

  test("what is gone stays in the list and leads nowhere", async () => {
    agentsServer({ connections: [claude], lines: [changed({ plan_id: null }), logged({ workout: null })] });
    renderApp("/agents");
    expect((await screen.findByText("Claude changed Friday")).closest("a, button")).toBeNull();
    expect(screen.getByText("Claude logged a workout").closest("a, button")).toBeNull();
  });

  test("a stranger's name is only ever text, and one without a name says so", async () => {
    const odd = { ...helper, name: "<b>https://evil.example</b> $t(app.name) {{x}}" };
    const none = { ...helper, id: "c1a0de00-0000-4000-8000-000000000003", name: null };
    agentsServer({ connections: [odd, none], lines: [line({ agent: odd.name }), line({ agent: null })] });
    renderApp("/agents");
    expect(await screen.findByText(odd.name)).toBeInTheDocument();
    expect(await screen.findByText(`${odd.name} read your plan`)).toBeInTheDocument();
    expect(screen.getByText("Unnamed app")).toBeInTheDocument();
    expect(screen.getByText("Unnamed app read your plan")).toBeInTheDocument();
    for (const link of screen.getAllByRole("link")) expect(link.getAttribute("href")).toMatch(/^[/#]/);
  });

  test("an agent that has done nothing yet", async () => {
    agentsServer({ connections: [{ ...claude, last_used_at: null }] });
    renderApp("/agents");
    expect(await screen.findByText("Not used yet")).toBeInTheDocument();
    expect(await screen.findByText(/^Nothing yet\./)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "See all" })).toBeNull();
  });

  test("See all shows the rest, page by page", async () => {
    const lines = Array.from({ length: 6 }, () => line());
    const server = agentsServer({ connections: [claude], lines, more: "older" });
    renderApp("/agents");
    await userEvent.click(await screen.findByRole("link", { name: "See all" }));
    await heading("What they did");
    server.mockImplementationOnce(async () => json({ lines: [logged()], more: null }));
    await userEvent.click(await screen.findByRole("button", { name: "Show earlier" }));
    expect(await screen.findByRole("button", { name: /^Claude logged Day C/ })).toBeInTheDocument();
    expect(askedFor(server, "/activity").at(-1)).toMatch(/before=older/);
    expect(screen.queryByRole("button", { name: "Show earlier" })).toBeNull();
    expect(screen.getByText("The last 90 days are kept.")).toBeInTheDocument();
  });
});

describe("nothing connected", () => {
  test("says what an agent is for and how to connect one", async () => {
    agentsServer();
    renderApp("/agents");
    expect(await screen.findByText("“The leg press is always taken on Fridays.”")).toBeInTheDocument();
    expectInOrder(
      await heading("Agents"),
      await heading("What you can say", 2),
      await heading("How to connect", 2),
      screen.getByRole("textbox", { name: "Address for your agent" }),
      await heading("Claude", 2),
      await heading("Any other agent", 2),
    );
    expect(screen.getByRole("textbox")).toHaveValue(ADDRESS);
    expect(screen.getByText("Add custom connector").tagName).toBe("B");
    expect(screen.queryByText("What they did")).toBeNull();
  });

  test("what a disconnected agent did stays", async () => {
    agentsServer({ lines: [changed()] });
    renderApp("/agents");
    expect(await screen.findByRole("link", { name: /^Claude changed Friday/ })).toBeInTheDocument();
    expect(await heading("How to connect", 2)).toBeInTheDocument();
  });

  test("the demo says why it cannot connect, and offers no address", async () => {
    agentsServer({ me: { is_demo: true } });
    renderApp("/agents");
    expect(
      await screen.findByText("Agents can't connect to the demo. Sign in with your own account to connect one."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByText("Any other agent")).toBeNull();
  });
});

describe("the address", () => {
  /** After `userEvent.setup()`, which puts a clipboard of its own there. */
  const clipboard = (writeText?: (text: string) => Promise<void>) =>
    vi.spyOn(navigator, "clipboard", "get").mockReturnValue(
      (writeText && { writeText }) as unknown as Clipboard,
    );

  test("is copied, and says so", async () => {
    agentsServer({ connections: [claude] });
    const writeText = vi.fn(async () => undefined);
    const user = userEvent.setup();
    clipboard(writeText);
    renderApp("/agents");
    await user.click(await screen.findByRole("button", { name: "Copy the address" }));
    expect(writeText).toHaveBeenCalledWith(ADDRESS);
    expect(await screen.findByText("Address copied.")).toHaveAttribute("role", "status");
    expect(screen.getByRole("button", { name: "Copied" })).toBeInTheDocument();
  });

  test.each([
    ["refuses", async () => Promise.reject(new Error("NotAllowed"))],
    ["has no clipboard", undefined],
  ])("is selected when the browser %s", async (_, writeText) => {
    agentsServer({ connections: [claude] });
    const user = userEvent.setup();
    clipboard(writeText);
    renderApp("/agents");
    await user.click(await screen.findByRole("button", { name: "Copy the address" }));
    expect(await screen.findByText(/^Your browser did not allow copying/)).toHaveAttribute("role", "status");
    const field = screen.getByRole<HTMLInputElement>("textbox");
    expect(field).toHaveFocus();
    expect([field.selectionStart, field.selectionEnd]).toEqual([0, ADDRESS.length]);
  });

  test("has its steps one tap away", async () => {
    agentsServer({ connections: [claude] });
    const router = renderApp("/agents");
    await userEvent.click(await screen.findByRole("link", { name: "See the steps" }));
    await heading("How to connect");
    expect(router.state.location.pathname).toBe("/agents/connect");
    expect(await heading("Any other agent", 2)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "All agents" })).toHaveAttribute("href", "/agents");
  });
});

describe("one agent", () => {
  test("says who it is, what it may do and what it did", async () => {
    const server = agentsServer({ connections: [claude, helper], lines: [changed(), line()] });
    renderApp(PAGE);
    await heading("Claude");
    expect(screen.getByText("claude.ai. Connected 28 November")).toBeInTheDocument();
    expect(screen.getByText("Last used today, 10:10")).toBeInTheDocument();
    const may = (await heading("What it may do", 2)).closest("section")!;
    expect(within(may).getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "Read historySee your plans, workouts, progress and About you, with Pain and limits when that is on.",
      "Edit plansChange your plans and which one you follow, add exercises and update About you. You can undo plan changes.",
      "Log workoutsSave a workout you tell it about.",
    ]);
    expect(await screen.findByRole("link", { name: /^Changed Friday/ })).toBeInTheDocument();
    expect(screen.getByText("Read your plan")).toBeInTheDocument();
    expect(askedFor(server, "/activity").every((url) => url.includes(`connection_id=${claude.id}`))).toBe(true);
  });

  test("one that is not connected says so", async () => {
    const server = agentsServer({ connections: [helper] });
    renderApp(PAGE);
    await heading("This agent is not connected");
    expect(screen.getByRole("link", { name: "All agents" })).toHaveAttribute("href", "/agents");
    expect(askedFor(server, "/activity")).toEqual([]);
  });
});

describe("changing permissions", () => {
  async function openSheet(given: Parameters<typeof agentsServer>[0] = {}) {
    const server = agentsServer({ connections: [claude], ...given });
    renderApp(PAGE);
    await userEvent.click(await screen.findByRole("button", { name: "Change permissions" }));
    return { server, sheet: within(await screen.findByRole("dialog", { name: "What Claude may do" })) };
  }
  const states = (sheet: ReturnType<typeof within>) =>
    sheet.getAllByRole("switch").map((one: HTMLElement) => one.getAttribute("aria-checked"));

  test("sends what is kept, and shows what the server left", async () => {
    const { server, sheet } = await openSheet({
      // Another tab took "edit" away meanwhile: the answer is less than what was asked for.
      answers: { [`PATCH ${ONE}`]: () => json({ scopes: ["history:read"] }) },
    });
    expect(states(sheet)).toEqual(["true", "true", "true"]);
    await userEvent.click(sheet.getByRole("switch", { name: "Log workouts" }));
    await userEvent.click(sheet.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent(server, "PATCH")).toEqual([
      { url: ONE, body: { scopes: ["history:read", "plans:write"] } },
    ]);
    const may = (await heading("What it may do", 2)).closest("section")!;
    expect(within(may).getAllByRole("listitem")).toHaveLength(1);
    expect(screen.getByText("Permissions changed.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Change permissions" })).toHaveFocus();
  });

  test("without reading nothing else can stay, and nothing at all is a disconnect", async () => {
    const { sheet } = await openSheet();
    await userEvent.click(sheet.getByRole("switch", { name: "Read history" }));
    expect(states(sheet)).toEqual(["false", "false", "false"]);
    expect(sheet.getByRole("switch", { name: "Read history" })).toHaveAccessibleDescription(
      /The other two need this\.$/,
    );
    expect(sheet.getByRole("button", { name: "Save" })).toBeDisabled();
    expect(sheet.getByText("To remove everything, disconnect Claude.")).toBeInTheDocument();
    await userEvent.click(sheet.getByRole("switch", { name: "Edit plans" }));
    expect(states(sheet)).toEqual(["true", "true", "false"]);
  });

  test("what was taken away is off and cannot be turned on", async () => {
    const less = { ...claude, scopes: ["history:read" as const] };
    const { server, sheet } = await openSheet({ connections: [less] });
    const edit = sheet.getByRole("switch", { name: "Edit plans" });
    expect(edit).toHaveAttribute("aria-disabled", "true");
    await userEvent.click(edit);
    expect(states(sheet)).toEqual(["true", "false", "false"]);
    await userEvent.click(sheet.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent(server, "PATCH")).toEqual([]);
  });

  test("a failure stays in the sheet and can be tried again", async () => {
    const { server, sheet } = await openSheet({ answers: { [`PATCH ${ONE}`]: refused("internal_error", 500) } });
    await userEvent.click(sheet.getByRole("switch", { name: "Log workouts" }));
    await userEvent.click(sheet.getByRole("button", { name: "Save" }));
    expect(await sheet.findByRole("alert")).toHaveTextContent("The permissions could not be changed.");
    await userEvent.click(sheet.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(sent(server, "PATCH")).toHaveLength(2));
  });

  test("of an agent disconnected meanwhile leads to that it is not connected", async () => {
    let gone = false;
    const { sheet } = await openSheet({
      answers: {
        "GET /api/v1/agents/connections": () => json({ address: ADDRESS, connections: gone ? [] : [claude] }),
        [`PATCH ${ONE}`]: () => {
          gone = true;
          return refused("connection_not_found", 404)();
        },
      },
    });
    await userEvent.click(sheet.getByRole("switch", { name: "Log workouts" }));
    await userEvent.click(sheet.getByRole("button", { name: "Save" }));
    await heading("This agent is not connected");
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("disconnecting", () => {
  async function ask(answers: Record<string, () => Response | Promise<Response>>) {
    const server = agentsServer({ connections: [claude, helper], answers });
    const router = renderApp(PAGE);
    await userEvent.click(await screen.findByRole("button", { name: "Disconnect" }));
    const dialog = within(await screen.findByRole("alertdialog", { name: "Disconnect Claude?" }));
    return { server, router, dialog };
  }

  test("asks first, and Cancel changes nothing", async () => {
    const { server, dialog } = await ask({});
    expect(dialog.getByText(/^Claude loses access at once\. What it changed and logged stays/)).toBeInTheDocument();
    expect(dialog.getByRole("button", { name: "Cancel" })).toHaveFocus();
    await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(sent(server, "DELETE")).toEqual([]);
    expect(screen.getByRole("button", { name: "Disconnect" })).toHaveFocus();
  });

  test("goes back to the list without it, sent once however often it is pressed", async () => {
    let gone = false;
    const answer = onItsWay(null);
    const { server, router, dialog } = await ask({
      "GET /api/v1/agents/connections": () =>
        json({ address: ADDRESS, connections: gone ? [helper] : [claude, helper] }),
      [`DELETE ${ONE}`]: async () => {
        await answer.answer();
        gone = true;
        return new Response(null, { status: 204 });
      },
    });
    const button = dialog.getByRole("button", { name: "Disconnect" });
    await userEvent.click(button);
    await userEvent.click(button);
    act(() => answer.arrive());
    await heading("Agents");
    expect(router.state.location.pathname).toBe("/agents");
    expect(sent(server, "DELETE")).toHaveLength(1);
    await waitFor(() => expect(screen.queryByRole("link", { name: /^Claude ?claude\.ai/ })).toBeNull());
    expect(screen.getByRole("link", { name: /^Training helper/ })).toBeInTheDocument();
    expect(await screen.findByText("Claude is disconnected.")).toBeInTheDocument();
    expect(document.activeElement).toHaveAttribute("id", "main");
  });

  test("that failed says that it may still have access", async () => {
    const { dialog, router } = await ask({ [`DELETE ${ONE}`]: () => Promise.reject(new Error("offline")) });
    await userEvent.click(dialog.getByRole("button", { name: "Disconnect" }));
    expect(await dialog.findByRole("alert")).toHaveTextContent(/may still have access\. Check your connection/);
    expect(router.state.location.pathname).toBe(PAGE);
  });
});

describe("without an answer", () => {
  test.each(["/agents", PAGE, "/agents/activity", "/agents/connect"])("%s offers to try again", async (path) => {
    let works = false;
    agentsServer({
      answers: {
        "GET /api/v1/agents/connections": () =>
          works ? json({ address: ADDRESS, connections: [claude] }) : Promise.reject(new Error("offline")),
        "GET /api/v1/agents/activity": () =>
          works ? json({ lines: [line()], more: null }) : Promise.reject(new Error("offline")),
      },
    });
    renderApp(path);
    const again = await screen.findAllByRole("button", { name: "Try again" });
    works = true;
    for (const button of again) await userEvent.click(button);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Try again" })).toBeNull());
  });
});


test("with nobody connected, the first thing to say is what a new person wants: a program", async () => {
  agentsServer();
  renderApp("/agents");
  const said = await screen.findByText("“Create a program for me.”");
  expect(said.closest("li")).toHaveTextContent("It asks about your goal, your days and what you like.");
  expectInOrder(said, screen.getByText("“The leg press is always taken on Fridays.”"));
});
