// How often this device has been cleared since the app was opened. Whoever reads something, waits,
// and then writes it back compares the number: if it changed, what they hold is of before the
// clearing and must not be stored again.
let count = 0;

export const clearings = () => count;

/** Call it before clearing, so that nothing is written behind it. */
export function deviceCleared(): void {
  count += 1;
}

let emptied = 0;

/** How often everything went, workouts too (withdrawn health consent keeps those). */
export const emptyings = () => emptied;

/** As `deviceCleared`, before the workouts go as well. */
export function deviceEmptied(): void {
  emptied += 1;
  deviceCleared();
}

export class ClearedMeanwhile extends Error {
  constructor() {
    super("cleared_meanwhile");
    this.name = "ClearedMeanwhile";
  }
}
