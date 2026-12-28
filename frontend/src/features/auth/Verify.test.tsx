import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ME_KEY } from "../../api/client";
import { rememberedUser } from "../../offline/db";
import { expectInOrder, fakeMe, json, renderScreen, stubFetch } from "../../test/render";
import { keepRequest } from "../connect/pendingConnect";
import { Verify } from "./Verify";

afterEach(() => {
  window.location.hash = "";
});

test("posts the token from the link, then clears it from the address bar", async () => {
  window.location.hash = "#token=link-token-123";
  const fetchMock = stubFetch({
    "POST /api/v1/auth/email/verify": () => json(fakeMe),
  });

  renderScreen(<Verify />, "/auth/verify");

  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
  const [, init] = fetchMock.mock.calls[0]!;
  expect(JSON.parse(String(init?.body))).toEqual({ token: "link-token-123" });
  expect(window.location.hash).toBe("");
  // Signed in with terms already accepted: on to Today.
  expect(await screen.findByText("Home marker")).toBeInTheDocument();
});

test("a new user goes to onboarding", async () => {
  window.location.hash = "#token=link-token-456";
  stubFetch({
    "POST /api/v1/auth/email/verify": () => json({ ...fakeMe, needs_terms: true }),
  });

  renderScreen(<Verify />, "/auth/verify");

  expect(await screen.findByText("Onboarding marker")).toBeInTheDocument();
});

test("a used or expired link explains what to do", async () => {
  window.location.hash = "#token=spent";
  stubFetch({
    "POST /api/v1/auth/email/verify": () =>
      json({ error: { code: "link_invalid", detail: null } }, 400),
  });

  renderScreen(<Verify />, "/auth/verify");

  expect(await screen.findByRole("heading", { name: "This link no longer works" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Get a new link" })).toHaveAttribute("href", "/sign-in");
  expect(window.location.hash).toBe("");
});

test("too many attempts says so, and the same link can be tried again", async () => {
  window.location.hash = "#token=link-token-789";
  let calls = 0;
  stubFetch({
    "POST /api/v1/auth/email/verify": () => {
      calls += 1;
      return calls === 1
        ? json({ error: { code: "rate_limited", detail: null } }, 429)
        : json(fakeMe);
    },
  });

  renderScreen(<Verify />, "/auth/verify");

  // The link was not spent (the limit is checked first), so it is not called a bad link.
  expect(
    await screen.findByText("Too many attempts. Wait a few minutes and try again."),
  ).toBeVisible();
  expect(screen.queryByText("This link no longer works")).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("Home marker")).toBeInTheDocument();
});

test("an expired link reads as its picture: logo, heading, why, one way on", async () => {
  window.location.hash = "#token=old";
  stubFetch({
    "POST /api/v1/auth/email/verify": () =>
      json({ error: { code: "link_invalid", detail: null } }, 400),
  });

  renderScreen(<Verify />, "/auth/verify");

  const heading = await screen.findByRole("heading", { level: 1, name: "This link no longer works" });
  const again = screen.getByRole("link", { name: "Get a new link" });
  expectInOrder(
    screen.getByRole("img", { name: "GymTracker" }),
    heading,
    screen.getByText(/^Sign-in links work once and expire after 15 minutes\./),
    again,
  );
  expect(again).toHaveClass("button--primary");
  expect(screen.queryByRole("heading", { name: "Sign in" })).toBeNull();
});

test("while the link is checked it says so in one line", async () => {
  window.location.hash = "#token=slow";
  stubFetch({ "POST /api/v1/auth/email/verify": () => new Promise<Response>(() => {}) as never });

  renderScreen(<Verify />, "/auth/verify");

  expect(await screen.findByRole("heading", { level: 1, name: "Signing you in" })).toBeVisible();
  expect(screen.getByRole("img", { name: "GymTracker" })).toBeVisible();
});

const connecting = (me: object) => ({
  "GET /api/v1/auth/me": () => json(me),
  "POST /api/v1/auth/email/verify": () => json({ ...me, connecting_agent: true }),
});

test.each([false, true])(
  "opened in another browser than the agent waits in, it says where to go (new account: %s)",
  async (needs_terms) => {
    window.location.hash = "#token=link-token-other";
    stubFetch(connecting({ ...fakeMe, needs_terms }));

    renderScreen(<Verify />, "/auth/verify");

    expect(
      await screen.findByRole("heading", { level: 1, name: "Go back to the first browser" }),
    ).toBeVisible();
    expect(
      screen.getByText(
        "You are signed in here, but your agent is waiting in the browser where you started. Go back there and ask for a new sign-in link. Copy the link from the email and open it in that browser.",
      ),
    ).toBeVisible();
    // Today asks for the terms first, if need be.
    expect(screen.getByRole("link", { name: "Go to Today" })).toHaveAttribute("href", "/");
  },
);

test("in the browser the agent waits in, it goes on", async () => {
  keepRequest("3f1c2b4a-0d5e-4f60-8a71-92b3c4d5e6f7");
  window.location.hash = "#token=link-token-same";
  stubFetch(connecting(fakeMe));
  renderScreen(<Verify />, "/auth/verify");
  expect(await screen.findByText("Home marker")).toBeInTheDocument();
});

test("the mark is of the link, so it is not kept with who is signed in", async () => {
  window.location.hash = "#token=link-token-mark";
  stubFetch(connecting(fakeMe));
  const { queryClient } = renderScreen(<Verify />, "/auth/verify");
  await screen.findByRole("heading", { name: "Go back to the first browser" });
  expect(queryClient.getQueryData(ME_KEY)).toEqual(fakeMe);
  expect(await rememberedUser()).not.toHaveProperty("connecting_agent");
});
