import { defaultSounds, readSounds, saveSounds, type SoundSettings } from "./settings";

const KEY = "gt.sounds";

test("defaults: gym metal at 70%, every moment on, not muted, vibration on", () => {
  expect(readSounds()).toEqual({
    style: "metal",
    volume: 0.7,
    on: { set: true, tick: true, go: true, win: true },
    muted: false,
    vibrate: true,
  });
  expect(defaultSounds()).toEqual(readSounds());
});

test("choices are kept on this device", () => {
  const chosen: SoundSettings = {
    style: "bells",
    volume: 0.35,
    on: { set: true, tick: false, go: true, win: false },
    muted: true,
    vibrate: false,
  };
  saveSounds(chosen);
  expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual(chosen);
  expect(readSounds()).toEqual(chosen);
});

test.each([
  ["not JSON", "{oops"],
  ["not an object", "7"],
  ["null", "null"],
  ["an unknown style", JSON.stringify({ ...defaultSounds(), style: "horns" })],
  ["a volume above 1", JSON.stringify({ ...defaultSounds(), volume: 1.5 })],
  ["a volume below 0", JSON.stringify({ ...defaultSounds(), volume: -0.1 })],
  ["a volume that is text", JSON.stringify({ ...defaultSounds(), volume: "0.5" })],
  ["no switches", JSON.stringify({ ...defaultSounds(), on: null })],
  ["a switch missing", JSON.stringify({ ...defaultSounds(), on: { set: true, tick: true, go: true } })],
  ["mute that is text", JSON.stringify({ ...defaultSounds(), muted: "yes" })],
  ["vibration that is a number", JSON.stringify({ ...defaultSounds(), vibrate: 1 })],
])("broken data (%s) reads as the defaults", (_case, stored) => {
  localStorage.setItem(KEY, stored);
  expect(readSounds()).toEqual(defaultSounds());
});

test("unknown fields are dropped", () => {
  localStorage.setItem(KEY, JSON.stringify({ ...defaultSounds(), extra: 1 }));
  expect(readSounds()).toEqual(defaultSounds());
});

test("the old rest mute is read once, as muted, then the new key holds it", () => {
  localStorage.setItem("gt.rest-sound-off", "1");
  expect(readSounds().muted).toBe(true);
  expect(localStorage.getItem("gt.rest-sound-off")).toBeNull();
  expect(JSON.parse(localStorage.getItem(KEY)!).muted).toBe(true);
  expect(readSounds().muted).toBe(true);
});

test("an old rest mute that was turned back off reads as not muted", () => {
  localStorage.setItem("gt.rest-sound-off", "0");
  expect(readSounds().muted).toBe(false);
  expect(localStorage.getItem("gt.rest-sound-off")).toBeNull();
});

test("the new key wins over an old mute left behind", () => {
  saveSounds({ ...defaultSounds(), muted: false });
  localStorage.setItem("gt.rest-sound-off", "1");
  expect(readSounds().muted).toBe(false);
});

test("storage that refuses (private mode, full) gives the defaults and throws nothing", () => {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new Error("denied");
  });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("full");
  });
  try {
    expect(readSounds()).toEqual(defaultSounds());
    expect(() => saveSounds(defaultSounds())).not.toThrow();
  } finally {
    vi.restoreAllMocks();
  }
});
