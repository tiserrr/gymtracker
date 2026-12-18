# Redesign 2 follow-ups

Open items found while building `redesign-2` (December 2026). Each item says what to do and
when.

## Accepted limits

| Id | Item | When |
|---|---|---|
| R2-1 | A fix made offline to a workout the server already has is not shown in the kept prepared workouts until the next answer. The kept answer already counts the workout with its old figures, and the phone cannot take a set back out of the server's bests (they are maxima). Example: a workout synced with 80 kg, later corrected to 70 kg without signal; the next offline workout still sees 80 kg as the best. After the sync, `onSynced` makes `prepare` stale and the next answer is right. A workout finished on this phone and not yet in an answer is not affected: its own fold is replaced on every fix | Accepted. Revisit if the server sends per-session facts with the prepared workout |
| R2-2 | The next-plate text equivalent on Rest ("Next plate 80 kg, 5 kg to go") leaves out the lift name, because `Reward.goal` does not carry its lift; in a superset the goal can be the partner's | Accepted. Add the lift's slug and name to `Reward.goal` when Rest or Finish next needs them |
| R2-3 | "Delete this workout" on "Nothing logged yet" needs the server: without signal `deleteSession` fails with "Could not delete it. Check your connection and try again.", also for a workout that never reached the server. The workout stays open and can be deleted once there is signal | Accepted. Revisit if the queue learns whether the server ever received a session, so one it never had can be dropped on the phone alone |
| R2-4 | The phone may list the plates won in a slightly different order from the server: it divides by the start without `max(start, 1)` and keeps the order the sets were done on a tie, where the server orders by value, then by slug. Only the order differs, and only until the server's summary replaces the phone's | Accepted, cosmetic. Align `rewards.ts` with `_won_plates` if the order ever matters |
| R2-5 | The blocks landing on Rest and Finish take about 1.2 s for 17 blocks (a stagger), against spec §2.8's 800 ms. Taps are never delayed | Accepted. Shorten the stagger when the reward screens are next touched |
| R2-6 | A plate won through Edit (All sets) gets no reward moment, as an edit does not replay, and a plate won on Rest is not announced to screen readers | Accepted. Add a polite announcement of the win when Rest or Finish is next touched |
| R2-7 | The "Undo" toast cannot be reached by keyboard while Swap is open (it lasts 6 s) | Accepted, narrow |
| R2-8 | An edit or removal made during a rest reaches the server only at the next Set done or after 30 s | Accepted. A `syncNow` after `SET_EDIT` and `SET_REMOVE` would be cheap |
| R2-9 | Bests compare the stored kg, not the value in the unit shown. The conversion is deterministic, so typing the same value again gives the same kg | Accepted |
| R2-10 | A session renamed after an `id_conflict` can be folded into the kept prepared workouts under both ids | Accepted, rare. Unfold the old id on rename if it shows up |
| R2-11 | `load_facts` reads the whole history for every prepare and summary | Plan 4's five-year timing check (spec §9) |
| R2-12 | A finished session opened from another device: no flow in this plan opens one | Plan 4 ("past workout" sheet): check the phone's figures do not count it twice before the server's summary arrives |
| R2-13 | Smaller notes, each harmless: focus modality is reset only by Tab (Enter after a click, then Escape, is Set done); the timer does not re-arm on `visibilitychange` (cosmetic); the old mute key is removed even when storage is full; `pending()` sends a done-but-active workout once as active; `findResumable` clears the failed flag (a refused session is retried); Done on Finish is tappable for a moment after it settles (idempotent); the double-tap test checks busy, not the send count; e2e rows are matched by visible text; the 264 px plate picture is slightly soft from 112 to 132 px; the summary of an unfinished session has no test (it returns no plates) | Accepted. Pick up when the code is next touched |
| R2-16 | In `syncNow` (`offline/sync.ts`), if `counts()` rejects (the phone's storage failing), the run's promise rejects and `running` is never cleared, so every later sync gets the same rejection until the page reloads. Older than this plan | Wrap the run's loop in `try/finally` when sync is next touched |

## For the owner

| Id | Item | When |
|---|---|---|
| R2-14 | The mute on Rest is kept per device and silences every sound, also Set done on Lift. Lift has no sound control, and Sounds shows all four switches on (its play buttons play anyway), so a mute from last week can only be found on a Rest screen. The pictures show no row for it | Done: the owner chose a "Muted on Rest" switch in Sounds, in its own group right under Volume, with the line "Silences every sound until you turn it off. Rest has the same switch." It reads and writes the same `muted` in `gt.sounds`, so turning it off there unmutes Rest. The moment switches and volume stay editable while muted, and the play buttons still play (a preview is a tap) |
| R2-15 | Looks: on rest-desktop the "to your plate" line and Edit read heavier than in the picture; in allsets-phone the superset groups have almost no gap between them | Owner's look at the built screens; no rule is broken |
