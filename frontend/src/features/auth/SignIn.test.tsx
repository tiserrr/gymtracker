import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { expectInOrder, json, renderScreen, stubFetch } from "../../test/render";
import { keepRequest, keptRequest } from "../connect/pendingConnect";
import { SignIn } from "./SignIn";

test("asking for a link shows the same message whether or not the account exists", async () => {
  const fetchMock = stubFetch({
    "GET /api/v1/auth/providers": () => json({ google: false, demo: true }),
    "POST /api/v1/auth/email/start": () => new Response(null, { status: 202 }),
  });
  const user = userEvent.setup();
  renderScreen(<SignIn />, "/sign-in");

  await user.type(await screen.findByLabelText("Email"), "new.person@example.test");
  await user.click(screen.getByRole("button", { name: "Email me a sign-in link" }));

  expect(await screen.findByRole("heading", { name: "Check your email" })).toBeVisible();
  expect(screen.getByText(/new\.person@example\.test/)).toBeVisible();
  // Nothing on the page may say whether an account exists.
  expect(document.body.textContent).not.toMatch(/account|registered|not found/i);
  const startCall = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/email/start"));
  expect(JSON.parse(String(startCall?.[1]?.body))).toEqual({
    email: "new.person@example.test",
    connecting_agent: false,
  });
});

test("Google sign-in is offered only when the server has it configured", async () => {
  stubFetch({ "GET /api/v1/auth/providers": () => json({ google: true, demo: true }) });
  renderScreen(<SignIn />, "/sign-in");

  const google = await screen.findByRole("link", { name: "Continue with Google" });
  expect(google).toHaveAttribute("href", "/api/v1/auth/google/start");
  expect(screen.getByRole("button", { name: "Try the demo" })).toBeVisible();
});

test("without Google configured the button is not shown", async () => {
  stubFetch({ "GET /api/v1/auth/providers": () => json({ google: false, demo: false }) });
  renderScreen(<SignIn />, "/sign-in");

  expect(await screen.findByRole("button", { name: "Email me a sign-in link" })).toBeVisible();
  expect(screen.queryByRole("link", { name: "Continue with Google" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Try the demo" })).toBeNull();
});

test("a refused Google sign-in says why when it was too many attempts", async () => {
  stubFetch({ "GET /api/v1/auth/providers": () => json({ google: true, demo: true }) });
  renderScreen(<SignIn />, "/sign-in", "/sign-in?error=rate_limited");

  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Too many attempts. Wait a few minutes and try again.",
  );
});

test("any other refused Google sign-in gets the general message", async () => {
  stubFetch({ "GET /api/v1/auth/providers": () => json({ google: true, demo: true }) });
  renderScreen(<SignIn />, "/sign-in", "/sign-in?error=sign_in_failed");

  expect(await screen.findByRole("alert")).toHaveTextContent("Signing in did not work.");
});

test("reads as its picture: logo, headline, Google, email, demo, privacy", async () => {
  stubFetch({ "GET /api/v1/auth/providers": () => json({ google: true, demo: true }) });
  renderScreen(<SignIn />, "/sign-in");

  const google = await screen.findByRole("link", { name: "Continue with Google" });
  expectInOrder(
    screen.getByRole("img", { name: "GymTracker" }),
    screen.getByRole("heading", { level: 1, name: "One thing at a time." }),
    screen.getByText(/^Plan your training, log each set/),
    google,
    screen.getByText("Or get a sign-in link by email. No password needed."),
    screen.getByLabelText("Email"),
    screen.getByRole("button", { name: "Email me a sign-in link" }),
    screen.getByRole("button", { name: "Try the demo" }),
    screen.getByRole("link", { name: "Privacy" }),
    screen.getByText("The demo is a private copy with invented history. It is deleted after 24 hours."),
  );
  // One primary button: the email link. Google is secondary.
  expect(screen.getByRole("button", { name: "Email me a sign-in link" })).toHaveClass("button--primary");
  expect(google).toHaveClass("button--secondary");
  expect(screen.getByRole("link", { name: "Privacy" })).toHaveAttribute("href", "/privacy");
});

test("on the way to connecting an agent the link carries a yes, and nothing about the request", async () => {
  const request = "3f1c2b4a-0d5e-4f60-8a71-92b3c4d5e6f7";
  keepRequest(request);
  const fetchMock = stubFetch({
    "GET /api/v1/auth/providers": () => json({ google: true, demo: true, agents: true }),
    "POST /api/v1/auth/email/start": () => new Response(null, { status: 202 }),
  });
  const user = userEvent.setup();
  renderScreen(<SignIn />, "/sign-in");
  await user.type(await screen.findByLabelText("Email"), "name@example.test");
  await user.click(screen.getByRole("button", { name: "Email me a sign-in link" }));

  expect(await screen.findByText("Open the link in this browser to finish connecting.")).toBeVisible();
  const [, init] = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/email/start"))!;
  expect(JSON.parse(String(init?.body))).toEqual({ email: "name@example.test", connecting_agent: true });
  expect(keptRequest()).toBe(request); // it still waits
});
