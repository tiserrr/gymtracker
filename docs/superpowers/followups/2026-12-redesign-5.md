# Redesign 5 follow-ups

Open items found while building `redesign-5` (December 2026). Each item says what happens, how
to see it, and what to do.

| Id | Item | What to do |
|---|---|---|
| R5-1 | Rowing the same 250 m more slowly counts as a personal best and as "went up" in Compare: the rule is "the longest time or the longest distance" (spec §5.4), on the server and in the browser. Steps: log 250 m in 72 s, then 250 m in 76 s; open Records | The owner decides. If slower must not count, a time is only compared between sets without a distance, in `bests.py`, `bests.ts` and the shared fixture |
| R5-2 | "Within 5 minutes of the plan" counts seconds, the screen rounds to minutes: a workout shown as 65 min against 60 min can be outside by seconds | Accepted, or round before comparing |
| R5-3 | A set removed and logged again much later can leave one false gap in "From one set to the next" | Rare; the usual value is a median and hides it |
| R5-4 | A workout deleted without signal leaves the columns of Time and the list of Records at once. The highlights and the month pages change only with the server's next answer | Accepted, near R4-5 |
| R5-5 | In a window about 1100 px wide at 200% text the six views of Progress do not fit in one row: "Records" stands alone on a second line. Everything can be reached. | Shared with `.segments`; let the views scroll as on the phone, if it bothers |
| R5-6 | A plan change whose answer was lost, and those waiting behind it, are kept in memory only. Steps: on weak signal change the plan until "it is not known yet" shows; close the app before signal is back; open it again. If the change had not arrived, it is gone. The text says to keep the app open. Signing out does not ask about it either | Keep the waiting changes on the phone (their ops, base and revision id), send them when the app opens, and count them in the question at sign-out |
| R5-7 | "Save to plan" on Finish has its own request without a `revision_id`. Steps: finish a workout that changed the plan; press Save to plan; the server saves and the answer is lost; press again: it says the plan changed since the workout, though the changes are saved. They cannot be there twice. Found by reading | One `revision_id` for the screen, sent with every press (`features/workout/FinishSummary.tsx`) |
| R5-8 | After a lost answer and three refusals in a row (403, 429, 500), a first copy still on its way when the history is read makes "not saved" wrong, and making the change again adds it twice. Quick presses on "Check now" shorten the wait. Found by reading | Read the history only 30 s after the last lost answer |
| R5-9 | The reads of the plan and its history after a lost answer have no time limit, so one that hangs holds later plan changes. Found by reading | The same 20 s limit as for sending the change |
| R5-10 | Two date edges in `all-screens.spec.ts`: in the first 2.4 hours of the 1st of a month the workout that `first-weeks-1-compare-phone` needs falls in last month; the month pages take "last month" from the machine's time zone, the demo user's is UTC, so near midnight on the 1st they can differ | Fix the browser's clock and zone for those screens if a run ever fails on them |
| R5-11 | Without `CI=1` a browser test has 30 s; the longest of all-screens takes 23 s alone, so a fully parallel run on a small machine may pass the limit | Run it with `CI=1` (2 workers), or split the longest group |
