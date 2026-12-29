// An exercise's name in the middle of a sentence: "instead of leg press". The library writes names
// like titles ("Romanian Deadlift"), so there each word goes small unless it is someone's name, a
// place, or letters that stand for something ("EZ-bar curl", "T-bar row"). A name the person wrote
// themself is never touched. This is the only place that decides it.

/** Words of the library that are names, in the middle of a sentence too. */
const PROPER = new Set(
  (
    "Achilles Arnold Atlas Bayesian Bosu Bradford Bulgarian Conan's Copenhagen Cuban Frankenstein " +
    "Gironda Janda Jefferson London Meadows Nordic Olympic Otis Pallof Pendlay Romanian Russian " +
    "Smith Spanish Svend Tate Turkish Zercher Zottman"
  ).split(" "),
);

/** "Deadlift", "World's", and "A" as a word: not "EZ", "JM", "McGill" or the "T" of a T-bar. */
const ORDINARY = /^(?:A|\p{Lu}[\p{Ll}'’.]+)$/u;

export interface ExerciseName {
  name: string;
  /** The person's own exercise, whose name is as they wrote it. */
  own: boolean;
}

export function inSentence({ name, own }: ExerciseName): string {
  if (own) return name;
  return name
    .split(/([\s\-/,()]+)/)
    .map((word) => (ORDINARY.test(word) && !PROPER.has(word) ? word.toLowerCase() : word))
    .join("");
}
