# Exercise library: missing lifts and better names

Date: 2026-12-24. Status: approved by the owner on 2026-12-24.
Extends §9.1 of `2026-12-10-gymtracker-design.md`. Comes before stage 2 (agents), as its own pull request.

## 1. Why

Someone looking for a common gym lift must find it, by the name people use today. Stage 2 makes this matter more: an agent can only plan with exercises that exist, and it finds them through the same search.

What was checked on 2026-12-24, at the pinned dataset commit:

- The library has 880 imported exercises and 24 of ours. "Landmine press" returns only "Landmine 180's" and "Landmine Linear Jammer".
- **Some lifts are really missing**: landmine press, belt squat, Meadows row, suitcase carry.
- **Others are there under a name nobody searches for.** "Split Squat with Dumbbells" is a Bulgarian split squat (rear foot raised). "Bent Over Two-Arm Long Bar Row" is a landmine row. "Floor Glute-Ham Raise" is a Nordic curl. "Air Bike" is a bicycle crunch, not a bike.
- Imported exercises have no other names (aliases) at all, although search already reads aliases.

## 2. Goals

- The 47 lifts of §5 can be found, planned and logged like any other.
- Badly named imported lifts get a common name; the old name still finds them.
- Nothing already planned or logged changes, apart from the name shown.

## 3. Non-goals

- A second imported dataset, photos or videos for the new lifts, translations.
- Merging duplicates in the imported data.
- Turning someone's private exercise into a shared one, or moving its history.

It fails if a new entry duplicates an exercise that is already there, or if an old plan or chart loses an exercise.

## 4. Approaches

| | Trade-off |
|---|---|
| **A. Curated files in our repository (chosen)** | Our own words, reviewable, no licence question. Each entry is written by hand |
| B. Import a second open dataset | Many more exercises, but more duplicates, another licence and mixed quality |
| C. Leave it to private exercises | No work, but everyone makes the same lift again, without cues or swaps, and agents would fill plans with private copies |

Private exercises stay for what is truly personal.

## 5. New exercises (47)

| Group | Exercises |
|---|---|
| Landmine (5) | Landmine Press, Half-Kneeling Landmine Press, Landmine Squat, Landmine Romanian Deadlift, Landmine Reverse Lunge |
| Press and shoulders (7) | Half-Kneeling Dumbbell Press, Z Press, Deficit Push-Up, Weighted Push-Up, Paused Bench Press, Machine Lateral Raise, Cable Y-Raise |
| Pull (5) | Meadows Row, Pendlay Row, Neutral-Grip Lat Pulldown, Machine-Assisted Pull-Up, Half-Kneeling Single-Arm Lat Pulldown |
| Squat and knee (11) | Belt Squat, Pendulum Squat, Safety Bar Squat, Paused Squat, Heel-Elevated Goblet Squat, Front-Foot-Elevated Split Squat, Dumbbell Walking Lunge, Lateral Lunge, Step-Down, Single-Leg Leg Press, Reverse Nordic Curl |
| Hinge and hip (8) | Dumbbell Romanian Deadlift, Dumbbell Single-Leg Romanian Deadlift, B-Stance Romanian Deadlift, Dumbbell Hip Thrust, Machine Hip Thrust, Single-Leg Hip Thrust, Two-Hand Kettlebell Swing, Cable Hip Abduction |
| Arms and lower leg (3) | Bayesian Cable Curl, Cross-Body Cable Triceps Extension, Tibialis Raise |
| Core and carries (6) | Suitcase Carry, Front Rack Carry, Overhead Carry, Hollow Hold, Hanging Knee Raise, Bear Crawl |
| Cardio (2) | Ski Erg, Incline Treadmill Walk |

Each has a name, other names, equipment, movement pattern, body region, measure, one-sided or not, muscles, instructions, and two or three cues. Carries, holds and cardio are measured by time. Wording is general guidance and names no diagnosis.

At least 15 swaps with a reason are added, for example overhead barbell press to landmine press.

With no photo, the app already shows a small metal disc with the initials (redesign §2.7).

## 6. Better names for imported exercises

The slug, which plans and logs refer to, never changes. The imported name becomes an alias.

| Imported name | New name | Also found by |
|---|---|---|
| Split Squat with Dumbbells | Bulgarian Split Squat | Rear-foot-elevated split squat |
| Bent Over Two-Arm Long Bar Row | Landmine Row | T-bar row |
| Bent Over One-Arm Long Bar Row | Single-Arm Landmine Row | |
| Landmine 180's | Landmine Rotation | |
| Single-Arm Linear Jammer | Landmine Push Press | |
| Dumbbell Incline Row | Chest-Supported Dumbbell Row | |
| Lying T-Bar Row | Chest-Supported T-Bar Row | |
| Lying Cambered Barbell Row | Seal Row | |
| Leverage Iso Row | Machine Row | Hammer Strength row |
| Leverage Chest Press | Machine Chest Press | Hammer Strength press |
| Butterfly | Machine Chest Fly | Pec deck |
| Reverse Machine Flyes | Machine Reverse Fly | Reverse pec deck, rear delt machine |
| Standing Low-Pulley Deltoid Raise | Cable Lateral Raise | |
| Thigh Abductor | Hip Abduction Machine | |
| Thigh Adductor | Hip Adduction Machine | |
| Floor Glute-Ham Raise | Nordic Hamstring Curl | Nordic curl |
| Dumbbell Rear Lunge | Dumbbell Reverse Lunge | |
| Air Bike | Bicycle Crunch | |

These keep their name and only gain others: Fan Bike (assault bike), Ab Roller (ab wheel rollout), Knee/Hip Raise On Parallel Bars (captain's chair), Trap Bar Deadlift (hex bar deadlift), Kettlebell One-Legged Deadlift (kettlebell single-leg Romanian deadlift), Hyperextensions (45-degree back extension).

Before a row is built, its imported instructions are read once more to confirm it is that lift. A row that is not is dropped and noted in the pull request.

## 7. How it works

- `exercises/data/strength-exercises.yaml` holds the new lifts, in the format of `custom-exercises.yaml`. `body_areas` may be empty here: it marks what a rehab exercise protects.
- `exercises/data/dataset-names.yaml` holds §6: slug, optional new name, aliases. The seed applies it after mapping a record. Whether an exercise is one-sided is still worked out from the imported name, so no chart splits into sides because of a rename.
- `backend/tests/data/dataset-names.txt` holds the 880 imported slugs and names, so offline tests catch a mistyped slug or a duplicate.
- No migration, no new route, no new screen. The seed updates by slug and can be run again safely.
- After the deploy the seed is run once on the server, as for every library change.

## 8. Known limit

Someone who already made a private "Landmine Press" keeps it, with its history. The shared one is a separate exercise beside it.

## 9. Left to the builder

Exact wording of instructions and cues, aliases beyond those listed, and which swaps to add, within the rules above.
