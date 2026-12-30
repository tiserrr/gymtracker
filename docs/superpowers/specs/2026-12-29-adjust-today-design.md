# Adjust today, sets, skip and swap

Date: 2026-12-29. Status: approved by the owner on 2026-12-29, with its pictures.
Extends §9.3 of `2026-12-10-gymtracker-design.md` and §3, §4.1 to §4.4 of `2026-12-16-redesign-design.md`, and wins where they differ. "(call)" marks a detail the designer settled; the rest was agreed with the owner.

## 1. Why

A workout has to bend to the day. Something can hurt, one more set can feel right, a machine can be taken. Today that means skipping exercises one by one during the workout, and four things get in the way:

- A skipped exercise is offered at the end as "remove it from your plan".
- After Skip, the All sets list stays open over the next exercise, so it is not clear that anything happened.
- Adding and removing a set is at the bottom of All sets. After the last set the app has moved on, so an added set goes to the next exercise.
- Swap offers only the listed substitutes, Cancel leads back to All sets instead of the workout, and a two-arm lift swapped for a one-arm one keeps two-arm sets.

## 2. Goals, non-goals and what would make it fail

**Goals:** leave out a body part in two taps before Start; change sets on the main workout screen; swap to any exercise, also without signal; log one-sided work correctly after a swap.

**Non-goals:** remembering a sore body part beyond today; a separate temporary workout; advice on what to do about pain; asking why something is left out.

**It fails if** leaving something out or skipping it ever changes the plan, if a logged set is lost, or if any of this needs signal.

## 3. Approaches

| | Trade-off |
|---|---|
| A. Only leave things out | Smallest, but a leg day could end up nearly empty |
| **B. Adjust today: leave out, swap and add (chosen by the owner)** | One list before and during the workout. Shares its search with Swap |
| C. A separate temporary workout | Most freedom, but most work before training, and unclear what it counts as |

For data without signal (call): **the phone keeps a small list of all exercises.** Searching the server fails at the gym, and sending every exercise with each prepared workout repeats the same data many times.

## 4. Adjust today

Screens: `today-adjust-phone`, `adjust-today-phone`, `adjust-today-desktop`, `adjust-during-phone`.

- **Adjust** sits beside Start, on the desktop in the toolbar. It opens a sheet; on the desktop a 480 px dialog. It works for any workout Today offers to start. While a workout is in progress Today shows Resume without Adjust; the way in is then All sets, "Adjust today".
- **Leave out** has one button per body part that today's exercises mainly work: Legs, Back, Chest, Shoulders, Arms, Core. The part comes from the exercise's main muscles (call):

| Part | Main muscles |
|---|---|
| Legs | quadriceps, hamstrings, glutes, calves, adductors, abductors |
| Back | lats, middle back, lower back, traps |
| Chest | chest |
| Shoulders | shoulders, neck |
| Arms | biceps, triceps, forearms |
| Core | abdominals |

- An exercise with main muscles in two parts belongs to both. A part's button is on when all its exercises are off; tapping it again turns them back on.
- **Each exercise has a switch.** In a superset only that exercise drops out, and the partner goes on with the same rounds and rest. Exercises that are off have no Swap.
- **The warm-up section is one row with its own switch.** Body-part buttons do not touch it. A plan without a warm-up section has no such row (call: the section is recognised as Today already does).
- **Swap** and **Add an exercise** open the search of §7.
- The line above Start says the new and the old time, and that the plan stays the same.
- With everything off, Start is disabled (call). **Cancel** drops every change. Nothing is kept until Start or Done is tapped; from then on it survives a reload like the rest of the workout.
- The workout counts as that day's workout, whatever was left out.
- **During the workout** the same sheet has Done instead of Start. A finished exercise has no switch. Turning off a started one leaves out only its remaining sets; logged sets stay. If nothing is left to do, Done finishes the workout as §4.4 of the redesign spec says.

## 5. Skip

Screen: `lift-skipped-phone`.

- Skip closes All sets and shows the next exercise, with "Skipped Romanian deadlift" and Undo (the usual 6 seconds).
- In a superset, Skip and Swap mean the exercise on screen, not the whole superset (call). The partner goes on.
- Left out and skipped are the same state. Both can be brought back from All sets.
- Skipping the last thing to do finishes the workout as today; the toast with Undo then shows on Finish (call).

## 6. Sets

Screens: `lift-sets-phone`, `lift-sets-small-phone`, `lift-sets-superset-phone`, `rest-one-more-phone`.

- Lift has **− Set** and **+ Set** beside the set number, 44 px high. In a superset they change the round. They are not shown on warm-up sets (call).
- **+ Set** adds one at the end of this exercise.
- **− Set** takes away the last set with nothing logged. If none is left to do, the workout moves on, with "Removed a set" and Undo. With one set left and nothing logged, it does what Skip does (call). It is disabled when one side of the last set is logged and the other is not (call).
- **After an exercise's last set**, Rest shows "One more set" ("One more round" in a superset). It adds the set to the exercise just done, and that is what comes next. The rest goes on.
- After the last set of the workout there is no rest; Finish keeps its "Add a set".
- "Add a set" and "Remove the last set" leave the All sets menu during the workout (`allsets-end-phone`).

## 7. Swap and add

Screens: `swap-search-phone`, `swap-search-results-phone`, `swap-check-phone`.

- **Cancel goes to where Swap was opened from**: the workout, or Adjust today. Never to All sets.
- Before typing: "Suggested" (the substitutes with their reason), then "In your plan" (other exercises of the plan that are not in today's workout). Typing or choosing a muscle searches every exercise, own ones included, by name and other names.
- Picking opens **a check**: the exercise, Each side, and the weight. Back returns to the list; Swap confirms.
- **Logged sets stay with the old exercise.** Sets not started become the new exercise, with the same number and rest. If one side of a set is logged, that set counts as done, and its other side is dropped (call).
- **Weight and reps** come from the last time that exercise was done; else the weight is empty and the reps are the plan's.
- **A different measure** (call): an exercise measured in time or distance takes last time's figures, else what the plan editor gives a new exercise of that kind.
- **Add an exercise** uses the same list with the title "Add", and the check has Each side and the number of sets. It starts with what the plan editor gives a new exercise. It goes to the end of the workout.

## 8. One side at a time

Screens: `lift-one-side-phone`, `lift-one-side-small-phone`.

- **Each side** starts as the exercise was last done, else as the library says. The user can change it in the check.
- On: each set is done right, then left, with no rest between, and counts as one set and one block.
- From one-sided to two-arm: the sets lose their sides. If the plan has different numbers per side (right 4, left 3), the larger number is kept (call).
- From one-sided to one-sided: the sides, the numbers and the starting side stay.
- Lift says "Right side" and "Set 2 of 3, left is next".

## 9. The end of the workout

"Save these changes to your plan?" offers swaps (now with their sides), added and removed sets, added exercises (call) and moves. **It never offers what was left out or skipped.** If nothing else changed, the question is not shown. Saving stays one answer for all changes.

## 10. For the builder

- **The exercise list:** one signed-in endpoint returns every exercise the caller can see in short form, with last time's sets, bests, weight step and "held" for those they have done. The phone keeps it with the prepared workouts, refreshes it when they are, and clears it on sign-out. It holds health-related state ("held" for pain), so withdrawing consent refreshes it. It needs a cross-user test.
- **Skipping becomes per exercise** instead of per superset. Workouts already kept on a phone must still open (`offline/upgrade.ts`).
- **The snapshot sent to the server** gets added exercises, in the last section. Left-out exercises stay in it, so a superset keeps its two members and the plan format stays valid. No new field, no migration.
- **Time left** needs a prediction for swapped and added exercises, by the rule of §9.6 of the original spec. A swap to one side at a time counts each side.
- Known limit, as today: what was skipped is known only on the phone where it was done. Resumed on another device, the exercises are back.
- Everything is worked out by the reducer in `workoutMachine.ts`, test first. Every new screen gets the accessibility check of the existing ones.
- Update the two older specs where this document replaces them.

**Left to the builder:** component and file names, the exact shape of the endpoint, and how the work is split into commits.
