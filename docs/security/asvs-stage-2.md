# OWASP ASVS 5.0 level 2 and MCP: stage 2 review

The security review the spec asks for at the end of stage 2 (§6, §11): people connect their own AI
agent over MCP. It covers what stage 2 adds: the authorization server (`oauth/`), the MCP server and
its 16 tools (`mcp_server/`), the Agents and Connect pages (`agents/`, `frontend/src/features/connect/`)
and About you (`about/`). What stage 1 built is in [`asvs-stage-1.md`](asvs-stage-1.md) and is not
repeated.

All of it is built and switched off by `GT_AGENTS_ENABLED`. This review is a condition for switching it
on ([`docs/going-live-stage-2.md`](../going-live-stage-2.md)).

Paths: tests are under `backend/tests/` unless they name `frontend/` or `deploy/`; code is under
`backend/src/gymtracker/`. Requirement texts are shortened. Status is **done** (with the test or file
that shows it), **N/A** (with why), **accepted** (a deviation, with why), **follow-up** or **owner
decision** (with its id in
[`docs/superpowers/followups/2026-12-stage-2.md`](../superpowers/followups/2026-12-stage-2.md)).

## The review (2026-12-30)

**Against what.** OWASP ASVS 5.0.0, chapters V7 (sessions), V8 (authorization) and V10 (OAuth and OIDC),
every level 1 and 2 requirement, and single rows of other chapters where stage 2 changes the answer. The
MCP specification of 2026-07-28 (authorization, security considerations, client registration, transport,
tools) and MCP's "Security Best Practices", both read online on the day.

**How.** The code of stage 2 was read line by line, with the library's handlers behind our routes. For
every row the named test was opened and read, to see that it proves the row and does not only sound like
it. The new smoke test was run against a local API, with agents switched on and off. Ratings are those of
stage 1: **high** means another user's data, health data, or an account; **medium** means personal data
kept or exposed beyond what is stated, or a control that silently fails; **low** means defence in depth.

**Result.** No high findings. One medium finding was fixed. One medium one is the owner's to decide.

| Id | Rating | Finding | State |
|---|---|---|---|
| S2-F1 | medium | The Connect page named the website that vouches for an agent, but not where the answer goes when that is another website. On a site where anybody can keep a file, a stranger's agent would have shown a well-known "Verified address" and sent the code elsewhere. MCP: the redirect host MUST be shown | Fixed: the page names the other website, and Allow is not the dark button (`ConnectScreen.test.tsx`, "an answer to another site than the one that vouches"). What stays, accepted: on a site where many people keep pages, a stranger can put both the document and the page that takes the answer there. The page then shows that site's true address without a warning, so a person must know the site and have started this themselves |
| S2-2 | medium | An agent's access has no absolute end. Each refresh gives 30 more days, so it lives as long as it is used (10.4.8, 7.3.2) | Owner decision |
| S2-3 | low | The Connect page does not say how long access lasts (10.7.2). The privacy page and `docs/agents/connect.md` do | Follow-up |
| S2-4 | low | An agent whose document has no `client_name` is let in, though MCP requires the field. The page says "this app" and shows its verified address, so nobody is misled | Follow-up |
| S2-5 | low | After the person takes a permission away, an agent that repeats its old `scope` when it refreshes gets `invalid_scope` and may have to be connected again. It gets nothing it should not | Follow-up |
| S2-6 | low | A workout an agent logs and an exercise it makes leave no line in the security log, only in the list of what the agent did (90 days) | Accepted: the workout itself carries the agent's name for as long as it exists |

**What a review cannot remove.** An agent that may read can be talked into something by text from
elsewhere, and pass on what it has read. The company behind it holds what it received. Both are the
person's risk to take, so the Connect page, the privacy page and `docs/agents/connect.md` say what an agent
gets. There is no second factor for approving an agent (owner's decision, 2026-12-30): whoever holds a
signed-in browser can connect one, as they can do everything else there.

## V10 OAuth and OIDC

GymTracker is the authorization server and the resource server, in one process. It is an OAuth client only
for "Continue with Google" (stage 1).

| # | Requirement (short) | Status | Evidence |
|---|---|---|---|
| 10.1.1 | Tokens go only to components that need them | done | an agent's tokens go to the agent alone and are never passed on. The browser app never sees them: it gets the address to go to, which holds a code that is worth nothing without the agent's verifier (`test_the_whole_flow`, `test_a_wrong_exchange_gives_nothing_and_spends_nothing`) |
| 10.1.2 | A client accepts only answers to a flow it began | done, as far as it is ours | the agent's `state` comes back as it was (`test_the_agents_state_comes_back_as_it_was`), and PKCE is required (10.4.6). Checking `state` is the agent's part |
| 10.2.1–10.2.2 | OAuth client: CSRF, mix-up | N/A here | our only client is Google sign-in (stage 1). For the agents we send `iss` with every answer, errors included (`test_denying_tells_the_agent`, `test_other_mistakes_go_back_to_an_agent_its_site_vouches_for`) and say so in the document (`test_the_exact_document`) |
| 10.3.1 | Resource server accepts only tokens made for it | done | `test_a_token_for_another_server_is_refused`, `test_what_was_granted_for_an_old_address_ends_when_the_server_moves` |
| 10.3.2 | Decisions follow the token's claims (subject, scope) | done | person, connection and permissions are read from the database for the token of each request (`test_what_a_token_says`, `test_a_tool_sees_only_its_persons_rows`, `test_each_needs_its_permission`) |
| 10.3.3 | The person is identified by what cannot be reassigned | done | the account's random id (`test_what_a_token_says`) |
| 10.3.4 | Strength of sign-in where it is required | N/A | nothing asks for a stronger sign-in |
| 10.4.1 | Redirect addresses compared exactly with an allow-list for each client | done, one exception | `test_not_allowed`, `test_a_wrong_agent_or_address_is_never_redirected_to`, `test_addresses_nobody_may_register`. Exception: the port of `http://localhost` and `http://127.0.0.1` is free, as RFC 8252 asks for programs on the person's own computer (`test_allowed`). The page warns then |
| 10.4.2 | A code works once; a second use takes back its tokens | done | `test_a_code_used_twice_takes_back_what_it_gave`, `test_a_code_exchanged_twice_at_once`. A second use counts while the code is still stored, until housekeeping (about 15 minutes); after that it is refused as unknown |
| 10.4.3 | A code lasts at most 10 minutes | done | 60 seconds (`test_a_code_lasts_a_minute`) |
| 10.4.4 | Only the grants that are needed; no implicit, no password | done | `test_the_exact_document`; `response_type=token` and `grant_type=password` are refused (`test_mistakes_of_an_agent_nobody_vouches_for_stay_with_us`, `test_a_wrong_exchange_gives_nothing_and_spends_nothing`) |
| 10.4.5 | Refresh tokens of public clients rotate; reuse ends the sign-in | done | `test_refreshing_changes_both_tokens`, `test_a_spent_refresh_token_revokes_the_family`, `test_two_refreshes_at_once`, `test_a_token_made_while_the_family_is_revoked_does_not_survive` |
| 10.4.6 | PKCE required, `plain` refused | done | `test_mistakes_of_an_agent_nobody_vouches_for_stay_with_us` (`plain`, missing, empty, too short), `test_a_wrong_exchange_gives_nothing_and_spends_nothing` (wrong or missing verifier) |
| 10.4.7 | Open registration: metadata checked, consent asked, warning for an untrusted client | done | `test_the_redirect_rules_hold`, `test_nonsense_is_refused_in_oauths_own_shape`; the page warns that the address is not verified and that any app can use the name (`frontend/src/features/connect/ConnectScreen.test.tsx`, "a website nobody vouches for") |
| 10.4.8 | Refresh tokens have an absolute end, also when they slide | **owner decision S2-2** | not met. They end after 30 days without use (`test_how_long_tokens_last`), when the person disconnects, or when one is used twice |
| 10.4.9 | The person can take tokens back in the app | done | Agents → Disconnect (`test_disconnecting_ends_every_token_and_code`), also when the agent refreshes at that moment (`test_a_refresh_at_the_same_time_leaves_no_live_token`) |
| 10.4.10 | Confidential clients authenticate | N/A | every agent is a public client; none is given a secret (`test_every_client_is_public`) |
| 10.4.11 | A client gets only the permissions it needs | done | an agent gets at most what it asked for, and the person can choose less (`test_permissions_can_only_shrink`, `test_a_refresh_cannot_ask_for_more`). Reading is added when it is left out, because the others cannot work without it, and the person sees it (`test_an_agent_that_forgets_reading_is_taken_to_ask_for_it`) |
| 10.5.1–10.5.5 | OIDC client | N/A here | Google only, stage 1 |
| 10.6.1–10.6.2 | OpenID provider | N/A | we issue no ID tokens; "sign in with GymTracker" does not exist |
| 10.7.1 | Consent is asked for every authorization | done | nothing is remembered: connecting again asks again, and a code exists only after an answer (`test_a_request_is_answered_once`, `test_connecting_again_replaces_the_permissions`) |
| 10.7.2 | The question says who asks, for what, and for how long | done but the time, **S2-3** | who, which account, each permission in words, and where the answer goes (`ConnectScreen.test.tsx`, "reads as its picture") |
| 10.7.3 | The person can see, change and take back what they allowed | done | `test_a_connection_says_who_what_and_when`, `test_a_permission_taken_away_is_gone_from_the_next_call`, `test_disconnecting_ends_every_token_and_code`. Giving more needs a new question (`test_nothing_comes_back`) |

Level 3 is not the target. Of its OAuth rows, tokens bound to a sender (10.3.5, 10.4.14) and pushed
requests (10.4.13) are not built: the agents people use do not offer them.

## V7 Session management: an agent's sign-in

An agent's sign-in is a chain of tokens (a "family") of one connection. Sessions of people are stage 1's.

| # | Requirement (short) | Status | Evidence |
|---|---|---|---|
| 7.1.1 | Lifetimes documented | done | access 1 hour, refresh 30 days from its last use (`oauth/grants.py`, `docs/privacy/dpia.md` section 5, the privacy page) |
| 7.1.2 | Policy for several at once documented | done | an agent may be signed in on several devices: one connection, one family for each (`test_a_spent_refresh_token_revokes_the_family`, `test_connecting_again_replaces_the_permissions`) |
| 7.1.3 | Federated sessions documented | done | signing out of GymTracker in a browser does not end an agent's access; Agents → Disconnect does (`docs/agents/connect.md`) |
| 7.2.1 | Checked by a trusted backend | done | each request looks the token up (`test_access_taken_away_ends_at_the_next_call`) |
| 7.2.2 | Made for the session, no static keys | done | there are no API keys; tokens are made at each sign-in and refresh (`test_refreshing_changes_both_tokens`) |
| 7.2.3 | From a secure random source, 128 bits or more | done | 256 bits (`auth/tokens.py`), stored as SHA-256 (`test_only_hashes_are_stored`) |
| 7.2.4 | New token when signing in; the old one ended | done | each refresh makes both anew and spends the refresh token. The earlier access token runs out within its hour (`test_how_long_tokens_last`) |
| 7.3.1 | Ends without use | done | 30 days (`test_how_long_tokens_last`, `test_an_agent_that_stayed_away_too_long_is_signed_out`) |
| 7.3.2 | Absolute end | **owner decision S2-2** | see 10.4.8 |
| 7.4.1 | An ended one cannot be used | done | `test_a_connection_ended_by_the_person_ends_at_once`, `test_a_request_held_open_does_not_outlive_its_access`, `test_a_connection_that_ended_meanwhile` |
| 7.4.2 | All end with the account | done | `test_everything_of_a_person_goes_with_the_account`, `test_an_account_deleted_during_the_check`, `test_deleting_the_account_waits_for_a_call_under_way` |
| 7.4.3 | End others after a change of a sign-in factor | N/A | as in stage 1 |
| 7.4.4 | Signing out is easy to find | done | Disconnect on each agent's page (`frontend/src/features/agents/AgentsScreen.test.tsx`, "asks first, and Cancel changes nothing"). An agent can sign itself out (`test_revoking_either_token_revokes_the_family`) |
| 7.4.5 | An administrator can end them | accepted | no admin interface (O7 of stage 1). Switching agents off stops them all at once (`test_everything_is_absent_when_switched_off`) |
| 7.5.1 | Sign in again before a sensitive change | accepted | not asked for connecting an agent: no second factor, owner's decision of 2026-12-30 |
| 7.5.2 | People see and end what is signed in | done for agents | the Agents page (`test_a_connection_says_who_what_and_when`, `test_only_the_persons_own_that_are_still_connected`) |
| 7.6.1–7.6.2 | Federated lifetimes; no session without an action of the person | done | an agent gets in only after Allow, in a signed-in browser, with the CSRF token (`test_answering_needs_the_csrf_token`). A double click meant for another page does not count (`ConnectScreen.test.tsx`, "Allow does not count just after") |

## V8 Authorization

| # | Requirement (short) | Status | Evidence |
|---|---|---|---|
| 8.1.1 | Rules for functions and data documented | done | the permission of each tool is a table in `mcp/test_inventory.py`; ADR 0009 |
| 8.1.2 | Rules for fields documented | done | pain scores and Pain and limits, each with its consent; user ids are never taken from an agent (`docs/privacy/dpia.md`, section 1) |
| 8.2.1 | Each function needs its permission | done | `test_these_tools_and_no_others`, `test_each_needs_its_permission` (every tool), `test_a_demo_cannot_connect_an_agent` |
| 8.2.2 | No access to other people's data by id | done | every tool is called with somebody else's ids of every kind, and their rows are compared before and after (`test_every_tool_has_cases`, `test_nothing_of_somebody_else`); no error tells that an id exists (`test_no_error_tells_that_an_id_exists`). The pages: `security/test_cross_user.py`, `test_another_persons_connection_is_not_found`, `test_the_first_person_to_open_a_request_owns_it` |
| 8.2.3 | No access to fields one may not see | done | `test_pain_only_with_consent` in `mcp/test_tools_read.py` and in `mcp/test_tools_log.py`, `test_limits_are_left_out_while_they_are_off`, `test_profile_misses_limits_only_while_they_are_on` |
| 8.3.1 | Enforced on the server | done | in the tool runner before the tool begins (`mcp_server/calls.py`), and again by row-level security (`test_a_tool_sees_only_its_persons_rows`, `test_calls_at_the_same_moment_do_not_mix_people`). The tables agents sign in with have none, because a token is read before its person is known; only two modules may name them (`test_agent_tables_only_in_oauth_and_agents`, `test_the_check_sees_every_agent_table`) |
| 8.3.2 (L3) | A change counts at once | done | `test_narrowing_a_connection_counts_for_the_next_call`, `test_a_call_already_let_in_but_not_begun_loses_the_permission_too` |
| 8.4.1 | People are kept apart | done | as 8.2.2 and 8.3.1; `test_another_persons_lines_are_out_of_reach` |

## Rows of other chapters that stage 2 changes

V9 (self-contained tokens) stays N/A: the tokens are random and looked up.

| # | Requirement (short) | Status | Evidence |
|---|---|---|---|
| 1.3.6 | No server-side request to where a stranger points (SSRF) | done | the one address we fetch for a stranger is an agent's document. HTTPS on the standard port only (`test_an_address_we_do_not_even_look_up`), public addresses only (`test_an_address_that_is_not_public_is_never_connected_to`), the checked address is the one connected to, so a second look-up cannot change it (`test_the_address_that_was_checked_is_the_one_connected_to`), no redirect (`test_a_redirect_is_not_followed`), no proxy, name verified by TLS (`test_tls_still_verifies_the_name_and_no_proxy_is_used`), never ourselves (`test_our_own_address_is_not_asked`), 64 KiB (`test_a_document_of_64_kib_is_read_and_one_byte_more_is_not`), a few seconds in all (`test_a_slow_document_is_given_up_in_all`), limited for each caller and over all (`test_a_caller_can_name_ten_new_documents_in_fifteen_minutes`, `test_new_documents_have_a_limit_over_all_callers`) |
| 13.2.4, 13.2.5 | An allow-list of the systems the server may contact | accepted | there can be none for agents' documents: any website may publish an agent, and that is how MCP identifies them. The rules of 1.3.6 stand in its place, and nothing is fetched while agents are off |
| 2.2.1 | Input checked | done | `test_arguments_have_bounds`, `test_what_is_wrong_with_an_operation`, `test_what_is_wrong_with_a_new_plan`, `test_what_is_wrong_with_it`, `test_what_cannot_be_saved` |
| 2.3.3, 2.3.4 | All or nothing; no double work | done | `test_a_failing_tool_changes_nothing_and_still_leaves_its_line`, `test_the_app_and_an_agent_at_the_same_moment`, `test_two_agents_choosing_at_the_same_moment`, `test_two_identical_calls_at_the_same_moment` |
| 2.4.1 | Limits against too many calls | done | requests and calls of a connection (`test_every_request_of_a_connection_counts_not_only_tool_calls`, `test_calls_of_one_connection_are_limited`), two calls at once for a person (`test_one_person_cannot_take_all_database_connections`), wrong tokens (`test_a_flood_of_wrong_tokens_waits_in_a_line_of_its_own`), registering (`test_ten_an_hour_for_one_address`, `test_registering_has_a_limit_over_all_addresses`), asking (`test_asking_is_limited`), tokens (`test_each_agent_has_a_limit`), what can be stored (`test_how_much_agents_can_make`, `test_how_often_agents_can_choose_the_plan`, `test_how_many_workouts_agents_can_log`, `test_how_often_agents_can_write`) |
| 3.2.2 | Words are shown as text | done | names of agents (`ConnectScreen.test.tsx`, "a name is only ever text"; `AgentsScreen.test.tsx`, "a stranger's name is only ever text") |
| 3.4.6 | The Connect page cannot be framed | done | `frame-ancestors 'none'` (`test_expected_caddy_headers_are_the_agreed_set`, compared with the live site by `deploy/smoke.sh --headers`) |
| 3.5.1 | Forged requests from other sites | done | the answer needs the CSRF token (`test_answering_needs_the_csrf_token`). What agents call is exempt and reads no session (`test_a_signed_in_browser_is_no_help_here`, `test_registering_ignores_the_session`, `test_the_session_cookie_is_never_read`) |
| 14.2.1 | No tokens in addresses | done | `test_a_token_in_the_address_is_not_read`; request lines hold no query (`test_no_request_line_has_a_query`) |
| 14.3.2 | Not kept by caches | done | `test_nothing_is_stored_by_browsers_or_proxies` |
| 16.2.5 | Nothing private in logs | done | `test_no_log_line_says_who_or_what`, `test_nothing_that_was_sent_is_logged` (plans and workouts), `test_nothing_of_a_call_is_logged` (reading), `test_nothing_secret_is_logged` (sign-in), `test_logs_activity_and_audit_say_that_and_never_which` (About you) |
| 16.3.1–16.3.3 | Sign-ins, refusals and misuse are logged | done, S2-6 | security log: connected (`test_connecting_is_in_the_security_log`), given fewer permissions, disconnected or signed out (`test_who_revokes_is_in_the_security_log`), a token used twice (`test_a_spent_refresh_token_revokes_the_family`), plans (`test_the_security_log_has_each_change_without_what_it_was`, `test_following_another_plan_keeps_the_one_before`), About you. Refused tokens, hosts and origins are log lines (`test_a_token_nobody_gave_is_refused`, `test_a_foreign_host_or_origin_is_refused`) |
| 16.5.1 | Errors give nothing away | done | `test_a_failure_of_ours_is_answered_without_details`, `test_a_failing_tool_changes_nothing_and_still_leaves_its_line`, `test_an_error_at_the_door_is_logged_by_type_only` |

## MCP security considerations

| Point | Status | Evidence |
|---|---|---|
| The server checks that a token was made for it, and answers 401 otherwise | done | `test_a_token_for_another_server_is_refused`, `test_a_token_nobody_gave_is_refused` |
| Tokens are never passed on to another service | done | the server calls no other API for an agent. The library and the tools are not even shown the browser's cookie (`test_the_library_and_the_tools_are_not_shown_the_cookie`) |
| 401 names the document that says where to sign in; both documents exist | done | `test_without_a_token_it_says_how_to_sign_in`, `test_both_documents_agree`; on a running site `deploy/smoke.sh` |
| `resource` is required when asking and when exchanging | done | `test_mistakes_of_an_agent_nobody_vouches_for_stay_with_us`, `test_a_wrong_exchange_gives_nothing_and_spends_nothing`, `test_a_refresh_for_another_server` |
| Too few permissions: 403 with `insufficient_scope` | accepted (ADR 0009) | ours is an answer of the tool in words, "missing_permission", which the agent can pass on to the person. The tool does not run (`test_each_needs_its_permission`) |
| Documents of agents: the id is exactly the address, required fields | done but the name, S2-4 | `test_a_document_that_names_another_client`, `test_what_is_not_a_document` |
| Where the answer goes is shown; a warning for programs on this computer | done | S2-F1 above; `ConnectScreen.test.tsx`, "with a warning no button is the dark one"; `test_the_host_a_person_is_shown`, `test_does_the_answer_stay_on_this_computer`. Look-alike letters show as `xn--` (`test_a_host_is_kept_in_plain_letters`), and a name cannot pretend to be our words ("the name of an unverified agent stays between its quotation marks") |
| No open redirect | done, one part accepted | an agent that registered itself gets its mistakes on our page (`test_mistakes_of_an_agent_nobody_vouches_for_stay_with_us`). One that a website vouches for gets them back at the address in its document, as OAuth asks. So a link to us can lead to a site that has published such a document (ADR 0008) |
| Consent for each agent (confused deputy) | done | we are no proxy to another service, and every connection is asked for (10.7.1) |
| Origin and Host are checked (DNS rebinding) | done | `test_a_foreign_host_or_origin_is_refused` |
| Sessions are not used to know who calls | done | the server keeps none: each request carries its token. No stream can be held open (`test_only_post_is_served`, `test_nobody_can_hold_a_stream_open`) |
| Few permissions, asked for one by one | done | three, and only what is asked for is offered (`ConnectScreen.test.tsx`, "only what the agent asks for is offered"). One for rehab is reserved and not offered (`test_rehab_exists_but_is_not_offered_yet`) |
| Tools say truly what they do | done | which only read, and which change something (`test_these_tools_and_no_others`) |

### Prompt injection through stored text

A plan, a note or an agent's own name can hold "ignore your instructions". We cannot stop an agent from
following it. What we do:

- Everything somebody wrote arrives as `{"user_text": "..."}`, so it can be told from our words. The tests
  put the same order in every text there is and look for it unmarked: reading
  (`test_whatever_a_person_wrote_is_marked`), plans (`test_whatever_somebody_wrote_is_marked` in
  `mcp/test_tools_plan.py`), workouts (the same name in `mcp/test_tools_log.py`), About you and names of
  agents (`test_what_was_written_and_odd_names_arrive_marked`).
- The harm is bounded. No tool deletes a plan, a workout or the account, exports, or changes who may come
  in (`test_these_tools_and_no_others`). A logged workout is always a new one
  (`test_nothing_that_was_there_changes`). A plan change can be undone
  (`test_undo_brings_back_what_was_there`) and is shown to the person until they answer. An answer of
  About you that an agent replaced can be put back (`test_put_back_returns_the_words_from_before`).
- An error does not repeat what was sent (`test_what_is_no_slug_is_not_repeated`).

### `follow_plan`

The newest tool chooses the plan the person follows. It needs "Edit plans"
(`test_following_needs_the_permission_to_edit`), works for the person's own plans only, with one answer for
every other id (`test_only_a_plan_of_their_own_can_be_followed`), and gives way when the person has chosen
meanwhile (`test_the_choice_of_the_person_meanwhile_stays`). It changes no plan and keeps the one before
(`test_following_another_plan_keeps_the_one_before`, which also checks its line in both logs), and is limited
(`test_how_often_agents_can_choose_the_plan`). Today does not announce the switch. It is in the list of what
the agent did.

### Health words

Pain and limits has a consent of its own that an agent cannot give, and is out of every answer without it
(8.2.3 above; `test_limits_need_their_own_consent`, `test_nothing_about_limits_slips_in_after_a_withdrawal`).
Notes, reasons and other answers are free text and go to an agent without any consent (owner's decision,
2026-12-30). The privacy page says so (`frontend/src/features/privacy/PrivacyPage.test.tsx`). Agents are asked
not to write health into them (`test_health_is_kept_out_of_reasons`), which no test can enforce.
