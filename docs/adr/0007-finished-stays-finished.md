# 0007. A finished workout stays finished until a person reopens it

Date: 2026-12-23
Status: Accepted

## Context

A workout can be open on two devices, and either may be without signal. Sync is last write wins: the row with the newest `client_updated_at` replaces the older one whole. For figures and times that is right. For the status it was not. A device that has not heard that the workout was finished sends "active" with every change, only because that is what it last knew, and so an added set reopened a finished workout and Today went from one done to none. The other way round, a finish made without signal was lost if the other device changed anything later. The server answered "accepted" in both cases, so the phone guessed what the server had, in several places and not always the same.

## Options considered

- **A. Keep last write wins for the status.** Nothing to build, but a finished workout can come undone without anyone asking for it.
- **B. Finished is final.** The simplest rule, but adding a set on Finish reopens the workout, and people use that.
- **C. Finished wins, unless the change says a person reopened it.** One more field in the sync, and the server decides.
- **D. A log of status changes, or a version number per workout.** It would also order a late finish against a reopening. It needs a migration and more code on both sides, for a case that is rare and loses nothing.

## Decision

Option C. A session sent as active carries `reopens`: whether a person reopened it on that device since the server last heard.

| The server has | The phone sends | The server keeps |
|---|---|---|
| finished | active, `reopens` false | finished, with its end time |
| finished | active, `reopens` true | the newest |
| finished | active, without `reopens` (an older app version) | the newest, as before |
| active, also if changed later | finished | finished, with the end time sent |
| anything else | | the newest |

Every other field stays last write wins, and no logged set is ever dropped by this rule. It is decided inside the one `INSERT ... ON CONFLICT DO UPDATE` (`backend/src/gymtracker/workouts/sync.py`), so two devices sending at the same moment get the same result. The sync's answer says the status each workout has now.

On the phone one pure function, `stateOf` (`frontend/src/offline/workoutState.ts`), says whether a workout is active, reopened, finished or deleted, from what the phone has and what the server last said. Today, the kept figures, Resume and the open workout all go by it. `fixtures/session-status-cases.json` holds the table; the server, the stand-in server of the phone's tests and `stateOf` are all run against it.

## Consequences

- An open workout that was finished on another device changes to Finish when the phone hears of it. Adding a set there reopens it.
- A finish sent late, from before a reopening the device did not know of, finishes the workout again (follow-up R3-25). Adding a set reopens it.
- The server must not be rolled back alone: one from before this rule refuses `reopens` as an unknown field, and the phone then marks the workout as not synced.
- Deleting is not part of this rule: a workout deleted on another device while it is open here comes back with the next set (follow-up R3-5).
