# 0005. Achievement plates are worked out from the log, never stored

Date: 2026-12-16
Status: Accepted with the redesign (`docs/superpowers/specs/2026-12-16-redesign-design.md`)

## Context

The redesign rewards progress with plates: a round weight reached on a lift, a number of workouts, a total weight lifted. Logged sets can be corrected, removed, deleted with their workout or arrive days late from a phone that was offline. The reward must appear at the gym with no signal.

## Options considered

- **A. Store each plate when it is won.** Fast to read, but every correction, deletion and late sync needs repair code, and a missed repair shows a plate nobody earned.
- **B. Work plates out on the server when asked.** Always right, but nothing at the gym without signal.
- **C. One pure function of the log, written once in Python and once in TypeScript, both run against the same cases.** Nothing to repair; works offline; two implementations to keep equal.

## Decision

Option C. `backend/src/gymtracker/progress/plates.py` and `frontend/src/lib/plates.ts` both pass every case in `fixtures/plate-cases.json`. No table stores a plate. The server's answer replaces the phone's after sync.

Only finished workouts count (the phone also counts the workout in progress), and only working sets that were not removed, with a weight above 0 and at least 1 rep.

**Terms.** A lift's *best* is its heaviest such set so far. Its *start* is the best after the first finished workout in which it has one (for a one-sided lift, once both sides are logged). Values are compared in the unit the user sees, rounded as `toDisplay` does (kg to 3 decimals, lb to 1).

| # | Rule | Example |
|---|---|---|
| 1 | Barbell, E-Z bar, machine, cable and "other": a plate every 10 kg, or every 20 lb | 60, 70, 80 kg; 120, 140, 160 lb |
| 2 | Dumbbells and kettlebells: every 2 kg up to 10, then every 5. In pounds: every 5 up to 25, then every 10 | 8, 10, 15, 20 kg; 20, 25, 35, 45 lb |
| 3 | Body only, bands, foam roll, medicine ball and exercise ball: no weight plates, even with a weight logged | Pull-up with 10 kg: none |
| 4 | Only plates above the start can be won | Start 62.5, best 75: the 70 is won, the 60 is not shown |
| 5 | A start exactly on a plate does not win it | Start 60, best 60: none won, next is 70 |
| 6 | A plate is won when the best reaches it | Best 79.5: not the 80. Best 80: the 80 |
| 7 | One set may win several | Best goes 62.5 to 85: 70 and 80. The 80 is shown large |
| 8 | Next is the first plate above the best. Progress to it = (best − base) ÷ (next − base); base is the highest plate at or under the best, or the start if that is higher | Start 62.5, best 75, next 80, base 70: 0.5, "5 kg to go" |
| 9 | Before the first plate the base is the start | Start 62.5, best 65, next 70: 2.5 ÷ 7.5 = 0.33 |
| 10 | One-sided lifts: each side has its own best and the lift's best is the lower. A set logged without a side counts for both | Right 22, left 20: best 20. The plate comes when the left reaches it |
| 11 | A lift whose first workout has only one side logged has no start until both sides are logged | Right 20 only: no start, no next |
| 12 | Warm-up sets never count | Warm-up 90 × 1, working 80 × 8: best 80 |
| 13 | A set with 0 reps does not count | 100 × 0: ignored |
| 14 | Swapped exercise: the set counts for the exercise done | Leg press instead of squat: leg press |
| 15 | Workouts done: 1, 5, 10, 25, 50, 100, then every 50 | 32 workouts: 1, 5, 10, 25 won, next 50 at 7 ÷ 25 = 0.28 |
| 16 | Total lifted: 10, 25, 50, 100 tonnes, then every 100. Weight × reps as typed, all weighted working sets. Pounds: tons of 2000 lb | 163 t: 10, 25, 50, 100 won, next 200 at 0.63 |
| 17 | A correction or deletion works everything out again; a plate can disappear | 80 corrected to 70: the 80 is gone |
| 18 | kg and lb have their own plates; switching the unit shows that unit's set | 100 kg = 220.5 lb: the 100 kg or the 220 lb |
| 19 | The day a plate was won is the day the best first reached it | 80 on 2 and 9 December: won 2 December |
| 20 | Everything logged so far counts. Nothing expires; there are no streaks | A lift last done in March keeps its plates |

Rule 16 as typed means a dumbbell pair logged as 20 counts 20, as the app has always done. Progress says so under the number.

## Consequences

- A rule change is one edit in each language and one in the cases; a difference between them fails the tests.
- Reading plates scans all working sets of a user. One query by user, grouped in memory, stays under 2 seconds for five years (tested).
- A user may see a plate disappear after a correction. It is correct, and it is quiet: no message.
