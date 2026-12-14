# Going live: stage 1

The owner's checklist for putting stage 1 on the server. It follows the order of the runbook,
[`deploy/README.md`](../deploy/README.md), "First setup (once)", and links each step there
instead of copying its commands: the runbook is the one place the commands live.

- **You** means the owner: their accounts, their Mac, or a decision.
- **Claude — run with the owner present** means exact commands Claude runs on the server only in
  a session the owner watches and approves step by step. Claude never SSHes, pushes, deploys or
  changes GitHub settings on its own.

Placeholders: `<server>` is the server's address, `<domain>` GymTracker's host name
(`gymtracker.` on the owner's domain). Neither is ever written into the repository.

## Before the server

- [x] Done: the GitHub repository `tiserrr/gymtracker` exists.
- [ ] **You:** choose a transactional email provider with SMTP and a free tier, create the
  account, and verify the sending domain there (SPF and DKIM records at the DNS provider).
  Runbook: "Settings in `/opt/gymtracker/.env`", *You: sign-in emails*. Until this is done the
  site works with the demo and Google only.
- [ ] **You:** create the Google OAuth client ("Web application") with the redirect URI
  `https://<domain>/api/v1/auth/google/callback`. Runbook: "Settings", *You: Google sign-in*.
  Its two values go into `.env` after step 2 below.

## First setup, in runbook order

1. [ ] **You: DNS** `A` record `gymtracker` → the server, no `AAAA`. Runbook step 1.
2. [ ] **Claude — run with the owner present: server setup.** `/opt/gymtracker` (deploy:deploy,
   750), `age`, and `.env` with mode 600 and the four secrets generated in place without being
   shown. Runbook step 2.
3. Backups, runbook step 3:
   - [ ] **You:** generate the age key pair on the Mac
     (`age-keygen -o ~/.config/gymtracker/backup.key`) and keep an offline copy of the key.
   - [ ] **Claude — run with the owner present:** the backup recipient (the public key),
     `/var/backups/gymtracker` (setgid 2750) and the systemd timer.
   - [ ] **You:** turn on the VPS provider's backups if they are not on yet, and note how long
     the provider keeps them in `docs/privacy/dpia.md` (retention table).
4. [ ] **You: deploy key and GitHub secrets.** GymTracker's own deploy key (appended with
   `restrict`, never MealPlan's), the `production` environment, and the secrets `DEPLOY_HOST`,
   `DEPLOY_SSH_KEY`, `DEPLOY_KNOWN_HOSTS`, `GT_DOMAIN`. Runbook step 4.
5. [ ] **You: protect `main`.** Require pull requests and the passing status checks `check`,
   `security`, `e2e` and `docker`. Runbook step 5.
6. First deploy, runbook step 6:
   - [ ] **You:** merge the stage 1 pull request to `main`.
   - [ ] **Claude — run with the owner present:** watch the deploy run and smoke-test
     `https://<domain>` with `deploy/smoke.sh --headers`.
7. [ ] **You: image packages.** Repository access and visibility of `gymtracker-api` and
   `gymtracker-web` on ghcr.io. Runbook step 7.
8. [ ] **You: exercise library.** Run the seed once. Runbook step 8.
9. [ ] **You: backups on the Mac.** Install the daily pull, then **run the restore drill after
   the first nightly backup**. Runbook step 9 and "Backups and restore drill".
10. [ ] **You:** put the Google and SMTP values in `/opt/gymtracker/.env` and apply them.
    Runbook: "Settings in `/opt/gymtracker/.env`".
11. [ ] **You:** replace the placeholder `https://<domain>` in `README.md` with the real link,
    if you want the address public (it is the only place it would appear).

## Before public launch

- [ ] Fix F-P1: cap the container logs and state their retention
  (`docs/superpowers/followups/2026-12-stage-1.md`).
- [ ] Decide the owner decisions O1 and O3 (link lifetime, cookie name prefixes): both are
  cheapest before there are users.
- [ ] Read and sign off `docs/privacy/dpia.md`.

## Dates to know

- **2027-01-15:** the two accepted Trivy findings for Caddy 2.11.9 in `.trivyignore.yaml`
  expire. From that day the `docker` job and the weekly scan fail **by design** until the web
  image moves to a Caddy release with the fixes, or the exceptions are reviewed again with a
  reason and a new date (follow-up F-S9).

## Stage 1 coverage check (spec §6)

Every stage 1 item from the spec's stage table, with the plan task that built it and the test
that proves it. Backend tests are under `backend/tests/`, frontend tests under `frontend/src/`,
end-to-end tests under `frontend/e2e/`.

- [x] **Accounts** (Tasks 3, 4, 5, 14). Emailed links: `test_auth_email.py`
  (`test_verify_signs_in_and_sets_cookie`, `test_link_is_single_use`); Google:
  `test_auth_google.py`; terms, consent, export, deletion: `test_users.py`; end to end:
  `auth.spec.ts` "sign in by email, accept the terms, reach Today" and "the link cannot be used
  twice".
- [x] **Exercise library** (Tasks 6, 18). Seed and licence-pinned import: `test_seed.py`
  (`test_seed_is_idempotent`, `test_mapping_rules`); search: `test_exercises.py`
  (`test_search_exact_name_first_and_typo_tolerant`); private custom exercises and their
  cross-user checks: `security/test_cross_user.py`.
- [x] **Plan editor** (Tasks 7, 8, 17). The reference plan round-trips without loss:
  `test_plan_document.py` (`test_reference_plan_round_trips`,
  `test_reference_plan_covers_every_feature`); operations, revisions and undo: `test_plan_ops.py`,
  `test_plans_api.py` (`test_undo_only_this_keeps_later_change`,
  `test_undo_conflict_keeps_newer_field`); end to end: `plan.spec.ts` "plan on a computer, undo
  from history, edit on a phone" and "the week by keyboard: move, remove and undo".
- [x] **Workout logging with last-time recall** (Tasks 11, 15). Preparation from the last
  finished session: `test_prepare.py` (`test_prepare_uses_last_finished_session`,
  `test_prepare_no_history`); the Lift field compares with last time:
  `features/workout/LiftField.test.tsx`; the sets sheet shows last time and today:
  `SetsSheet.test.tsx`; end to end: `workout.spec.ts` "log a workout from the reference plan and
  see the summary". Section times (spec §9.3) are derived from the stored set times, section and
  item ids, not stored separately (follow-up P5). Adding an exercise mid-session and correcting
  or removing a logged set are **not built**: owner decision O9 in the follow-ups.
- [x] **Warm-up sets** (Task 9). `training/test_warmup.py`
  (`test_default_warmup_is_forty_percent_by_ten`, `test_heavier_warmup_added`,
  `test_never_heavier_than_first_working_set`); warm-ups first in the workout:
  `workoutMachine.test.ts` "warm-up comes before working sets".
- [x] **Rest timer** (Task 15). "+30 sec" and "Skip rest": `SetsSheet.test.tsx` "rest offers +30
  sec and Skip rest, lifting offers Set done", `workoutMachine.test.ts` "+30 sec extends
  restEndsAt by 30000" and "skip records actual rest_taken_s"; the sound at zero:
  `restSound.test.ts`. **No automated test** keeps the screen awake (`useWakeLock.ts`): browsers
  in the test runners do not grant a wake lock. Check it by hand on a phone at go-live.
- [x] **Time prediction** (Tasks 10, 17). `training/test_prediction.py` (`test_spec_example`,
  `test_correction_needs_three_sessions`, `test_reference_plan_predicts_every_workout`); live
  while editing: `test_plans_api.py` (`test_patch_updates_the_prediction`).
- [x] **Offline logging** (Tasks 11, 16). Server de-duplication and newest-wins:
  `test_sync.py` (`test_same_set_twice_stored_once`, `test_older_edit_does_not_overwrite_newer`,
  `test_set_id_of_other_user_rejected_not_overwritten`); the device queue:
  `offline/queue.test.ts`, `offline/sync.test.ts`; end to end: `offline.spec.ts` "sets logged
  offline survive a reload and sync when back online" (its one flake under load is fixed,
  follow-up P1).
- [x] **Basic per-exercise chart** (Tasks 12, 18). Series and records: `test_progress.py`
  (`test_points_use_working_sets_only`, `test_records_flags`); the chart and its table view:
  `components/charts/LineChart.test.tsx`; end to end with axe: `progress.spec.ts` "a demo's main
  lift: chart, table, keyboard and pounds".
- [x] **Demo account** (Task 13). `test_demo.py` (`test_demo_creates_private_copy`,
  `test_demo_expires_and_is_deleted`, `test_demo_rate_limited`,
  `test_demo_cannot_export_or_withdraw_consent`); end to end: `progress.spec.ts` starts from
  "Try the demo".
- [ ] **Deployment** (Task 20). Proven locally only: `deploy/tests/test_remote_deploy.sh`
  (9 tests), and the production images run as a local production-like stack that passes
  `deploy/smoke.sh --headers` (Task 20 and again in Task 21). **Not yet proven on the server**:
  ticked after first-setup step 6.
- [ ] **CI** (Tasks 1, 19, 20). `.github/workflows/ci.yml` (`check`, `security`, `e2e`,
  `docker`, `deploy`) and `weekly-security.yml`; each command it runs passes locally
  (`make check`, `make e2e`, the scans, `smoke.sh`). **Not yet proven on GitHub**: nothing has
  been pushed. Ticked when the first pull request's checks are green.
- [x] **Security review** (spec §6: every stage ends with one; Tasks 19, 21).
  `docs/security/asvs-stage-1.md`, "Stage 1 review": no high findings; the rest are follow-ups.
