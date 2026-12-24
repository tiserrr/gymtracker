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
