# Redesign 2 follow-ups

Open items found while building `redesign-2` (December 2026). Each item says what to do and
when.

## Accepted limits

| Id | Item | When |
|---|---|---|
| R2-1 | A fix made offline to a workout the server already has is not shown in the kept prepared workouts until the next answer. The kept answer already counts the workout with its old figures, and the phone cannot take a set back out of the server's bests (they are maxima). Example: a workout synced with 80 kg, later corrected to 70 kg without signal; the next offline workout still sees 80 kg as the best. After the sync, `onSynced` makes `prepare` stale and the next answer is right. A workout finished on this phone and not yet in an answer is not affected: its own fold is replaced on every fix | Accepted. Revisit if the server sends per-session facts with the prepared workout |
