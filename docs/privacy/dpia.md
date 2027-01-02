# Data protection impact assessment: stages 1 and 2

Written 2026-12-11, before public launch, and updated on 2026-12-30 and 2027-01-02 for stage 2,
before agents go live (spec §11). It covers GymTracker as built in stage 1 (usable at the gym) and stage 2 (people
connect their own AI agent). Stage 2 is built and switched off by `GT_AGENTS_ENABLED`: what is
marked "stage 2" below begins when the owner switches it on. Stages 3 and 4 add rehab search and
Apple Watch import; each of them updates this document before it goes live. The app's own privacy page
(`frontend/src/features/privacy/PrivacyPage.tsx`, text in `frontend/src/i18n/en.json` under
`privacy`) is the short version of this file and must say the same things.

The controller is the owner, who runs GymTracker as a personal project open to anyone who signs
up. There is no company behind it, no advertising, no analytics and no selling of data.

## 1. The processing

**What GymTracker does.** A person signs up, writes a training plan, logs the sets they do at
the gym (often offline), and sees their progress. A visitor can try a demo account with
invented data instead.

**Whose data.** Adults who sign up, and anonymous demo visitors.

**What is stored, and where.**

| Data | Why | Where it lives |
|---|---|---|
| Email address | Sign-in (emailed link, or the address Google confirms) | `users`, `auth_identities`; while a link is pending also `login_tokens` (pruned once expired). That row also says yes or no: was the person connecting an agent when they asked for the link (stage 2)? Not which agent, and not which request |
| Google account id (`sub`) | Sign-in with Google | `auth_identities` |
| Session records: hashed token, CSRF token, created and last-used times, browser user agent | Keeping a person signed in; seeing which device a session belongs to | `auth_sessions`; deleted when they expire, on sign-out, or when ended from another device |
| Settings: units, time zone, language, weight increments, time defaults | Showing the app the way the person asked | `user_settings` |
| When the terms, the consent to pain scores and the consent to Pain and limits were accepted | Proof of consent (GDPR Art. 7(1)) | `users` |
| Plans, whether one was loaded as our sample plan, their full change history (who and when; for a change by an agent also the reason it gave and when the person looked at it; what each change did, in short lines), custom exercises | The service itself | `plans`, `plan_revisions`, `exercises` |
| Logged workouts and sets: weight, reps, time, distance, side, rest taken, start and end times, notes; for a workout an agent logged (stage 2) the name that agent gives itself, and that the times are made up | The service itself | `workout_sessions`, `performed_sets` |
| About you (stage 2): up to five short answers about goal, experience, days and time, place, likes and dislikes; who wrote each (the person, or an agent by the name it gives itself), when, whether the person has seen it, and the text an agent replaced, with its writer and date | An agent that plans for the person knows them, so they need not say it twice | `about_answers`, under row-level security; in the data download |
| **Pain and limits (health data)**: a sixth answer there, such as an injury, with the same details (stage 2) | An agent can plan around it | `about_answers`, only with an explicit consent of its own (`users.limits_consent_at`), off at first |
| Learned pace per exercise (how much longer or shorter than predicted) | Better time predictions (spec §9.6) | `time_corrections` |
| **Pain score 0–10 per set (health data)** | Holding back a weight increase after pain (spec §9.5), and later rehab guidance | `performed_sets.pain`, only with explicit consent |
| Security log: what happened (sign-in, sign-out, consent given or withdrawn, export, account deleted, demo created, plan change undone or restored, other devices signed out; from stage 2, an agent connected, given fewer permissions, disconnected or signed out, one of its codes or tokens used twice, a plan made, changed or made the followed one by it, as ids and a revision number only, or that it updated About you, never which answer), when, by which account id | Security and accountability | `audit_log`; never health details, tokens or email addresses |
| IP address | Rate limits on sign-in and demo creation; web server request logs | Rate limits: the API's memory only, never written to disk. An address is forgotten at the latest 15 minutes after its window (15 minutes, or an hour for demos) has passed: housekeeping sweeps every limit, about every 10 minutes (`test_maintenance_sweeps_every_limiter`). The per-address limit on sign-in emails keeps the email address the same way. Request logs: container logs on the server (see risk R6) |
| Account id with the times of the last minute's requests | A limit of 600 requests a minute per signed-in user | The API's memory only, swept as the row above |
| Refusal lines: that a sign-in failed, a request lacked its CSRF token, a limit was reached, or something was asked for that is not the caller's | Noticing abuse | Container logs on the server. A code and the route's pattern only, never an address, id or token (`test_nothing_about_the_caller_is_logged`). The request line beside it in the same log does hold the IP address (risk R6) |
| Agent programs (stage 2): the name and redirect addresses each one gives, its id (for some, the address of its public document), and when it was first seen. Nothing about a person | Knowing which agent is asking | `oauth_clients`. One that nobody connected is deleted a day after it registered, or a day after its document ran out (`test_cleanup_of_clients_nobody_connected`) |
| Agent connections (stage 2): which agent an account let in, what it may do, when it was connected, last used and disconnected | Letting the agent in, and showing and ending connections | `agent_connections`; kept until the account is deleted, also after disconnecting, because the plan changes an agent made name it. In the data download, without tokens (`test_the_export_names_the_connections`) |
| Agent sign-ins under way, codes and tokens (stage 2): the request (agent, account, permissions, redirect address, and the agent's own `state` text), and codes and tokens as SHA-256 hashes only | The sign-in itself | `oauth_requests` (30 minutes), `oauth_codes` (60 seconds), `oauth_tokens` (1 hour, or 30 days for a refresh token); then deleted by housekeeping, within about 15 minutes (`test_cleanup_keeps_what_is_still_needed`) |
| IP address, or for IPv6 its /64 network, of whoever registers an agent, names an agent's document, asks for access or calls the token endpoints; and the document's address or the agent's id | Limits on all four (ADR 0008) | The API's memory only, swept as the rows above; windows of 1 minute to an hour |
| What a connected agent did (stage 2): a line per tool call with the connection, the tool's name, when, whether it worked, an error code, and the id of the plan revision or workout it made. Never what the agent sent or got | Showing the person what their agents do | `agent_activity`, under row-level security. 90 days, and at most the newest 20,000 lines for one person; goes with the account (`test_lines_are_kept_for_90_days_for_everyone`, `test_a_person_has_a_bounded_number_of_lines`, `test_the_lines_go_with_the_account`). In the data download |
| The id of an agent's connection, with the times of its last minute's requests and tool calls; and the IP address, or for IPv6 its /64 network, of whoever sends a wrong token | Limits on agents (ADR 0009) | The API's memory only, swept as the rows above; windows of 1 minute |
| Unsynced workouts, pain scores included, on the person's own device | Logging with no signal (spec §9.3) | The browser's IndexedDB, until the server has them; cleared on sign-out and account deletion. Withdrawing consent removes the pain scores |
| The last answers for Today and the workouts prepared from the plan, on the person's own device. With consent they say the highest pain of an exercise's last session and that a lift is held because of pain | Starting a workout and seeing Today with no signal (spec §9.3) | The browser's IndexedDB, replaced by each newer answer; cleared and stripped as the row above |
| The account as last seen on this device: email address and settings, with the account id, without the sign-in token | Knowing whose the data on the device is, and using the app with no signal | The browser's IndexedDB; cleared on sign-out and account deletion, and replaced when someone else signs in |
| The sound choices (what plays, how loud, the mute). Not tied to an account | Sounding the way this device was set | The browser's `localStorage`; stays on the device, also after sign-out |
| The id of the request of an agent that someone is connecting, kept while they sign in first (stage 2). A random id only, no name and no address | Coming back to the question after signing in | The browser's `localStorage`; forgotten once used, and not used after 30 minutes (`frontend/src/features/connect/pendingConnect.ts`) |
| The last month whose page was announced on Today and opened or closed, with the account id, on the person's own device. Which month only, no figures | Saying "Your November is ready" once | The browser's `localStorage`; cleared on sign-out and account deletion, and when someone else signs in |

**Health data categories.** Stage 1 stores one: **pain scores** per set. Stage 2 adds **Pain and
limits**, a short text in About you, with a consent of its own because the consent to pain scores does
not cover it. Stage 4 adds **heart
rate** (Apple Watch import) and optional **body measurements** (body weight and others). All are
special-category data (GDPR Art. 9) and follow the same rules: separate explicit consent,
withdrawal deletes them, never in logs. A free-text set note could contain health details the
person chooses to write, and so could the notes in a plan, the reason for a swap or another answer in
About you.
They are treated as personal data, kept in the account, and never logged. They leave it only in the
person's own export, and to an agent the person connected (section 4, R3).

**Who else handles it (processors).**

| Party | What they see | Why |
|---|---|---|
| VPS provider (server in Frankfurt, EU) | Everything on the server's disk, including its own backups of the whole server | Hosting |
| Transactional email provider (chosen at go-live, spec §16) | The email address and the sign-in link | Sending sign-in links |
| Google | That a Google account signed in to GymTracker | Only for people who choose "Continue with Google" |

**Who receives data because the person says so (stage 2).** The company behind an agent that the
person connects, for example Anthropic for Claude. It is not our processor: we have no contract with
it and give it no task. The person chooses the agent, allows it on our page, and has an account with
that company, which handles what it receives under its own terms. It may be outside the EU. It
receives what the agent reads:

| What | When |
|---|---|
| Plans, also drafts and old ones, with their notes, protected body areas and changes, and who made those and why; finished workouts with their notes, and which agent logged one; the name of a workout that is still open, when the agent logs one for that day; progress; the exercises, the person's own included; units and time zone; the plan followed; five answers of About you, and who wrote each; whether each of the two health consents is on | With the permission to read history, which every connection has |
| Pain scores, and what the app works out from them | The same, and only while the consent to pain scores is on |
| Pain and limits | The same, and only while its own consent is on |
| Email address, sign-ins, the security log, the data download, the list of what agents did (`agent_activity`) | Never. But the names of other agents and the reasons they gave stand with the changes above |

Notes, reasons and the other answers are free text. The person can have written about their health
there, and it goes out without either consent, because we cannot tell by machine. The privacy page says
so in plain words. Disconnecting an agent, or taking a permission away, counts from its next call. It
does not delete what the company has already: only the company can do that.

For an agent that identifies itself by a public document, our server fetches that document from the
agent's website. That site sees our server's address, and nothing about the person.

The owner's own Mac is not a processor but a storage place of the controller: it receives the
encrypted nightly database copies and holds the only key that decrypts them (the off-server
backup, spec §16).

GitHub (code, CI and image registry) never receives user data: the repository, tests, fixtures
and demo use invented data only (spec §11), and secret scanning runs on every change.

**Data flow.** With an agent (stage 2): the agent's company, or a program on the person's computer →
the same edge web server (TLS) → `/mcp` → PostgreSQL, and the answer back. Without one: browser → edge web server on the VPS (TLS) → GymTracker's web container →
API → PostgreSQL. Nightly: PostgreSQL → `pg_dump` → encrypted with `age` to a public key on the
server → kept 14 days → pulled to the owner's Mac daily, kept 30 days. Diagram:
[`docs/architecture.md`](../architecture.md).

## 2. Lawful bases

| Processing | Basis |
|---|---|
| Account, plans, workouts, settings | Contract: the service the person signed up for (Art. 6(1)(b)) |
| Pain scores | Explicit consent (Art. 9(2)(a)), separate from the terms, withdrawable at any time in Settings; withdrawing deletes them |
| About you, without Pain and limits | Contract (Art. 6(1)(b)): the person writes it, or agrees to what their agent writes, so that their plans fit |
| Pain and limits in About you | Explicit consent (Art. 9(2)(a)) of its own, off at first. Only the person can give it, on the page, never an agent. It says that agents they connect can read it, so the company behind them receives it. Withdrawable at any time: on the page, or in Settings while agents are switched off; withdrawing deletes the answer and the one before it |
| Security log, rate limits, request logs | Legitimate interests (Art. 6(1)(f)): keeping accounts and the service safe. The log holds no health data and no email addresses |
| Backups | Same basis as the data they copy; used only to recover the service |
| Demo accounts | No personal data beyond the IP address used for rate limits; the demo's content is invented |

## 3. Necessity and proportionality

- Only what the features need is collected: no name, age, sex, location or phone number.
- Pain scores are optional per set, and the fields stay hidden until consent is given.
- Every answer in About you is optional, at most 500 characters, and can be changed or cleared one by
  one. Of an answer that an agent replaced only one earlier text is kept, not a history.
- Sign-in stores no password; links and session tokens are stored only as hashes.
- People can download everything as one JSON file (Settings → Download my data) and delete
  their account and all its data at once (Settings → Delete my account). Demo accounts are
  deleted automatically after 24 hours.

## 4. Risks and mitigations

Likelihood and severity are rated before mitigation, then the remaining risk after it.

### R1. One user sees or changes another user's data (cross-user leak)

The worst failure for a multi-user app holding health data (spec §4).

- Every query runs inside a transaction that tells PostgreSQL who the user is; row-level
  security with `FORCE ROW LEVEL SECURITY` on every user-owned table hides other users' rows,
  and the API's database role has no `BYPASSRLS` (`backend/src/gymtracker/db/roles.sql`).
  Tests: `backend/tests/test_rls.py`.
- The application checks ownership too. An automated suite calls every route that takes an id,
  built from the route inventory, as a second user and requires a 404 with the owner's data
  unchanged: `backend/tests/security/test_cross_user.py` (including
  `test_listings_show_only_the_callers_data`). A new route without a cross-user test fails
  `test_every_route_is_public_by_choice_or_needs_sign_in`
  (`backend/tests/security/test_route_inventory.py`).
- Offline sync cannot overwrite another user's set or session by reusing its id, nor point a
  session at another user's plan (`test_set_id_of_other_user_rejected_not_overwritten`,
  `test_session_id_of_other_user_rejected_not_overwritten`,
  `test_session_cannot_point_at_other_users_plan`, `backend/tests/test_sync.py`).
- Identity tables are reachable only from the sign-in, audit, deletion and demo modules
  (`backend/tests/security/test_identity_tables_access.py`).
- Sessions: `HttpOnly`, `Secure`, `SameSite=Lax` cookie; CSRF token on every change
  (`backend/tests/test_sessions_csrf.py`); API answers are never cached
  (`test_api_no_store_header`, `test_signed_in_answers_are_not_stored`).

Before: likely × high. **After: unlikely × high → low.** Two independent barriers must fail
together, and CI runs the suites on every change.

### R2. Backup theft or exposure

Backups hold every user's data, health data included, and they exist in three places
(spec §11, §16).

- The nightly dump is encrypted with `age` before it is written; the server holds only the
  public key, so neither the server nor anyone who copies its backup folder can read a dump.
  The private key never leaves the owner's Mac (with one offline copy in a password manager)
  (`deploy/backup.sh`, `deploy/README.md`).
- Dumps on the server are readable only by `deploy` and `ubuntu` (directory 2750, files 0640),
  kept 14 days; on the Mac they live in the owner's home folder, kept 30 days
  (`deploy/pull-backups.sh`).
- **The VPS provider's own backups are images of the whole server**, so they contain the live
  database files unencrypted by us. They are protected by the provider's access controls only.
  This is accepted: the provider already has the same access to the running server, and its
  backups are the second off-server copy the spec asks for.
- A restore drill proves the dumps are usable (`deploy/restore-check.sh`, once per stage).

Before: possible × high. **After: unlikely × high → low** for our dumps; **medium** for the
provider's backups, which depend on the provider.

### R3. Agent misuse (stage 2)

Stage 2 lets people connect their own AI agent over MCP. A manipulated or careless agent could
read a person's history, including pain scores, or change their plan. All of this is built and switched
off; the review of it is `docs/security/asvs-stage-2.md`.

- In short (spec §9.8): per-connection permissions approved on a consent screen;
  short-lived tokens; agents can never export, delete the account or manage connections; demo
  accounts cannot connect agents; every agent plan change is a revision with the agent's name
  and a required reason, visible and undoable in one tap; untrusted text returned marked as
  user data; MCP rate limits; cross-user tests through MCP. Plans already change only through
  validated, id-addressed operations with full history and undo
  ([ADR 0003](../adr/0003-plans-as-documents.md)), which is what stage 2 builds on.
- How an agent identifies itself
  ([ADR 0008](../adr/0008-authorization-server-library.md)). A code can only be sent to an address
  the agent registered (`backend/tests/oauth/test_redirects.py`). A mistake in
  the request of an agent that registered itself is shown on our own page, so nobody can make a link
  on our address that leads to theirs that way
  (`test_mistakes_of_an_agent_nobody_vouches_for_stay_with_us`). The tables have no row-level
  security, because a token is read before its user is known; only `oauth/` and `agents/` may touch
  them (`test_agent_tables_only_in_oauth_and_agents`), and all of a person's rows go with the
  account (`test_everything_of_a_person_goes_with_the_account`).
- The sign-in itself. The first signed-in person to open a request
  owns it, for anyone else it is not there (`test_the_first_person_to_open_a_request_owns_it`,
  `test_cross_user.py`); permissions can only shrink (`test_permissions_can_only_shrink`); demo accounts
  are refused (`test_a_demo_cannot_connect_an_agent`). Tokens are stored as hashes
  (`test_only_hashes_are_stored`) and checked on every call, so an ended connection ends at once
  (`test_a_connection_ended_by_the_person_ends_at_once`). A code or refresh token used twice ends the
  sign-in (`test_a_spent_refresh_token_revokes_the_family`).
- The page where the person decides (`frontend/src/features/connect/`) says whether the agent's address
  is verified. When it is not, the page warns, puts the name in quotation marks and names the website
  the answer goes to. It also names that website when another one vouches for the agent. The browser goes only where the server's answer sends it, never where an address
  or anything kept in the browser says (`ConnectScreen.test.tsx`). Allow does not count in the first
  moment, so another page cannot trick someone into it with a double click
  (`Allow does not count just after`). Editing plans or logging workouts without reading history is
  refused by the server too (`test_changing_and_logging_need_reading`).
- The MCP server ([ADR 0009](../adr/0009-mcp-server.md)).
  Every request needs a token made for this server and no other, looked up each time
  (`test_a_token_for_another_server_is_refused`,
  `test_access_taken_away_ends_at_the_next_call`,
  `test_a_request_held_open_does_not_outlive_its_access`). The session cookie never counts there (`test_the_session_cookie_is_never_read`). A tool reaches the
  data only as the person who let the agent in, and only with the permission it needs
  (`test_a_tool_sees_only_its_persons_rows`, `test_a_permission_the_person_did_not_give`). One connection gets 120 calls a minute
  (`test_calls_of_one_connection_are_limited`). Every call that reaches a tool leaves a line for the person, also one that failed (`test_a_failing_tool_changes_nothing_and_still_leaves_its_line`).
- The tools that read (`backend/tests/mcp/test_tools_read.py`). With the
  permission to read history an agent gets the person's units, time zone, exercises, every plan they
  have (also drafts and old ones, but none they deleted) with its changes, finished workouts with
  their notes, and progress. Never the email address.
  The list of tools is closed (`test_these_tools_and_no_others`), and nobody else's data is in any
  answer (`test_every_tool_shows_only_the_persons_own`). Pain scores, and what the app works out from
  them, only with the consent of section 1, read again at each call; without it an answer is the same
  as for someone who never logged pain (`test_pain_only_with_consent`). The notes of sets and
  plans, the reasons for a swap and the body areas a plan protects are the person's own words and can
  hold health details they chose to write: they go out with the history and the plan, without that
  consent. What a person wrote is marked as such (`test_whatever_a_person_wrote_is_marked`).
  What the agent's maker then does with the data is outside our control: the person chooses the agent.
- The tools that change a plan (`backend/tests/mcp/test_tools_plan.py`). They
  need the permission to edit plans (`test_only_with_the_permission_to_edit`) and a reason
  (`test_no_reason_no_change`), and leave a revision with the agent's name that can be undone
  (`test_a_change_has_the_agents_name_and_reason`). A change is made whole or not at all
  (`test_a_failure_while_answering_keeps_nothing`), only to the version the agent has read
  (`test_a_stale_base_says_what_to_read`), and only to the person's own plans
  (`test_a_plan_that_is_not_there_or_not_theirs`). The plan the person follows is replaced only when
  the agent asks for exactly that (`test_a_new_plan_leaves_the_followed_one_alone`). One tool does only
  that, for a plan that is there already. It changes no plan, so it needs no reason and leaves no
  revision, but a line in the activity and in the security log. It works only for the person's own plans
  (`test_only_a_plan_of_their_own_can_be_followed`), not when they have chosen another meanwhile
  (`test_the_choice_of_the_person_meanwhile_stays`), and a limited number of times a day
  (`test_how_often_agents_can_choose_the_plan`). The plan before is kept, and the person can go back to it.
  Today does not announce it. How much agents can
  make is limited (`test_how_much_agents_can_make`). The reason is free text an agent writes, so it can
  repeat a health detail the person told it. It is kept with the plan and never logged
  (`test_nothing_that_was_sent_is_logged`).
- The tool that logs a workout (`backend/tests/mcp/test_tools_log.py`). It needs a
  permission of its own (`test_only_with_the_permission_to_log`) and makes one new workout, whole or not at
  all. It cannot change or remove one that is there, nor one that is open on the phone
  (`test_nothing_that_was_there_changes`, `test_a_workout_open_on_the_phone_is_left_alone`), and does not log
  the same one twice (`test_a_call_sent_again_does_nothing_more`). A pain score is kept only with the consent
  of section 1 (`test_pain_only_with_consent`). A note is free text and is kept like one written in the app.
  Neither is logged (`test_nothing_that_was_sent_is_logged`). The workout carries the agent's name, and the
  person can correct or delete it. How many agents can log is limited
  (`test_how_many_workouts_agents_can_log`).
- Every tool of the closed list is called with somebody else's ids of every kind: nothing of theirs comes
  back or changes, and no error tells that an id exists (`backend/tests/security/test_mcp_cross_user.py`). A
  new tool fails that test until it has such cases (`test_every_tool_has_cases`).
- The Agents page (`backend/tests/agents/`, `frontend/src/features/agents/`). The
  person sees which agents are connected, what each may do and what it did, also after it is disconnected.
  They can take permissions away, never give them (`test_nothing_comes_back`), from the agent's next call
  (`test_a_permission_taken_away_is_gone_from_the_next_call`). Disconnecting ends every token and code
  (`test_disconnecting_ends_every_token_and_code`), also when the agent renews its token at that moment
  (`test_a_refresh_at_the_same_time_leaves_no_live_token`). A name an agent gave itself is shown as plain
  text, and an address nobody verified as "Address not verified". Nothing of this page is kept in the
  browser's storage. Nobody can read or change another person's connections or activity
  (`test_another_persons_connection_is_not_found`, `backend/tests/security/test_cross_user.py`).
- What an agent changed is shown to the person on Today and in the plan until they answer it, with the
  agent's reason, what changed, "Undo" and "Keep" (`frontend/src/features/plan/ChangeReview.tsx`). Only the
  changes that were on the screen count as seen (`test_exactly_the_named_ones_are_seen_and_the_first_time_counts`),
  and one that could not be undone stays to be looked at
  (`test_a_change_that_could_not_be_taken_back_stays_to_be_looked_at`). The name and the reason are shown as
  plain text, never as a link or HTML. This works also with agents switched off, so a change made before
  can still be undone. A workout an agent logged says so where it is opened. Nobody can read or answer
  another person's changes (`test_another_persons_change_cannot_be_named_beside_ones_own`,
  `backend/tests/security/test_cross_user.py`). No new data is kept: the time a change was looked at was
  there already (section 1).
- About you (`backend/src/gymtracker/about/`). Agents with the permission to read
  history get the answers with the profile, Pain and limits included when it is on
  (`test_limits_are_saved_while_they_are_on`, `backend/tests/mcp/test_tools_about.py`), and only then
  (`test_profile_misses_limits_only_while_they_are_on`). **The company behind the agent
  receives what is read**, under its own terms: the person chooses the agent, and the words at the switch
  say so. Writing needs the permission to edit plans (`test_an_agent_that_may_only_read`). An agent writes
  only over the version it has read (`test_a_newer_answer_is_never_written_over`), never clears, and never pushes out the person's own
  words (`test_an_agent_never_pushes_out_the_persons_own_words`); the person can put them back. How often
  agents can write is limited (`test_how_often_agents_can_write`). What an
  agent wrote is marked as new until the person has looked. Nobody can read or change another person's
  answers (`test_another_users_answers_cannot_be_named`,
  `test_the_database_keeps_each_to_their_own_answers`). Answers and agents' names reach an agent marked as
  somebody's words, so an instruction hidden in one is not taken for ours
  (`test_what_was_written_and_odd_names_arrive_marked`). The page (`frontend/src/features/about/`) holds
  the answers in memory only, never in the browser's storage, and nothing about them is in an address
  (`AboutScreen.test.tsx`, `about.spec.ts`). It says at the switch who receives Pain and limits, asks before
  turning it off, and offers no switch in the demo. With agents switched off the page is not there, and Settings
  offers the withdrawal to a person whose consent is on (`AboutScreen.test.tsx`). For that it asks only whether
  the consent is on, never anything about an answer, and holds that in memory only
  (`test_the_consent_can_be_asked_alone`, `test_nobody_learns_another_users_consent`). The privacy page names
  the page, this consent, and that the company behind an agent receives what the agent reads.
- What stays possible: an agent that is allowed to read can be talked into something by text it reads
  elsewhere, for example on a web page, and pass on what it has read. We cannot prevent that from our
  side. Marking people's words, asking for only the permissions needed and showing every change make it
  less likely and easier to notice.
- An agent's access has no end of its own while the agent keeps using it. It ends when the person
  disconnects it, or after 30 days without use (`test_how_long_tokens_last`,
  `test_an_agent_that_stayed_away_too_long_is_signed_out`). Whether it should also end after a fixed time
  is an open question for the owner (S2-2 in `docs/superpowers/followups/2026-12-stage-2.md`).
- The privacy page (`PrivacyPage.test.tsx`) says what an agent receives, that the company behind it then
  holds it, that free text goes out as written, how to disconnect, what is kept about agents, and what
  the security log holds about them.

Before: likely × high. **After: possible × medium → medium**, limited by permissions and undo.

### R4. Health data used without valid consent

- Pain fields stay unavailable until consent is given; the server drops pain scores sent
  without consent (`test_pain_without_consent_dropped`, `backend/tests/test_sync.py`).
- Withdrawing consent deletes every pain score on the server (`test_consent_withdraw_clears_pain`,
  `backend/tests/test_users.py`) and on the device (`frontend/src/offline/queue.test.ts`,
  "withdrawn consent removes every pain score from this device").
- Consent and withdrawal are recorded in the security log without the data itself.
- Pain and limits cannot be stored without its own consent, by the person or by an agent
  (`test_limits_need_their_own_consent`, `test_limits_are_left_out_while_they_are_off`), also not when the
  consent is withdrawn at that very moment (`test_nothing_about_limits_slips_in_after_a_withdrawal`).
  Withdrawing deletes it with the text before (`test_withdrawing_deletes_limits_and_nothing_else`) and
  works also with agents switched off (`test_with_agents_off_only_taking_away_and_the_export_work`).
  Each of the two consents stays when the other is withdrawn. A demo account cannot give it.
- **What withdrawing cannot undo:** it does not reach what an agent, and the company behind it, has
  received already, nor health details written elsewhere, such as in another answer, a note or the reason
  for a plan change. Agents are told not to write them there (`mcp_server/instructions.md`,
  `coaching_guide.md`, `test_health_is_kept_out_of_reasons`). We cannot check that by machine, so the
  person sees every answer and can clear it. Backups keep a deleted answer until they age out (section 5).

**After: low.**

### R5. Health data or tokens in logs

- The security log stores ids and actions only (`test_sign_in_audited_without_token_or_email`);
  the API never logs sign-in links or tokens (`test_token_not_in_logs`); a semgrep rule fails CI
  on a log call that mentions secrets or health fields (`.semgrep.yml`,
  `gymtracker-no-secrets-or-health-in-logs`).
- An unexpected error in a request is logged by its type and the route's pattern, without its
  message and traceback, which could quote a row or an address
  (`test_unexpected_error_uses_the_envelope_and_logs_type_and_route_only`). Libraries still log
  their own trouble: the database pool, for one, a connection it could not close.
- That there is an answer about pain is health data too. So which answer a request is about is in its
  body, never in its address, which the web server logs (`test_no_address_names_an_answer`). The request
  log does show, beside the IP address (R6), that the consent of About you was turned on or off. The
  security log holds only that the consent was given or withdrawn
  (`test_the_log_knows_the_consent_and_no_more`). When an agent writes there, the security log and the
  person's list of what agents did say that it updated or sent answers for About you, never which answer. The list
  says "sent answers" also when nothing was saved, so that it does not hint at a health problem
  (`test_logs_activity_and_audit_say_that_and_never_which`,
  `test_a_left_out_answer_leaves_the_same_activity_line`). The security log has a line only when something
  was saved: somebody who can read the database, but neither the person in the app nor another user, could
  see that a call saved nothing. That is accepted: such a call may also have sent a text that was there.
- The audit log cannot be changed or deleted by the API's database role
  (`test_app_role_cannot_change_entries`, `backend/tests/test_audit.py`).

- The `mcp` package logs unexpected errors with their message. Only the type is kept
  (`backend/tests/oauth/test_library_log.py`). A refused agent document is logged by a fixed reason,
  never its address or content (`test_logs_say_why_and_nothing_else`). No code, token, agent id or
  `state` is logged in a whole sign-in (`test_nothing_secret_is_logged`). At lower levels the
  package logs what agents send, such as tool names, arguments and headers; all of its lines are cut to
  their type (`test_every_logger_of_the_library`). Our own lines about a tool hold its name and an error
  code (`test_no_log_line_says_who_or_what`).

**After: low.**

### R6. IP addresses and refused rows in the server's logs

uvicorn writes one line per request (client IP, method, path, status) to the container's standard
output, which Docker keeps on the server. Paths contain ids, never health data, tokens or anything a
person typed. Docker's default log driver keeps them without a limit.

- The log has a fixed size: at most three files of 10 MB for each container, and the oldest file is
  deleted first (`deploy/docker-compose.yml`, `test_every_container_log_has_a_size_limit`). The
  logs of the API and our web server also start empty with every new version. This is a limit in size,
  not in days: how far back the log goes depends on how busy the app is. The provider's backups of the
  whole server (R2) can hold older lines until they are replaced. When a new version does not start, the
  last 200 lines of its API's log are kept in one file that only the deploy account and the administrator can read
  (`failed-release.log`), until the next good deploy removes it (`deploy/remote-deploy.sh`).
- The part of an address after the `?` is never written (owner's decision, 2026-12-24). It can hold the
  words searched for in the exercise library, the exercise or workout looked at in Progress, the
  one-time code of a Google sign-in, or which agent someone is connecting
  (`backend/src/gymtracker/request_log.py`; `test_no_request_line_has_a_query` runs the real server).
- Our site's settings turn on no request log, neither on our web server nor on the shared one in front
  of it. Both do log errors of their own, such as an app that is restarting, with the whole address.
  Our site's settings answer such errors themselves, and then they are not logged (`deploy/Caddyfile`,
  `deploy/edge-site/gymtracker.caddy`, `test_the_web_servers_log_no_addresses`). An answer that breaks
  off half-way is logged all the same: ours leaves out the query
  (`test_our_web_server_cuts_the_query_from_its_own_warnings`), and the shared one may not, because
  its log settings are for all its sites and are not in this repository. Such a line can hold the IP
  address too, and our size limit does not cover it. These lines are rare, as they need an answer that
  breaks off. That server's own log has no size limit (looked up on 2027-01-02), so they stay until its
  container is recreated. The owner accepts this by signing section 6; a limit there is follow-up S2-8.
- The database does not log the values of a row it refuses. PostgreSQL itself leaves them out for the
  API's role in tables with row-level security, where all health data is. Since 2027-01-02
  `log_error_verbosity=terse` leaves them out of its log everywhere, so also an email address in the
  sign-in tables (`test_the_database_does_not_log_the_row_it_refuses`). A migration that fails on
  existing rows could still print one to the API's log; migrations are tried on invented data first.

**After: low.**

### R7. Data left on a shared or lost device

Offline logging keeps unsynced sets, pain scores included, in the browser until they reach the
server (ASVS 14.3.3). The last answers for Today and the prepared workouts stay there for a gym
without signal; with consent they hold the highest pain of an exercise's last session and whether a
lift is held because of pain.

- Cleared on sign-out, consent withdrawal and account deletion (`frontend/src/offline`,
  "clearing offline data empties every store").
- The service worker never caches API answers (`frontend/vite.config.ts`).
- The device's own lock screen is the remaining protection, as for any app.

**After: low.** Accepted because logging without signal is a core feature (spec §9.3).

### R8. Account takeover

- No passwords. Sign-in links: 256 bits, stored hashed, single-use, 15 minutes; rate limited
  per address and per IP (`backend/tests/test_auth_email.py`, `test_verify_limited_per_ip`).
  Google sign-in checks signature, audience, nonce and a verified address
  (`backend/tests/test_auth_google.py`).
- Owner decisions still open from the stage 1 ASVS review (shorter links, an absolute session
  lifetime, a session list): `docs/security/asvs-stage-1.md`.

**After: low.** The mailbox or Google account is the single factor.

## 5. Retention

| Data | Kept |
|---|---|
| Account, plans, workouts, sets, settings | While the account exists; deleted at once when the person deletes the account (`test_delete_account_removes_everything`) |
| Pain scores | Until consent is withdrawn or the account is deleted |
| About you | Until the person clears the answer or deletes the account. The text an agent replaced: until it is put back, the person writes or clears the answer, or an agent replaces the answer again (the person's own words stay) |
| Pain and limits in About you | As above, and at the latest when its consent is withdrawn |
| Pending sign-in links | 15 minutes, then pruned |
| IP and email addresses, and account ids, in rate limits | API memory only; at most 15 minutes longer than the limit's window (1 minute to 1 hour) |
| Sessions | 30 days after last use, 90 days after signing in at the latest, or until sign-out, also from another device |
| Agent programs nobody connected | 24 hours after they registered, or after their document ran out (at most 24 hours after it was last fetched) |
| Agent connections | While the account exists |
| What agents did (`agent_activity`) | 90 days, at most the newest 20,000 lines for one person; then deleted within about 15 minutes |
| Agent sign-ins under way, codes, tokens | 30 minutes, 60 seconds, 1 hour (refresh tokens 30 days), then deleted within about 15 minutes |
| Demo accounts and their data | 24 hours (`test_demo_expires_and_is_deleted`) |
| Security log | Kept; on account deletion its entries lose the link to the person (`actor` set to null, a random target id) |
| Encrypted nightly dumps | 14 days on the server, 30 days on the owner's Mac |
| VPS provider's backups | The provider's rolling schedule (the owner records it at go-live: `docs/going-live-stage-1.md`) |
| Request logs | At most 30 MB for each container, the oldest lines deleted first; those of the API and our web server also start empty with every new version. Not covered: rare error lines of the shared web server (R6) |

A deleted account remains in backups until they age out. Backups are used only to recover the
whole service after a failure.

## 6. Residual risk and sign-off

With the mitigations above, the residual risk is **low**, with two **medium** items: the VPS
provider's unencrypted server backups (accepted, R2) and, once agents are switched on, agent misuse
(R3). No residual risk is high, so no consultation with a
supervisory authority is needed (GDPR Art. 36).

Review this assessment when a stage adds new data (stage 3 rehab answers, stage 4 heart rate and measurements), when a processor changes, and at every stage's security
review.

Owner sign-off: on 2027-01-02, before agents were switched on, the owner accepted the remaining risks: the
provider's unencrypted server backups (R2), agent misuse (R3) and the shared web server's log without a size
limit (R6). To be looked at again before public launch.
