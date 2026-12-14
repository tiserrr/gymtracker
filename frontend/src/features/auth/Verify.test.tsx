import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { fakeMe, json, renderScreen, stubFetch } from "../../test/render";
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
