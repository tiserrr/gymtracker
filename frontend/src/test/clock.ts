// "Today" of every unit test, so that a test which says "9 December" or finds no month card holds on
// any day it is run. Only what the clock says is moved: it goes on at its usual pace, and timers are
// the real ones. A test about dates sets its own with `vi.useFakeTimers` or `vi.setSystemTime`, and
// comes back to this day with `vi.useRealTimers`.

/** A Wednesday after a month's first seven days, on which Today has a card of its own. */
const TODAY = "2026-12-16T12:00:00Z";

const RealDate = Date;
const ahead = RealDate.parse(TODAY) - RealDate.now();
const now = () => RealDate.now() + ahead;

globalThis.Date = class extends RealDate {
  constructor(...given: []) {
    // Typed as the empty call, the only one that is changed.
    super(...((given.length > 0 ? given : [now()]) as []));
  }
  static override now = now;
} as DateConstructor;
