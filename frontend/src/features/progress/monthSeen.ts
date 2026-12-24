// Which month's page this device has been told of, so that Today says "Your November is ready"
// only until it is opened or closed. Kept on the device alone.
const KEY = "gt.month-seen";

/** Set where the device refuses to store, and held until the app is opened again. */
let held: string | null = null;

/** The month before the one of `date` ("2027-01-03" gives "2026-12"). */
export function lastMonth(date: string): string {
  const [year, month] = [Number(date.slice(0, 4)), Number(date.slice(5, 7))];
  return month === 1 ? `${year - 1}-12` : `${year}-${String(month - 1).padStart(2, "0")}`;
}

export function isMonthSeen(month: string): boolean {
  if (held === month) return true;
  try {
    return localStorage.getItem(KEY) === month;
  } catch {
    return false;
  }
}

export function markMonthSeen(month: string): void {
  try {
    localStorage.setItem(KEY, month);
  } catch {
    held = month;
  }
}
