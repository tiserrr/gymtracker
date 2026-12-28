import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { expectInOrder, json, renderScreen, stubFetch } from "../../test/render";
import { SignIn } from "./SignIn";

async function askForLink() {
  stubFetch({
    "GET /api/v1/auth/providers": () => json({ google: true, demo: true }),
    "POST /api/v1/auth/email/start": () => new Response(null, { status: 202 }),
  });
  const user = userEvent.setup();
  renderScreen(<SignIn />, "/sign-in");
  await user.type(await screen.findByLabelText("Email"), "name@example.test");
  await user.click(screen.getByRole("button", { name: "Email me a sign-in link" }));
  return user;
}

test("reads as its picture: logo, heading, what to do, a different email", async () => {
  await askForLink();

  const heading = await screen.findByRole("heading", { level: 1, name: "Check your email" });
  expectInOrder(
    screen.getByRole("img", { name: "GymTracker" }),
    heading,
    screen.getByText(/^We sent a sign-in link to name@example\.test\. Open it on this device\./),
    screen.getByText(/^Nothing after a few minutes\?/),
    screen.getByRole("button", { name: "Use a different email" }),
  );
  expect(screen.queryByText(/finish connecting/)).toBeNull();
  // The sign-in form is gone: one thing at a time.
  expect(screen.queryByRole("heading", { name: "One thing at a time." })).toBeNull();
  expect(screen.queryByRole("button", { name: "Try the demo" })).toBeNull();
  expect(screen.getByRole("button", { name: "Use a different email" })).toHaveClass("button--secondary");
  expect(heading).toHaveFocus();
});

test("a different email goes back to the form", async () => {
  const user = await askForLink();
  await user.click(await screen.findByRole("button", { name: "Use a different email" }));
  expect(await screen.findByRole("heading", { level: 1, name: "One thing at a time." })).toBeVisible();
  expect(screen.getByLabelText("Email")).toBeVisible();
});
