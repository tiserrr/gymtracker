import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ME_KEY } from "../../api/client";
import { expectInOrder, fakeMe, json, renderScreen, stubFetch } from "../../test/render";
import { SettingsScreen } from "./SettingsScreen";

function renderSettings(me = fakeMe) {
  const result = renderScreen(<SettingsScreen />, "/settings");
  result.queryClient.setQueryData(ME_KEY, me);
  return result;
}

test("reads as its picture: the six groups in order, Delete my account last", async () => {
  stubFetch({ "GET /api/v1/auth/me": () => json(fakeMe) });
  renderSettings();

  const title = await screen.findByRole("heading", { level: 1, name: "Settings" });
  const groups = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
  expect(groups).toEqual([
    "Training",
    "Weight steps",
    "Time predictions",
    "Health data",
    "Your data",
    "Account",
  ]);
  expectInOrder(
    title,
    screen.getByRole("radiogroup", { name: "Weights in" }),
    screen.getByRole("combobox", { name: "Time zone" }),
    screen.getByLabelText("Barbell"),
    screen.getByLabelText("Other"),
    screen.getByLabelText("Seconds per rep"),
    screen.getByLabelText("Setup per exercise"),
    screen.getByRole("switch", { name: "Pain scores" }),
    screen.getByRole("link", { name: "Download my data" }),
    screen.getByRole("link", { name: "How your data is handled" }),
    screen.getByText("Signed in as"),
    screen.getByRole("button", { name: "Sign out" }),
    screen.getByRole("button", { name: "Delete my account" }),
  );
  expect(screen.getByText("sam@example.test")).toBeVisible();
  // Settings save as they change: there is no Save button.
  expect(screen.queryByRole("button", { name: "Save settings" })).toBeNull();
});

test("a changed setting is saved at once and says so", async () => {
  const fetchMock = stubFetch({
    "GET /api/v1/auth/me": () => json(fakeMe),
    "PUT /api/v1/me/settings": () => json({ ...fakeMe.settings, units: "lb" }),
  });
  const user = userEvent.setup();
  renderSettings();

  await user.click(await screen.findByRole("radio", { name: "lb" }));
  expect(await screen.findByText("Settings saved.")).toBeInTheDocument();
  const put = fetchMock.mock.calls.find(([, init]) => init?.method === "PUT")!;
  expect(JSON.parse(String(put[1]?.body))).toMatchObject({ units: "lb", timezone: "UTC" });
});

test("Delete my account opens a sheet that asks for the email address", async () => {
  stubFetch({ "GET /api/v1/auth/me": () => json(fakeMe) });
  const user = userEvent.setup();
  renderSettings();

  await user.click(await screen.findByRole("button", { name: "Delete my account" }));
  const sheet = screen.getByRole("dialog", { name: "Delete my account" });
  expectInOrder(
    within(sheet).getByRole("button", { name: "Cancel" }),
    within(sheet).getByRole("heading", { name: "Delete my account" }),
    within(sheet).getByText(/^Deletes your account and everything in it: plans, workouts/),
    within(sheet).getByLabelText("Type your email address to confirm"),
    within(sheet).getByRole("button", { name: "Delete my account" }),
  );
  await user.click(within(sheet).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});
