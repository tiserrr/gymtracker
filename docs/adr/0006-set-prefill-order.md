# 0006. Where a set's starting figures come from

Date: 2026-12-18
Status: Accepted (owner's yes after the first gym sessions with the redesign)

## Context

Each working set opens with figures already filled in, so most sets need only "Set done". The original spec (§9.3) named two sources: today's suggestion, else last time's numbers. With neither, the set fell to the plan's weight, and with no plan weight to 0 kg and the lowest reps. That happens on the first sessions of a new plan, after a swap to a substitute, and for a fourth set when last time had three. At the gym every such set had to be dialled up from zero again, even right after logging 60 × 8 on the set before.

## Options considered

- **A. Keep the order; type the figures each time.** No change, but the most common first-week case stays slow.
- **B. Copy the previous set of this workout into every later set, always.** Simple, but it would overwrite a suggestion that ramps the weight across sets, and last time's figures.
- **C. Insert the previous set of this workout as a third source, after the suggestion and last time and before the plan.** History still drives the numbers where there is history; the workout itself fills the gap where there is none.

## Decision

Option C. A working set starts with, in this order:

1. today's suggestion for it;
2. else last time's set at the same position;
3. else the previous set of the same exercise and the same side logged in this workout, with its figures as logged, or as fixed later;
4. else the plan's weight and the target's lower reps (or seconds, metres);
5. else no weight.

A suggestion, last time's figures and a figure the user changed on the set itself are never overwritten, except when the exercise is swapped: then the sets not started yet start over for the new exercise. A set added during the workout has no suggestion or last time of its own: it starts from the previous set logged, else from the set before it, which it copies. Warm-ups keep their own figures and never fill a working set. Sets logged before a swap belong to the other exercise and do not fill the substitute. In a superset each exercise follows its own sets.

The rule lives in the pure workout reducer (`frontend/src/features/workout/workoutMachine.ts`): it is worked out again from the logged sets after each change, so it works offline and a fix or removal of an earlier set is followed at once.

## Consequences

- A set with no history now opens at the figures just lifted, which is usually what the next set is.
- Fixing or removing an earlier set changes the starting figures of later sets the user has not touched yet; a set the user already changed stays as it is.
- The phone keeps one more flag per planned set (changed by the user). Workouts kept by older versions are upgraded with every set marked as changed, so nothing in them moves.
