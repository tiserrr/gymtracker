# How workouts are saved and sent

A gym often has no signal, so the phone is where a workout is written first. The server gets it when
it can be reached. This page is a way into the code in `frontend/src/offline/`; each file there
begins with its own rules.

```mermaid
flowchart LR
  screen["Screen<br/>workoutMachine.ts"] -- "every change" --> store["saveChange<br/>workoutStore.ts"]
  store -- "until it is stored" --> memory["Memory<br/>unsaved.ts"]
  store --> idb[("IndexedDB<br/>queue.ts, marks.ts")]
  idb -- "what is not sent" --> sync["Syncer<br/>sync.ts"]
  sync -- "POST /sync, DELETE" --> api["Server<br/>workouts/sync.py"]
  api -- "what it has now" --> sync --> idb
  idb --> today["Today, without signal<br/>today.ts"]
```

## Where a workout lives, and whose it is

In IndexedDB, in two stores: the workout (its steps, times and status) and its logged sets. Each
record notes whether the server has this version of it. A third store, `prepared`, keeps the
workouts of the plan ready to start. The fourth, `meta`, keeps who is signed in, the last answers
for Today, why a workout has left the phone, and the account as last seen (email and settings,
without the sign-in token).

A workout carries its owner from the moment it starts. Only what belongs to who is signed in on this
phone is shown, counted, saved or sent, and a save checks that in the transaction that writes.
Signing out empties the phone; if something was not sent yet, the app asks first.

### What else the browser keeps

Outside IndexedDB there are these, none of them a workout:

| Where | What | Whose, and when it goes |
|---|---|---|
| `localStorage`, `gt.month-seen` | The last month whose card on Today was opened or closed, with the id of the person who did | The person's: at sign-out, and when someone else signs in (`features/progress/monthSeen.ts`) |
| `localStorage`, `gt.sounds` | The sound choices (`gt.rest-sound-off` in older versions, read once) | The device's, on purpose: it stays (`lib/sound/settings.ts`) |
| Cookies, `gt_session` and, while signing in with Google, `gt_oauth` | The sign-in, which scripts cannot read | The person's: `gt_session` goes at sign-out, or 30 days after the last use and at the latest 90 days after signing in; `gt_oauth` after 10 minutes |
| The service worker's cache | A copy of the app itself (code, styles, pictures), so that it opens without signal. No answer of the API | Nobody's: it stays, and a new version replaces it |
| `sessionStorage`, `tsr-scroll-restoration-v1_3` | How far each page was scrolled, kept by the router | The tab's: it goes when the tab is closed |

## What happens when

**Saved.** Each tap gives a new state. Saves run one after another. One transaction writes the
workout and the sets that changed: all or nothing. If it fails, say because the storage is full, the
change stays in memory, the workout screen says so, and it is tried again every 5 seconds.

**Sent.** After each set, when the app opens or gets focus, when the signal returns, and every
30 seconds while something waits:

1. Ask the server who is signed in. The run is for that person, and stops if they sign out.
2. Send the deletes, for 8 seconds at most.
3. Send the workouts and sets the server lacks, in batches.
4. Settle each one by the answer: sent, sent again under a new id if the id was taken, or refused
   and shown as not synced. An item changed since it was sent stays waiting.

If there is no answer, the next try comes after 2 seconds, then 4, up to 5 minutes. Sending twice is
safe: the server keeps one row per id, the one changed last. Once the server has all of a finished
workout, the phone lets go of its copy.

**Finished.** A finish is saved and sent like any other change. The phone also counts the workout at
once beside each kept answer that does not know it yet, so Today, its blocks and the next workout are
right without signal. An answer that has the workout replaces that. A finished workout stays finished
until a person reopens it, by adding a set for example:
[ADR 0007](adr/0007-finished-stays-finished.md) says why, and `stateOf` decides it on the phone.

**Fixed later, from Progress.** If the workout is still on the phone, it is changed there like any
other. A finished copy that is all sent may be out of date, so opening it asks the server; with the
answer, or word that it is deleted, the phone lets go of the copy. If the workout is not here, only
the set that was fixed is stored, with its owner (`saveAlone`), and sent without its workout. Until
then the sheet shows it over the server's copy; of two versions the newer one counts. Nothing that
lists workouts can see such a set, and it leaves the phone as soon as the server has it, or says
that the workout is deleted. Today, and the weights the next workout starts from, change only once
such a set is sent and an answer asked for after that is in.

**Deleted.** The workout moves out of the stores into a mark in `meta`, so nothing lists or sends it;
kept totals follow with the next answer. Then the DELETE is sent until the server answers:

- Deleted, or not there: only the mark stays, so that a late save cannot bring it back. If part of it
  was unsent at the tap, an earlier sync may still be on its way, so the DELETE goes once more a
  minute later.
- Refused: the workout is put back as it was, and the app says so.

## Three harder cases

- **Without signal.** Everything above still works; sending waits. A workout can start if the phone
  has it prepared. Today shows its last answer with what was finished here since. On a later day it
  only lists the workouts to choose from, as "today" is then not known.
- **Two devices.** Each keeps its own copy. The newest change to a set wins, and the server alone
  decides the status. Its answer to a sync says which status each workout has, so an open workout
  that was finished elsewhere changes to Finish. A workout opened on a second device is the one that
  was started: its sets, swaps and added exercises come from its snapshot, and what it is compared
  with from the plan as it was then, also if the plan has changed since. Only what was left out or
  moved for that day is not known there.
- **Two tabs.** They share the stores, but not memory, the order of saves or the syncer. So whatever
  matters for a workout is read again in the transaction that writes: who is signed in, whether it
  was deleted, and which version is there.

## Which module does what

| Module | What it does |
|---|---|
| `features/workout/workoutMachine.ts` | The rules of a workout, as a pure reducer |
| `features/workout/workoutStore.ts` | What screens call: start, save, open, find one to resume |
| `features/progress/pastWorkout.ts` | A past workout from the phone or the server, and fixing its sets |
| `offline/unsaved.ts` | Changes not stored yet, in memory |
| `offline/queue.ts` | Workouts and sets in IndexedDB, and what the server has of each |
| `offline/marks.ts` | Why a workout is no longer here, and deletes under way |
| `offline/sync.ts` | Sending, settling the answers, and when to try again |
| `offline/workoutState.ts` | `stateOf`: active, reopened, finished or deleted |
| `offline/today.ts`, `features/today/offlineToday.ts` | The kept answers for Today; the second has the pure rules |
| `offline/db.ts` | Opens the stores, keeps prepared workouts, empties the phone |
| `offline/asks.ts` | What was known when the server was asked, to read a late answer rightly |
| `offline/owner.ts`, `offline/clearings.ts` | Whose something is; whether the phone was cleared since |
| `offline/upgrade.ts` | Reads what older versions of the app kept |
| `backend/src/gymtracker/workouts/sync.py` | The server's side: the newest change wins, a finish stays |

`db.ts`, `queue.ts`, `marks.ts` and `asks.ts` import each other. The hardest border to see: prepared
workouts, with the finished ones counted into them, are in `db.ts`; the same for Today is in
`today.ts`.

## Accepted limits

The rare cases that can still go wrong are in
the follow-ups of redesign [3](superpowers/followups/2026-12-redesign-3.md) and
[4](superpowers/followups/2026-12-redesign-4.md), most with their steps. The main ones:

- A change that could not be stored is lost if the tab is closed before it is (R3-8).
- A workout deleted on one device while it is open on another comes back with the next set (R3-5).
- A finish sent late can end a workout that was reopened on another device meanwhile (R3-25).
- Two tabs do not share the order of their requests, so an older answer can replace a newer one
  (R3-4).
