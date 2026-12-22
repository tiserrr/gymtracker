import { fireEvent, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { forgetAudioForTests } from "../../lib/sound/player";
import { defaultSounds, readSounds, saveSounds } from "../../lib/sound/settings";
import { audio, installFakeAudio } from "../../test/fakeAudio";
import { expectInOrder, renderScreen } from "../../test/render";
import { SoundsScreen } from "./SoundsScreen";

type Device = "android" | "iphone" | "computer";

/** Android phones have a vibrate function and a touch screen; iPhones only the touch screen. */
function device(kind: Device) {
  vi.stubGlobal("navigator", {
    ...navigator,
    vibrate: kind === "iphone" ? undefined : () => true,
  });
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(pointer: coarse)" ? kind !== "computer" : false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

async function renderSounds(kind: Device = "iphone") {
  device(kind);
  const result = renderScreen(<SoundsScreen />, "/settings/sounds");
  await screen.findByRole("heading", { level: 1, name: "Sounds" });
  return result;
}

const MOMENTS = [
  "Set done, rest starts",
  "Last 3 seconds of rest",
  "Rest over, next set",
  "Plate won, workout done",
];

beforeEach(() => {
  forgetAudioForTests();
  installFakeAudio();
});

test("reads as its picture: style, volume, when to play, then vibration on its own", async () => {
  await renderSounds();

  expect(screen.getByText("Saved on this device")).toBeVisible();
  const groups = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
  expect(groups).toEqual(["Style", "Volume", "When to play"]);
  // The mute on Rest has its own row, between the volume and the moments (R2-14).
  expectInOrder(
    screen.getByRole("slider", { name: "Volume" }),
    screen.getByRole("switch", { name: "Muted on Rest" }),
    screen.getByRole("switch", { name: MOMENTS[0] }),
  );
  expect(screen.getByText("Vibration")).toBeVisible();

  const styles = within(screen.getByRole("region", { name: "Style" })).getAllByRole("button");
  expect(styles.map((b) => b.textContent)).toEqual(["Gym metal", "Soft bells", "Clean beeps"]);
  expect(styles[0]).toHaveAttribute("aria-current", "true");
  expect(styles[1]).not.toHaveAttribute("aria-current");

  const volume = screen.getByRole("slider", { name: "Volume" });
  expect(volume).toHaveValue("70");
  expect(volume).toHaveAttribute("aria-valuetext", "70%");
  expect(screen.getByText("70%")).toBeVisible();

  for (const moment of MOMENTS) {
    expect(screen.getByRole("switch", { name: moment })).toHaveAttribute("aria-checked", "true");
  }
  expectInOrder(
    ...MOMENTS.flatMap((moment) => [
      screen.getByRole("button", { name: `Play: ${moment}` }),
      screen.getByRole("switch", { name: moment }),
    ]),
  );
});

test("the way back goes to Settings", async () => {
  await renderSounds();
  expect(screen.getByRole("link", { name: "Back" })).toHaveAttribute("href", "/settings");
});

test("choices are kept after a reload", async () => {
  const user = userEvent.setup();
  const first = await renderSounds();

  await user.click(screen.getByRole("button", { name: "Clean beeps" }));
  fireEvent.change(screen.getByRole("slider", { name: "Volume" }), { target: { value: "35" } });
  await user.click(screen.getByRole("switch", { name: "Last 3 seconds of rest" }));
  expect(screen.getByText("35%")).toBeVisible();
  first.unmount();

  await renderSounds();
  expect(screen.getByRole("button", { name: "Clean beeps" })).toHaveAttribute("aria-current", "true");
  expect(screen.getByRole("slider", { name: "Volume" })).toHaveValue("35");
  expect(screen.getByRole("switch", { name: "Last 3 seconds of rest" })).toHaveAttribute(
    "aria-checked",
    "false",
  );
  expect(readSounds()).toMatchObject({
    style: "beeps",
    volume: 0.35,
    on: { set: true, tick: false, go: true, win: true },
  });
});

test("a play button plays its moment in the chosen style, even when switched off", async () => {
  const user = userEvent.setup();
  await renderSounds();
  await user.click(screen.getByRole("button", { name: "Clean beeps" }));
  await user.click(screen.getByRole("switch", { name: "Last 3 seconds of rest" }));

  await user.click(screen.getByRole("button", { name: "Play: Last 3 seconds of rest" }));
  // Clean beeps, tick: one 880 Hz triangle.
  expect(audio()!.tones().map((t) => [t.hz, t.wave])).toEqual([[880, "triangle"]]);
});

test("iPhone: the vibration row says why there is no switch", async () => {
  await renderSounds("iphone");
  expect(screen.getByText("iPhone does not allow this for web apps")).toBeVisible();
  expect(screen.queryByRole("switch", { name: /Vibration/ })).toBeNull();
});

test("a computer: the vibration row says where it works", async () => {
  await renderSounds("computer");
  expect(screen.getByText("Works on Android phones")).toBeVisible();
  expect(screen.queryByRole("switch", { name: /Vibration/ })).toBeNull();
});

test("Android: vibration is a switch, on at first, kept after a reload", async () => {
  const user = userEvent.setup();
  const first = await renderSounds("android");
  const vibration = screen.getByRole("switch", { name: "Vibration" });
  expect(vibration).toHaveAttribute("aria-checked", "true");
  await user.click(vibration);
  first.unmount();

  await renderSounds("android");
  expect(screen.getByRole("switch", { name: "Vibration" })).toHaveAttribute("aria-checked", "false");
  expect(readSounds().vibrate).toBe(false);
});

test("the mute on Rest shows here, and turning it off unmutes Rest too", async () => {
  const user = userEvent.setup();
  saveSounds({ ...defaultSounds(), muted: true });
  await renderSounds();

  const muted = screen.getByRole("switch", { name: "Muted on Rest" });
  expect(muted).toHaveAttribute("aria-checked", "true");
  expect(muted).toHaveAccessibleDescription(
    "Silences every sound until you turn it off. Rest has the same switch.",
  );
  // Muted, the other choices stay as they were and can still be changed.
  expect(screen.getByRole("switch", { name: MOMENTS[0] })).toHaveAttribute("aria-checked", "true");
  expect(screen.getByRole("slider", { name: "Volume" })).toBeEnabled();

  await user.click(muted);
  expect(muted).toHaveAttribute("aria-checked", "false");
  // The one value the Rest switch reads.
  expect(readSounds().muted).toBe(false);

  await user.click(muted);
  expect(readSounds()).toMatchObject({ muted: true, on: { set: true, tick: true, go: true, win: true } });
});

test("muted, a play button still plays: the person asked for that preview", async () => {
  const user = userEvent.setup();
  saveSounds({ ...defaultSounds(), muted: true });
  await renderSounds();

  await user.click(screen.getByRole("button", { name: "Play: Set done, rest starts" }));
  expect(audio()!.tones().length).toBeGreaterThan(0);
});
