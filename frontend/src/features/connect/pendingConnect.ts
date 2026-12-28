// An agent's request that waits in this browser while the person signs in. The emailed link opens
// in a new tab and Google answers at "/", so nothing in an address could bring the request along.
//
// Only an id is kept, never an address: whatever is written here, the app can only be led to its
// own Connect page. For 30 minutes, as long as the server keeps the request.
const KEY = "gt.connect-request";
const KEPT_FOR_MS = 30 * 60_000;

const ID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const ONLY_ID = new RegExp(`^${ID}$`, "i");
const ENTRY = new RegExp(`^(${ID}) ([0-9]{1,15})$`, "i");

export function isRequestId(value: unknown): value is string {
  return typeof value === "string" && ONLY_ID.test(value);
}

export function keepRequest(id: string): void {
  if (!isRequestId(id)) return;
  try {
    localStorage.setItem(KEY, `${id} ${Date.now()}`);
  } catch {
    // Storage full or switched off: after signing in the person starts again from their agent.
  }
}

/** The request that waits here, if there is one and its time is not up. */
export function keptRequest(): string | null {
  try {
    const stored = localStorage.getItem(KEY);
    if (stored === null) return null;
    const [, id, keptAt] = ENTRY.exec(stored) ?? [];
    const age = Date.now() - Number(keptAt);
    if (id !== undefined && age >= 0 && age < KEPT_FOR_MS) return id;
    forgetRequest();
  } catch {
    // Switched off: nothing was stored.
  }
  return null;
}

export function forgetRequest(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // As above.
  }
}
