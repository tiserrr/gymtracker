import { bell, metal, noise, recipe, tone, VIBRATION } from "./recipes";

// The owner chose these sounds by ear (build plan 2, Task 7): every number below is from that
// table, written the way the table writes it.

test("a tone is a sine unless it says otherwise; a noise burst is band-passed at its pitch", () => {
  expect(tone(0.1, 900, 0.05, 0.1)).toEqual({
    kind: "tone",
    at: 0.1,
    hz: 900,
    length: 0.05,
    gain: 0.1,
    wave: "sine",
  });
  expect(tone(0, 660, 0.09, 0.18, "triangle").wave).toBe("triangle");
  expect(noise(0, 0.06, 0.9, 1800)).toEqual({
    kind: "noise",
    at: 0,
    length: 0.06,
    gain: 0.9,
    hz: 1800,
  });
});

test("metal: four partials at 1, 2.76, 5.4 and 8.93 times, each shorter and quieter", () => {
  const partials = metal(0.14, 310, 0.16, 0.2);
  expect(partials.map((p) => p.at)).toEqual([0.14, 0.14, 0.14, 0.14]);
  expect(partials.map((p) => p.wave)).toEqual(["sine", "sine", "sine", "sine"]);
  const hz = [310, 855.6, 1674, 2768.3];
  const length = [0.16, 0.1, 0.16 / 2.2, 0.16 / 2.8];
  const gain = [0.2, 0.2 / 2.3, 0.2 / 3.6, 0.2 / 4.9];
  partials.forEach((partial, i) => {
    expect(partial.hz).toBeCloseTo(hz[i]!, 6);
    expect(partial.length).toBeCloseTo(length[i]!, 6);
    expect(partial.gain).toBeCloseTo(gain[i]!, 6);
  });
});

test("bell: the note, and its octave at 0.6 of the length and 0.3 of the gain", () => {
  const [note, octave] = bell(0.13, 880, 0.8, 0.18);
  expect(note).toEqual(tone(0.13, 880, 0.8, 0.18));
  expect(octave!.at).toBe(0.13);
  expect(octave!.hz).toBe(1760);
  expect(octave!.length).toBeCloseTo(0.48, 9);
  expect(octave!.gain).toBeCloseTo(0.054, 9);
  expect(octave!.wave).toBe("sine");
});

describe("each cell of the table", () => {
  test.each([
    ["metal", "set", [noise(0, 0.06, 0.9, 1800), ...metal(0, 310, 0.16, 0.2)]],
    ["metal", "tick", [noise(0, 0.03, 0.5, 3200), tone(0, 900, 0.05, 0.1)]],
    ["metal", "go", [noise(0, 0.04, 0.5, 2600), ...metal(0, 620, 0.7, 0.24)]],
    [
      "metal",
      "win",
      [...metal(0, 440, 1.5, 0.22), ...metal(0.14, 587, 1.6, 0.2), ...metal(0.28, 880, 1.9, 0.18)],
    ],
    ["bells", "set", bell(0, 523, 0.35, 0.2)],
    ["bells", "tick", bell(0, 784, 0.12, 0.12)],
    ["bells", "go", [...bell(0, 659, 0.7, 0.2), ...bell(0.13, 880, 0.8, 0.18)]],
    [
      "bells",
      "win",
      [
        ...bell(0, 523, 1.1, 0.18),
        ...bell(0.12, 659, 1.1, 0.18),
        ...bell(0.24, 784, 1.1, 0.18),
        ...bell(0.36, 1047, 1.1, 0.18),
      ],
    ],
    ["beeps", "set", [tone(0, 660, 0.09, 0.18, "triangle")]],
    ["beeps", "tick", [tone(0, 880, 0.06, 0.14, "triangle")]],
    ["beeps", "go", [tone(0, 1175, 0.28, 0.22, "triangle")]],
    [
      "beeps",
      "win",
      [
        tone(0, 880, 0.18, 0.2, "triangle"),
        tone(0.11, 1109, 0.18, 0.2, "triangle"),
        tone(0.22, 1319, 0.18, 0.2, "triangle"),
      ],
    ],
  ] as const)("%s, %s", (style, moment, voices) => {
    expect(recipe(style, moment, 1)).toEqual(voices);
  });
});

test("the volume scales every gain and nothing else", () => {
  const full = recipe("metal", "set", 1);
  const half = recipe("metal", "set", 0.5);
  expect(half).toEqual(full.map((voice) => ({ ...voice, gain: voice.gain * 0.5 })));
});

test("vibration: set 15 ms, go 60-40-60, win 40-40-40-40-120, tick none", () => {
  expect(VIBRATION).toEqual({
    set: [15],
    tick: null,
    go: [60, 40, 60],
    win: [40, 40, 40, 40, 120],
  });
});
