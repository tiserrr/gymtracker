import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ME_KEY } from "../../api/client";
import { expectInOrder, fakeMe, json, renderScreen, stubFetch } from "../../test/render";
import { Onboarding } from "./Onboarding";

const newcomer = { ...fakeMe, needs_terms: true };

function renderOnboarding() {
  const result = renderScreen(<Onboarding />, "/setup");
  result.queryClient.setQueryData(ME_KEY, newcomer);
  return result;
}

test("reads as its picture: units, time zone, pain scores, terms, then Continue", async () => {
  stubFetch({ "GET /api/v1/auth/me": () => json(newcomer) });
  renderOnboarding();

  const heading = await screen.findByRole("heading", { level: 1, name: "Before you start" });
  expectInOrder(
    heading,
    screen.getByText("You can change all of this later in Settings."),
    screen.getByRole("radiogroup", { name: "Weights in" }),
    screen.getByRole("combobox", { name: "Time zone" }),
    screen.getByRole("switch", { name: "Log pain scores" }),
    screen.getByRole("switch", { name: "I accept the terms and the privacy notice" }),
    screen.getByRole("link", { name: /Read the privacy notice/ }),
    screen.getByRole("button", { name: "Continue" }),
  );
  // Health data is a separate choice, off until chosen.
  expect(screen.getByRole("switch", { name: "Log pain scores" })).not.toBeChecked();
  expect(screen.getByRole("button", { name: "Continue" })).toHaveClass("button--primary");
});

test("Continue waits for the terms, then saves the choices", async () => {
  const fetchMock = stubFetch({
    "GET /api/v1/auth/me": () => json(newcomer),
    "PUT /api/v1/me/settings": () => json({ ...fakeMe.settings, units: "lb" }),
    "POST /api/v1/me/terms": () => new Response(null, { status: 204 }),
  });
  const user = userEvent.setup();
  renderOnboarding();

  const go = await screen.findByRole("button", { name: "Continue" });
  expect(go).toBeDisabled();
  await user.click(screen.getByRole("radio", { name: "lb" }));
  await user.click(screen.getByRole("switch", { name: "I accept the terms and the privacy notice" }));
  expect(go).toBeEnabled();
  await user.click(go);

  await waitFor(() =>
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/me/settings"))).toBe(true),
  );
  const put = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/me/settings"))!;
  expect(JSON.parse(String(put[1]?.body))).toMatchObject({ units: "lb" });
});
