// Which month's page this device has been told of, so that Today says "Your November is ready"
// only until it is opened or closed. Kept on the device alone, with the person it is of: it goes
// when they sign out or someone else signs in (offline/db.ts), and a tab that still shows them
// closes nothing for the next person.
const KEY = "gt.month-seen";

/** The same in memory: the device may refuse to store it. */
let held: string | null = null;

const entry = (user: string, month: string) => `${user} ${month}`;

/** The month before the one of `date` ("2027-01-03" gives "2026-12"). */
export function lastMonth(date: string): string {
  const [year, month] = [Number(date.slice(0, 4)), Number(date.slice(5, 7))];
  return month === 1 ? `${year - 1}-12` : `${year}-${String(month - 1).padStart(2, "0")}`;
}

export function isMonthSeen(user: string, month: string): boolean {
  if (held === entry(user, month)) return true;
  try {
    return localStorage.getItem(KEY) === entry(user, month);
  } catch {
    return false;
  }
}

export function markMonthSeen(user: string, month: string): void {
  held = entry(user, month);
  try {
    localStorage.setItem(KEY, held);
  } catch {
    // Storage full or switched off: it lasts until the app is opened again.
  }
}

export function forgetMonthSeen(): void {
  held = null;
  try {
    localStorage.removeItem(KEY);
  } catch {
    // Switched off: nothing was stored.
  }
}
