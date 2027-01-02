import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ME_KEY } from "../../api/client";
import { expectInOrder, fakeMe, json, renderScreen, stubFetch } from "../../test/render";
import { Notices } from "../../components/Notices";
import { clearNotices } from "../../lib/notices";
import { defaultSounds } from "../../lib/sound/settings";
import { SAVE_AFTER_MS, SettingsScreen } from "./SettingsScreen";

function renderSettings(me = fakeMe) {
  const result = renderScreen(<SettingsScreen />, "/settings");
  result.queryClient.setQueryData(ME_KEY, me);
  // Notes live outside the screen (in the app shell), so they outlast it.
  render(<Notices />);
  return result;
}

afterEach(() => {
  vi.useRealTimers();
  act(() => clearNotices());
});

const puts = (fetchMock: ReturnType<typeof stubFetch>) =>
  fetchMock.mock.calls
    .filter(([, init]) => init?.method === "PUT")
    .map(([, init]) => JSON.parse(String(init?.body)));

/** Waits for the screen with real timers, then holds the clock still. */
async function settledWithFakeTimers() {
  await screen.findByRole("heading", { level: 1, name: "Settings" });
  vi.useFakeTimers();
}

const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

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
    screen.getByRole("link", { name: /^Sounds/ }),
    screen.getByLabelText("Barbell"),
    screen.getByLabelText("Other"),
    screen.getByLabelText("Seconds per rep"),
    screen.getByLabelText("Setup per exercise"),
    screen.getByRole("switch", { name: "Pain scores" }),
    screen.getByRole("button", { name: "Download my data" }),
    screen.getByRole("link", { name: "How your data is handled" }),
    screen.getByText("Signed in as"),
    screen.getByRole("button", { name: "Sign out" }),
    screen.getByRole("button", { name: "Delete my account" }),
  );
  expect(screen.getByText("sam@example.test")).toBeVisible();
  // Settings save as they change: there is no Save button.
  expect(screen.queryByRole("button", { name: "Save settings" })).toBeNull();
});

test("the Sounds row shows the style chosen on this device and opens Sounds", async () => {
  stubFetch({ "GET /api/v1/auth/me": () => json(fakeMe) });
  localStorage.setItem("gt.sounds", JSON.stringify({ ...defaultSounds(), style: "bells" }));
  renderSettings();

  const row = await screen.findByRole("link", { name: /^Sounds/ });
  expect(row).toHaveTextContent("Soft bells");
  expect(row).toHaveAttribute("href", "/settings/sounds");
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

test("a burst of taps is saved once, after the last tap has settled", async () => {
  const fetchMock = stubFetch({
    "GET /api/v1/auth/me": () => json(fakeMe),
    "PUT /api/v1/me/settings": () => json(fakeMe.settings),
  });
  renderSettings();
  await settledWithFakeTimers();
  const more = screen.getByRole("button", { name: "More Barbell" });

  fireEvent.click(more);
  await tick(100);
  fireEvent.click(more);
  await tick(100);
  fireEvent.click(more);
  await tick(SAVE_AFTER_MS - 1);
  expect(puts(fetchMock)).toHaveLength(0);
  await tick(1);
  expect(puts(fetchMock)).toHaveLength(1);
  expect(puts(fetchMock)[0].increments.barbell).toBe(3.25);
});

test("holding a stepper is saved once, after it is let go", async () => {
  const fetchMock = stubFetch({
    "GET /api/v1/auth/me": () => json(fakeMe),
    "PUT /api/v1/me/settings": () => json(fakeMe.settings),
  });
  renderSettings();
  await settledWithFakeTimers();
  const more = screen.getByRole("button", { name: "More Barbell" });

  fireEvent.pointerDown(more);
  await tick(400 + 90 * 2); // the first step, then three repeats
  fireEvent.pointerUp(more);
  fireEvent.click(more);
  await tick(SAVE_AFTER_MS + 1000);

  expect(puts(fetchMock)).toHaveLength(1);
  expect(puts(fetchMock)[0].increments.barbell).toBe(3.5);
});

test("a failed save says so and offers to send the settings again", async () => {
  let fail = true;
  const fetchMock = stubFetch({
    "GET /api/v1/auth/me": () => json(fakeMe),
    "PUT /api/v1/me/settings": () => {
      if (fail) throw new TypeError("offline");
      return json({ ...fakeMe.settings, units: "lb" });
    },
  });
  const user = userEvent.setup();
  renderSettings();

  await user.click(await screen.findByRole("radio", { name: "lb" }));
  expect(
    await screen.findByText("Could not save your settings. Check your connection and try again."),
  ).toBeInTheDocument();
  // The form goes back to what the server has; Try again sends what was chosen.
  expect(screen.getByRole("radio", { name: "kg" })).toBeChecked();
  fail = false;
  await user.click(screen.getByRole("button", { name: "Try again" }));

  expect(await screen.findByText("Settings saved.")).toBeInTheDocument();
  expect(screen.getByRole("radio", { name: "lb" })).toBeChecked();
  expect(puts(fetchMock)).toHaveLength(2);
  expect(puts(fetchMock)[1]).toEqual(puts(fetchMock)[0]);
  expect(puts(fetchMock)[1]).toMatchObject({ units: "lb" });
});

test("leaving right after a change still saves it", async () => {
  const fetchMock = stubFetch({
    "GET /api/v1/auth/me": () => json(fakeMe),
    "PUT /api/v1/me/settings": () => json({ ...fakeMe.settings, units: "lb" }),
  });
  const user = userEvent.setup();
  const { router } = renderSettings();

  await user.click(await screen.findByRole("radio", { name: "lb" }));
  await act(() => router.navigate({ to: "/" }));
  expect(await screen.findByText("Home marker")).toBeInTheDocument();

  await waitFor(() => expect(puts(fetchMock)).toHaveLength(1));
  expect(puts(fetchMock)[0]).toMatchObject({ units: "lb" });
});

test("a save that fails after leaving the screen is still reported, with Try again", async () => {
  let fail = true;
  const fetchMock = stubFetch({
    "GET /api/v1/auth/me": () => json(fakeMe),
    "PUT /api/v1/me/settings": () => {
      if (fail) throw new TypeError("offline");
      return json({ ...fakeMe.settings, units: "lb" });
    },
  });
  const user = userEvent.setup();
  const { router } = renderSettings();

  await user.click(await screen.findByRole("radio", { name: "lb" }));
  await act(() => router.navigate({ to: "/" }));

  expect(
    await screen.findByText("Could not save your settings. Check your connection and try again."),
  ).toBeInTheDocument();
  fail = false;
  await user.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("Settings saved.")).toBeInTheDocument();
  expect(puts(fetchMock)).toHaveLength(2);
  expect(puts(fetchMock)[1]).toMatchObject({ units: "lb" });
});
