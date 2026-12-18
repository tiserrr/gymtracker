# Redesign 2 follow-ups

Open items found while building `redesign-2` (December 2026). Each item says what to do and
when.

## Accepted limits

| Id | Item | When |
|---|---|---|
| R2-1 | A fix made offline to a workout the server already has is not shown in the kept prepared workouts until the next answer. The kept answer already counts the workout with its old figures, and the phone cannot take a set back out of the server's bests (they are maxima). Example: a workout synced with 80 kg, later corrected to 70 kg without signal; the next offline workout still sees 80 kg as the best. After the sync, `onSynced` makes `prepare` stale and the next answer is right. A workout finished on this phone and not yet in an answer is not affected: its own fold is replaced on every fix | Accepted. Revisit if the server sends per-session facts with the prepared workout |
| R2-2 | The next-plate text equivalent on Rest ("Next plate 80 kg, 5 kg to go") leaves out the lift name, because `Reward.goal` does not carry its lift; in a superset the goal can be the partner's | Accepted. Add the lift's slug and name to `Reward.goal` when Rest or Finish next needs them |
| R2-3 | "Delete this workout" on "Nothing logged yet" needs the server: without signal `deleteSession` fails with "Could not delete it. Check your connection and try again.", also for a workout that never reached the server. The workout stays open and can be deleted once there is signal | Accepted. Revisit if the queue learns whether the server ever received a session, so one it never had can be dropped on the phone alone |
