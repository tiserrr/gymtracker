# Going live: exercise library

The checklist for putting the new and renamed exercises on the server. There is no migration and
no new setting: the deploy brings the code, and running the seed once brings the exercises.
Commands live in the runbook, [`deploy/README.md`](../deploy/README.md).

- **Owner** merges and decides.
- **Claude, with the owner's yes** means a command run on the server only after the owner agrees
  to it in that session.

`<server>` and `<domain>` stand for the real values, which are never written into the repository.

## Steps

1. [ ] **Owner:** merge the pull request to `main` once its checks are green. The merge deploys.
2. [ ] **Claude:** watch the deploy until it is green. Until the seed runs, the site shows the
   library as it was.
3. [ ] **Claude, with the owner's yes:** run the seed once on the server (runbook, "First setup",
   step 8). It ends with `loaded 880 free-exercise-db exercises and our own`. It loads everything
   or nothing, and is safe to run again.
4. [ ] **Owner or Claude:** repeat these searches in Exercises at `https://<domain>`:

   | Search | Must be near the top |
   |---|---|
   | landmine press | Landmine Press, then Landmine Push Press |
   | landmine | Landmine Press, Landmine Row |
   | linear jammer | Landmine Linear Jammer, Landmine Push Press |
   | bulgarian | Bulgarian Split Squat |
   | pec deck | Machine Chest Fly |
   | nordic | Nordic Hamstring Curl |
   | assault bike | Fan Bike |
   | butterfly | Machine Chest Fly |

5. [ ] **Owner:** open your plan and a past workout. Everything is still there; at most a name is
   new.

## If something is wrong

- **The seed stops with an error:** nothing was changed, and the site keeps working with the
  library it had. Fix the cause and run it again.
- **A name is wrong:** correct `backend/src/gymtracker/exercises/data/dataset-names.yaml`, deploy,
  and run the seed again. Plans and logs refer to the slug, which never changes.
- **Going back to the version before:** plans and logs keep working. Running the old version's
  seed brings the old names back; the 47 new exercises stay, because the seed never deletes.
