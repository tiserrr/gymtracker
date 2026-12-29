import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { inSentence } from "./exerciseName";

const small = (name: string) => inSentence({ name, own: false });

test.each([
  ["Leg Press", "leg press"],
  ["Leg press", "leg press"],
  ["Romanian Deadlift", "Romanian deadlift"],
  ["Romanian deadlift", "Romanian deadlift"],
  ["EZ-Bar Curl", "EZ-bar curl"],
  ["Chest-Supported T-Bar Row", "chest-supported T-bar row"],
  ["Smith Machine Squat", "Smith machine squat"],
  ["McGill Curl-Up", "McGill curl-up"],
  ["Prone Y-T-W", "prone Y-T-W"],
  ["B-Stance Romanian Deadlift", "B-stance Romanian deadlift"],
  ["90/90 Hip Switch", "90/90 hip switch"],
  ["Barbell Squat To A Bench", "barbell squat to a bench"],
  ["World's Greatest Stretch", "world's greatest stretch"],
  ["Conan's Wheel", "Conan's wheel"],
])("%s is written %s in a sentence", (name, said) => {
  expect(small(name)).toBe(said);
});

test("the person's own exercise stays as they wrote it", () => {
  expect(inSentence({ name: "Garage Rope Thing", own: true })).toBe("Garage Rope Thing");
});

const backend = (file: string) => readFileSync(resolve("..", "backend", file), "utf8");

/**
 * The words of the whole library that keep a capital, to read through: a new exercise named after
 * someone changes this list, and then says whether the rule knows the name.
 */
test("the capitals left in the library's names are the ones that belong there", () => {
  const imported = backend("tests/data/dataset-names.txt")
    .split("\n")
    .map((line) => line.split("\t")[1] ?? "");
  const ours = ["custom-exercises", "strength-exercises", "dataset-names"].flatMap((file) =>
    [...backend(`src/gymtracker/exercises/data/${file}.yaml`).matchAll(/^ {2}name: (.+)$/gm)].map(
      (found) => found[1]!,
    ),
  );
  const names = [...imported, ...ours].filter(Boolean);
  expect(names.length).toBeGreaterThan(850);

  const kept = new Set(names.flatMap((name) => small(name).match(/[\p{L}'’]*\p{Lu}[\p{L}'’]*/gu) ?? []));

  expect([...kept].sort().join(" ")).toBe(
    "Achilles Arnold Atlas B Bayesian Bosu Bradford Bulgarian Conan's Copenhagen Cuban DB EZ " +
      "Frankenstein Gironda IT JM Janda Jefferson London McGill Meadows Nordic Olympic Otis Pallof " +
      "Pendlay Romanian Russian SMR Smith Spanish Svend T Tate Turkish V W Y Z Zercher Zottman",
  );
});
