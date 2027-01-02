# OWASP ASVS 5.0 level 2: stage 1 checklist

The security checklist the spec names (§11), filled in at the end of stage 1 for the chapters
that stage 1 touches. Every level 1 and level 2 requirement of those chapters has a row. Each
row is **done** (with the test or file that shows it), **N/A** (with why), or **follow-up**
(with where it goes). Requirement texts are shortened; the numbers are ASVS 5.0's.

Stage 1 signs in by emailed link or Google only, so there are no passwords: most of V6.2
(passwords), V6.5 (MFA) and V6.7 (cryptographic authenticators) do not apply. There is no
GraphQL, WebSocket, SAML, file upload or postMessage in stage 1.

Paths: tests are under `backend/tests/` unless they name `frontend/`; code is under
`backend/src/gymtracker/`. Deploy items (TLS, Caddy headers, images) are wired in stage 1
Task 20 against the constants in `tests/security/test_headers.py`.

## Stage 1 review (2026-12-11)

The end-of-stage review the spec asks for (§6, §11), done in stage 1 Task 21.

**How.** Every row below was re-checked against the code at the end of stage 1: the cited test
exists and passes (`make check`, `make e2e`), and the deploy rows were exercised on a local
production-like stack (`deploy/README.md`, "Local production-like run", with
`smoke.sh --headers`). The chapters this file does not table row by row were walked too (see
"Other chapters"). Each finding is rated by what an attacker could reach: **high** means
another user's data, health data, or an account; **medium** means personal data kept or exposed
beyond what is stated, or a control that silently fails; **low** means defence in depth,
hygiene or availability.

**Result.** No high findings: nothing was fixed in this review because nothing reached
another user's data, health data or an account. Medium and low findings, and the owner
decisions carried from the earlier tasks, are in
[`docs/superpowers/followups/2026-12-stage-1.md`](../superpowers/followups/2026-12-stage-1.md)
with an id each (F-…); the rows below name them.

| Id | Rating | Finding |
|---|---|---|
| F-P1 | medium | API request logs (with client IPs) have no size or time cap (16.2.3, privacy). Closed in stage 2, Task 12 |
| F-P2 | low | Rate-limit keys (IP and email addresses) stay in the API's memory until a later check of the same key, a sweep above 10,000 keys, or a restart, rather than for one window (privacy). Closed in stage 2, Task 1 |
| F-S1 | low | An unhandled exception answers Starlette's plain-text 500 without `Cache-Control: no-store` or the error envelope (16.5.1, 14.2.2); the body holds no data. Closed in stage 2, Task 1 |
| F-S2 | low | `BodySizeLimit` runs innermost, after the CSRF check's database lookup (2.4.1). Closed in stage 2, Task 1 |
| F-S3 | low | `GET /me/export` writes an audit entry, so a cross-site link can trigger an export download in the person's own browser (3.5.3); no data reaches the other site. Closed in stage 2, Task 13 |
| F-S4 | low | Google sign-in asks for the `profile` scope, which is not used (10.2.3 in spirit: least scope). Closed in stage 2, Task 13 |
| F-S5 | low | The Google `state` cookie is signed by Starlette's `SessionMiddleware` (itsdangerous, HMAC-SHA1) (11.4.1); still unforgeable, but not the preferred hash. Closed in stage 2, Task 13 |
| F-S6 | low | Mailpit and pgvector are not pinned by digest in CI, dev and `restore-check.sh` (15.2) |
| F-S7 | low | The backup timer has no failure alert on the server; the Mac's 2-day staleness check is the only alarm |
| F-S8 | low | After a failed `up --wait` the unhealthy new containers keep running until a re-run or rollback. Closed in stage 2, Task 13 |
| F-S9 | low | Trivy and gitleaks run by `docker run`, so Dependabot does not bump them; the web image builds its own patched Caddy (`deploy/caddy`) until an official release has the fixes |
| F-S10 | low | The cross-user suite checks the 404 status but not the error code |
| F-S11 | low | Two bare `# nosemgrep` comments do not name the rule they silence |

## V2 Validation and Business Logic

| # | Requirement (short) | Status | Evidence |
|---|---|---|---|
| 2.1.1 | Input validation rules are documented | done | Pydantic models per route (`plans/document.py`, `workouts/sync.py`, `exercises/routes.py`); spec §9 |
| 2.1.2 | Rules for combined data items documented | done | `plans/document.py` (ids unique, references exist); spec §9.2 |
| 2.1.3 | Business limits documented, per user and global | done | ADR 0002 (rate limits); `MAX_SETS` in `workouts/sync.py`; `demo_max_live` in `config.py`; `MAX_BODY_BYTES` in `body_limit.py` |
| 2.2.1 | Input validated against business expectations (allow lists, ranges) | done | `test_custom_exercise_rejects_bad_input`, `test_settings_out_of_range_rejected`, `test_import_validates_the_document`, `test_start_rejects_characters_that_could_add_recipients` |
| 2.2.2 | Validation enforced at a trusted service layer | done | every route validates server-side (`test_validation_error_lists_field_paths`); the web app's checks are convenience only |
| 2.2.3 | Combinations of related items are reasonable | done | `test_invalid_op_is_rejected_with_its_code`, `test_session_cannot_point_at_other_users_plan` |
| 2.3.1 | Business flows run in order, no skipped steps | done | sign-in link single use and bound to issue (`test_link_is_single_use`); Google `state`/`nonce` (`test_google_callback_without_start_rejected`); plan edits need the current base revision (`test_stale_base_revision_409`) |
| 2.3.2 | Business limits implemented as documented | done | `test_more_than_500_sets_rejected_422`, `test_demo_busy_when_too_many_live_demos`, `test_oversized_body_is_413` |
| 2.3.3 | Operations are transactional (all or nothing) | done | `user_db` transaction per request (`db/engine.py`); `test_invalid_set_rejected_whole_request`, `test_failed_seeding_leaves_no_demo_behind` |
| 2.3.4 | Locking for limited resources (no double booking) | done | `spend_link` row lock (`test_one_link_spent_twice_at_once_signs_in_once`); demo cap lock (`test_creation_lock_is_not_held_while_seeding`); racing first sign-ins (`test_concurrent_first_sign_ins_make_one_user`) |
| 2.4.1 | Anti-automation against excessive calls | done | sign-in, Google and demo are rate limited (`test_email_start_rate_limited`, `test_google_routes_are_rate_limited`, `test_demo_rate_limited`); signed-in routes allow 600 requests a minute per user (`test_signed_in_routes_are_limited_per_user`). Stage 2 adds MCP limits (spec §11) |

## V3 Web Frontend Security

| # | Requirement (short) | Status | Evidence |
|---|---|---|---|
| 3.2.1 | Responses cannot be rendered in the wrong context | done | API answers JSON only with `X-Content-Type-Options: nosniff` (`SECURITY_HEADERS` in `tests/security/test_headers.py`, asserted on Caddy by `smoke.sh --headers`, Task 20) |
| 3.2.2 | Text is rendered as text, not HTML | done | React escapes; `frontend/src/lib/markdown.tsx` never emits HTML (`markdown.test.tsx`); semgrep rule `gymtracker-no-raw-html` |
| 3.3.1 | Cookies are `Secure`, with a `__Host-`/`__Secure-` name prefix | owner decision O3 | `Secure` is set (`test_verify_signs_in_and_sets_cookie`, `test_google_state_cookie_is_signed_short_lived_and_scoped`); the name prefixes are missing: rename to `__Host-gt_session` and `__Secure-gt_oauth` (followups) |
| 3.3.2 | `SameSite` set per cookie's purpose | done | `SameSite=Lax` on both cookies (same tests as 3.3.1) |
| 3.3.3 | `__Host-` prefix unless shared with other hosts | owner decision O3 | see 3.3.1 |
| 3.3.4 | Cookies not meant for scripts are `HttpOnly` | done | `test_verify_signs_in_and_sets_cookie`; semgrep rule `gymtracker-session-cookie-flags` |
| 3.4.1 | HSTS on all responses | done | `Strict-Transport-Security: max-age=31536000` in `SECURITY_HEADERS` (Caddy, Task 20) |
| 3.4.2 | CORS `Access-Control-Allow-Origin` fixed or allow-listed | done | no CORS middleware: the API sends no CORS headers, so only its own origin can read answers |
| 3.4.3 | Strict Content-Security-Policy | done | `CONTENT_SECURITY_POLICY` in `test_headers.py` (no `unsafe-*`; `test_expected_caddy_headers_are_the_agreed_set`) |
| 3.4.4 | `X-Content-Type-Options: nosniff` everywhere | done | `SECURITY_HEADERS` (Caddy, Task 20) |
| 3.4.5 | Referrer policy | done | `Referrer-Policy: strict-origin-when-cross-origin` in `SECURITY_HEADERS` |
| 3.4.6 | CSP `frame-ancestors` | done | `frame-ancestors 'none'` (`test_expected_caddy_headers_are_the_agreed_set`) |
| 3.5.1 | Cross-origin requests to sensitive functions are refused without relying on preflight | done | CSRF token on every signed-in write (`test_post_without_csrf_rejected`); sign-in posts refused from other sites (`test_sign_in_posts_from_another_site_are_refused`) |
| 3.5.2 | No preflight bypass for sensitive functions | done | the CSRF checks above do not depend on preflight |
| 3.5.3 | Sensitive functions use POST/PUT/PATCH/DELETE | done | route inventory: every change to user data is a non-GET route (`test_route_inventory.py`). The export, which writes an audit entry, is a `POST` with the CSRF token since stage 2 (F-S3, `test_another_site_cannot_start_an_export`) |
| 3.5.4 | Separate applications on separate hostnames | done | GymTracker has its own hostname on the shared server (spec §16); `same-site` posts are refused (`test_sign_in_posts_from_another_site_are_refused[same-site-…]`) |
| 3.5.5 | postMessage origins checked | N/A | no postMessage |
| 3.7.1 | Only supported client technologies | done | React PWA, no plugins; dependencies scanned (`pnpm audit` in CI) |
| 3.7.2 | Redirects only to allow-listed hosts | done | redirects go to fixed paths (`/`, `/sign-in?error=…`) or to Google's authorization endpoint from discovery (`auth/routes.py`) |

## V4 API and Web Service

| # | Requirement (short) | Status | Evidence |
|---|---|---|---|
| 4.1.1 | Content-Type matches the body | done | JSON answers use `application/json` (FastAPI `JSONResponse`, `errors.py`); JSON has no charset parameter (RFC 8259) |
| 4.1.2 | Only user-facing endpoints redirect HTTP to HTTPS | done | edge site `deploy/edge-site/gymtracker.caddy`: on plain http, pages get a 308 to https and `/api/*` a 403 (checked with a local Caddy, Task 20 report) |
| 4.1.3 | Headers set by an intermediary cannot be overridden by clients | done | `X-Real-IP` trusted only from the proxy network (`test_forwarded_ip_ignored_from_untrusted_peer`); our Caddy overwrites `X-Real-IP` and `X-Forwarded-For` with `{client_ip}`, which believes forwarded addresses only from the edge Caddy (`trusted_proxies` = `EDGE_PROXY_IP`, `deploy/Caddyfile`, `remote-deploy.sh`, `test_writes_edge_proxy_ip_before_up`) |
| 4.2.1 | Message boundaries determined consistently | done | uvicorn behind Caddy; uvicorn rejects ambiguous `Content-Length`/`Transfer-Encoding`; bodies capped (`test_oversized_body_without_length_is_413`) |
| 4.3.1 | GraphQL query limits | N/A | no GraphQL |
| 4.3.2 | GraphQL introspection off in production | N/A | no GraphQL |
| 4.4.1–4.4.4 | WebSocket security | N/A | no WebSockets |

## V6 Authentication

| # | Requirement (short) | Status | Evidence |
|---|---|---|---|
| 6.1.1 | Rate limiting against brute force documented | done | ADR 0002; `ratelimit.py` |
| 6.1.2 | Context-specific password word list | N/A | no passwords |
| 6.1.3 | All authentication pathways documented with their controls | done | spec §5; this file; `PUBLIC_ROUTES` in `tests/security/test_route_inventory.py` |
| 6.2.1–6.2.12 | Password rules | N/A | no passwords are stored or accepted (spec §5) |
| 6.3.1 | Brute-force controls implemented as documented | done | `test_email_start_rate_limited`, `test_verify_limited_per_ip`, `test_google_routes_are_rate_limited`, `test_a_refusal_by_one_limit_is_not_counted_by_the_other` |
| 6.3.2 | No default accounts | done | no seeded users; the demo creates a fresh private account per visitor (`test_demo_creates_private_copy`) |
| 6.3.3 | MFA or a combination of single factors | owner decision O6 | stage 1 has one factor: the mailbox (link) or the Google account (which may itself use MFA). Decide at the stage 1 review whether to add a second factor for agent connections (stage 2) |
| 6.3.4 | No undocumented authentication pathways | done | `test_every_route_is_public_by_choice_or_needs_sign_in`, `test_authenticated_route_without_session_is_401` |
| 6.4.1 | Activation codes random and short-lived | done | 256-bit links (`auth/tokens.py`), 15 minutes (`test_link_expires_after_15_minutes`) |
| 6.4.2 | No password hints or secret questions | N/A | none exist |
| 6.4.3 | Secure password reset | N/A | no passwords; a new link is the only way in |
| 6.4.4 | Lost MFA factor re-proofing | N/A | no MFA |
| 6.5.1 | Out-of-band codes usable once | done | `test_link_is_single_use`, `test_one_link_spent_twice_at_once_signs_in_once` |
| 6.5.2 | Low-entropy lookup secrets hashed | done | only SHA-256 hashes of 256-bit tokens are stored (`auth/tokens.py`) |
| 6.5.3 | Secrets from a CSPRNG | done | `secrets.token_bytes` (`auth/tokens.py`) |
| 6.5.4 | At least 20 bits of entropy | done | 256 bits |
| 6.5.5 | Out-of-band requests expire within 10 minutes | owner decision O1 | links live 15 minutes (spec global constraint, `magic_link.LINK_LIFETIME`); ASVS 5.0 asks for 10. Owner decision at the stage 1 review |
| 6.6.1 | PSTN/SMS only as a fallback | N/A | no SMS |
| 6.6.2 | Out-of-band tokens bound to their request | done | a link signs in only the address it was issued for (`magic_link.spend_link`) |
| 6.6.3 | Out-of-band codes rate limited; 64 bits suggested | done | `test_verify_limited_per_ip`; tokens have 256 bits |
| 6.8.1 | Identity cannot be spoofed via another IdP | done | identities keyed by `(provider, subject)` (`auth/identities.py`); Google links an existing account only for a verified address (`test_google_unverified_email_rejected`); racing links refused (`test_linking_an_identity_that_belongs_to_someone_else_is_refused`) |
| 6.8.2 | Signatures on assertions always validated | done | Authlib checks the ID token's signature, issuer, audience, expiry, nonce (`test_google_wrong_audience_rejected`, `test_google_wrong_nonce_rejected`) |
| 6.8.3 | SAML assertions used once | N/A | no SAML |
| 6.8.4 | IdP authentication strength checked when required | N/A | no function requires a specific strength in stage 1 |

## V7 Session Management

| # | Requirement (short) | Status | Evidence |
|---|---|---|---|
| 7.1.1 | Inactivity and absolute lifetimes documented | done | 30 days after the last use, 90 days after the sign-in (spec §11 global constraints; `auth/sessions.py`) |
| 7.1.2 | Concurrent session policy documented | done | unlimited sessions per account (one per device); a new sign-in in the same browser ends that browser's previous session (`test_signing_in_again_ends_the_previous_session`) |
| 7.1.3 | Federated session behaviour documented | done | Google is used only to sign in; its session does not keep ours alive (spec §5) |
| 7.2.1 | Tokens verified by a trusted backend | done | `auth/deps.current_user` looks up the hashed token in the database |
| 7.2.2 | Dynamically generated tokens, not static keys | done | `new_token()` per session |
| 7.2.3 | Reference tokens unique and from a CSPRNG (128+ bits) | done | 256-bit `secrets.token_bytes` |
| 7.2.4 | New token on (re)authentication; current one terminated | done | `test_signing_in_twice_reuses_the_user` (new CSRF and cookie), `test_signing_in_again_ends_the_previous_session` |
| 7.3.1 | Inactivity timeout | done | a session unused for 30 days expires (`test_expired_session_is_401`) |
| 7.3.2 | Absolute maximum session lifetime | done | 90 days after the sign-in (`test_a_sign_in_ends_after_90_days_however_often_it_is_used`), owner decision O2, stage 2 Task 13 |
| 7.4.1 | Terminated sessions cannot be used | done | `test_old_cookie_is_dead_after_logout`, `test_expired_session_is_401` |
| 7.4.2 | All sessions end when the account is deleted | done | `test_delete_account_removes_everything` (sessions cascade); `test_deleted_account_cannot_sign_in` |
| 7.4.3 | Option to end other sessions after an auth factor change | N/A | factors (mailbox, Google account) are managed outside the app |
| 7.4.4 | Logout easy to reach | done | Settings → Sign out (`frontend/src/features/settings`) |
| 7.4.5 | Administrators can end sessions | owner decision O7 | no admin interface; the owner can delete rows in `auth_sessions`. Revisit with stage 2 agent connections |
| 7.5.1 | Re-authentication before changing auth attributes | N/A | no editable authentication attributes (email is the identity) |
| 7.5.2 | Users can view and end their active sessions | partly | the server ends all the other sign-ins of a person (`POST /auth/logout-others`, stage 2 Task 13); the button in Settings waits for its approved picture; there is no list. Agents have their own list and Disconnect |
| 7.6.1 | RP/IdP session lifetimes behave as documented | done | see 7.1.3 |
| 7.6.2 | New sessions need an explicit user action | done | opening the emailed link, pressing Google's consent, or "Try the demo"; sign-in posts from other sites are refused (`test_sign_in_posts_from_another_site_are_refused`) |

## V8 Authorization

| # | Requirement (short) | Status | Evidence |
|---|---|---|---|
| 8.1.1 | Function- and data-level rules documented | done | spec §11; `PUBLIC_ROUTES` and `CALLER_SCOPED_WRITES` in `tests/security/` |
| 8.1.2 | Field-level rules documented | done | input models forbid unknown fields (`extra="forbid"`); `user_id` is never client-supplied |
| 8.2.1 | Function-level access needs explicit permission | done | `test_every_route_is_public_by_choice_or_needs_sign_in`, `test_authenticated_route_without_session_is_401`; demo limits (`test_demo_cannot_export_or_withdraw_consent`) |
| 8.2.2 | Data-level access (IDOR) restricted | done | `tests/security/test_cross_user.py` (every route with an id, built from the route inventory, 404 and owner's data unchanged); row-level security (`test_rls.py`; shared library rows read-only for users, `test_seed.py`) |
| 8.2.3 | Field-level access restricted | done | output models list fields explicitly; listings show none of another user's data (`test_listings_show_only_the_callers_data`) |
| 8.3.1 | Enforced at a trusted service layer | done | in the API and again by PostgreSQL row-level security with `FORCE`, role without `BYPASSRLS` (`db/roles.sql`, `test_rls.py`) |
| 8.4.1 | Cross-tenant isolation | done | same as 8.2.2 and 8.3.1; identity tables reached only from allowed modules (`test_identity_tables_access.py`) |

## V12 Secure Communication

| # | Requirement (short) | Status | Evidence |
|---|---|---|---|
| 12.1.1 | Only TLS 1.2/1.3 | done | TLS ends at the shared edge Caddy, whose defaults allow TLS 1.2 and 1.3 only (`deploy/README.md`, security notes) |
| 12.1.2 | Recommended cipher suites only | done | Caddy's default cipher suites (forward-secret AEAD only) at the edge |
| 12.2.1 | TLS for all external HTTP, no fallback | done | the edge serves `<domain>` over HTTPS with HSTS (`SECURITY_HEADERS`, asserted by `smoke.sh --headers https://<domain>` after every deploy); plain http only redirects or refuses (4.1.2); cookies are `Secure` |
| 12.2.2 | Publicly trusted certificates | done | Caddy automatic HTTPS (ACME) at the edge; the deploy smoke test uses curl's certificate verification |
| 12.3.1 | TLS for all inbound and outbound connections | done | outbound: Google over HTTPS, SMTP with STARTTLS by default (`config.smtp_starttls`). Edge → web → API → Postgres run on private Docker networks of one host without TLS: accepted for stage 1 and recorded in `deploy/README.md` (security notes) |
| 12.3.2 | TLS clients validate certificates | done | httpx2 and aiosmtplib verify by default; nothing turns verification off (semgrep `p/python`) |
| 12.3.3 | TLS between internal HTTP services | done | as 12.3.1: same host, private Docker networks, accepted and recorded in `deploy/README.md` |
| 12.3.4 | Internal certificates trusted | N/A | no internal certificates |

## V13 Configuration

| # | Requirement (short) | Status | Evidence |
|---|---|---|---|
| 13.1.1 | All communication needs documented | done | `docs/architecture.md`, "Connections" (every connection, protocol and how it is authenticated) |
| 13.2.1 | Backend components authenticate to each other | done | API → Postgres with its own role and password (`config.database_url`) |
| 13.2.2 | Least privilege between components | done | `gymtracker_app` has no `BYPASSRLS`, owns nothing, and cannot change or delete audit entries (migration `0005_audit_log_append_only.py`, `test_audit.py`) |
| 13.2.3 | No default credentials | done | dev and CI use the throwaway password `dev` (`db/roles.sql`); production replaces it with generated passwords from `/opt/gymtracker/.env` on first start (`deploy/postgres-roles.sh`; checked in the Task 20 report: `dev` is refused) |
| 13.2.4 | Allow-list of external systems | done | the API calls only Google's fixed endpoints (`auth/google.py`) and the configured SMTP host |
| 13.2.5 | Server-side request allow-list | done | no user-supplied URLs are fetched |
| 13.3.1 | Secrets in a secrets manager, never in source | done | secrets live in `/opt/gymtracker/.env` (mode 600, `deploy` only) and in GitHub's encrypted `production` environment secrets, never in the repository (gitleaks on every change and weekly, `.gitleaks.toml`). Rationale for no separate vault: one server and one operator, so a vault would hold its own unlock secret on the same host and add a service to secure without reducing who can read the secrets; revisit if a second server or operator appears |
| 13.3.2 | Least-privilege access to secrets | done | `/opt/gymtracker/.env` is mode 600, owned by `deploy` (`deploy/README.md`, first setup); the backup key never leaves the owner's Mac (the server holds only the public key) |
| 13.4.1 | No source control metadata deployed | done | images built from a clean context: `.dockerignore` excludes `.git`, `.env*`, tests and local data; the web image holds only the built `dist/` |
| 13.4.2 | Debug modes off in production | done | FastAPI `debug` is never set; docs off (`test_docs_disabled_in_prod`) |
| 13.4.3 | No directory listings | done | `file_server` without `browse` (`deploy/Caddyfile`); `smoke.sh` asserts `/media/` is a 404 |
| 13.4.4 | HTTP TRACE not supported | done | no TRACE routes: the API answers 405 (`errors.py` `method_not_allowed`) |
| 13.4.5 | Docs and monitoring endpoints not exposed | done | `test_docs_disabled_in_prod`; `/api/v1/health` returns only `{"status": "ok"}` |

## V14 Data Protection

| # | Requirement (short) | Status | Evidence |
|---|---|---|---|
| 14.1.1 | Sensitive data identified and classified | done | spec §11 (health data: pain scores; personal: email, training data); privacy page (`frontend/src/features/privacy`) |
| 14.1.2 | Protection requirements per level | done | spec §11: separate consent, withdrawal deletes, never in logs |
| 14.2.1 | No sensitive data in URLs | done | the sign-in token travels in the URL fragment, never sent to a server (`test_start_sends_a_fragment_link_and_creates_no_user`); addresses and tokens are POSTed |
| 14.2.2 | Sensitive data not cached by server components | done | `Cache-Control: no-store` on every API answer the app produces, errors included (`test_api_no_store_header`, `test_signed_in_answers_are_not_stored`, `test_unexpected_error_uses_the_envelope_and_logs_type_and_route_only`) |
| 14.2.3 | No sensitive data to untrusted parties | done | no analytics or trackers; CSP `connect-src 'self'` |
| 14.2.4 | Controls on sensitive data (retention, logging, access) | done | consent required (`test_pain_without_consent_dropped`), withdrawal clears (`test_consent_withdraw_clears_pain`), export and deletion (`test_export_contains_only_own_data`, `test_delete_account_removes_everything`) |
| 14.3.1 | Client storage cleared when the session ends | done | sign-out, consent withdrawal and deletion clear the offline queue and caches (`frontend/src/offline`, Task 16 tests) |
| 14.3.2 | `Cache-Control: no-store` on sensitive answers | done | `test_api_no_store_header`; unexpected errors as in 14.2.2 |
| 14.3.3 | No sensitive data in browser storage | done (accepted) | offline logging keeps unsynced sets (pain scores included) in IndexedDB until they sync, and the last answers for Today and the prepared workouts (last session's highest pain, held for pain); cleared on sign-out, consent withdrawal and deletion (`frontend/src/offline/queue.test.ts`). Accepted for offline use (spec §9.3) and recorded as risk R7 in `docs/privacy/dpia.md` |

## V16 Security Logging and Error Handling

| # | Requirement (short) | Status | Evidence |
|---|---|---|---|
| 16.1.1 | Log inventory documented | done | `docs/architecture.md`, "Logs" |
| 16.2.1 | Log entries carry when, where, who, what | done | `audit_log` has `at`, `actor_user_id`, `action`, `target`, `meta` (`audit/models.py`) |
| 16.2.2 | Synchronised time, UTC | done | timestamps are `timestamptz` from the server clock in UTC (`clock.py`) |
| 16.2.3 | Logs go only to documented places | done | the places are listed in `docs/architecture.md`, "Logs"; each container's log has a fixed size (`test_every_container_log_has_a_size_limit`) |
| 16.2.4 | Logs readable by the log processor | done | plain stdout lines collected by Docker |
| 16.2.5 | Sensitive data logged per its protection level | done | `test_token_not_in_logs`, `test_sign_in_audited_without_token_or_email`, `test_nothing_about_the_caller_is_logged`; semgrep rule `gymtracker-no-secrets-or-health-in-logs` |
| 16.3.1 | All authentication operations logged, success and failure | done | sign-ins and sign-outs are audited (`test_logout_deletes_session_and_clears_cookie`); a failed one is a log line with its code (`test_a_failed_email_sign_in`) |
| 16.3.2 | Failed authorization attempts logged | done | cross-user 404s (`test_other_users_ids_are_not_found`) and CSRF refusals (`test_a_write_without_the_csrf_token`) |
| 16.3.3 | Security events and control bypass attempts logged | done | rate-limit and CSRF refusals (`test_refusals.py`) and identity conflicts (`test_google_identity_conflict_is_a_failed_sign_in`) |
| 16.3.4 | Unexpected errors and control failures logged | done | an unexpected error by its type and route pattern (`errors.UnexpectedErrors`); a failed sign-in email is logged by type only (`auth/routes.py`) |
| 16.4.1 | Log injection prevented | done | log calls use `%s` arguments and log no user-supplied text |
| 16.4.2 | Logs protected from change | done | audit log append-only for the API role (`test_app_role_cannot_change_entries`, `test_app_role_cannot_delete_entries`) |
| 16.4.3 | Logs sent to a separate system | owner decision O4 | encrypted nightly backups of the database (with `audit_log`) leave the server for the owner's Mac (`deploy/backup.sh`, `deploy/pull-backups.sh`); no separate log system in stage 1 |
| 16.5.1 | Generic message on unexpected errors | done | handled errors use one shape with stable codes, no stack traces (`test_api_error_uses_envelope`, `errors.py`); an unexpected one answers `internal_error` in the same shape (`errors.UnexpectedErrors`) |
| 16.5.2 | Secure operation when external resources fail | done | Google unreachable → sign-in page (`test_google_unreachable_at_start_is_a_failed_sign_in`, `test_google_malformed_token_response_is_a_failed_sign_in`); mail outage still 202 (`auth/routes.py`) |
| 16.5.3 | Fail securely, no fail-open | done | CSRF and session checks refuse on any doubt; a sync batch with an invalid item is rejected whole (`test_invalid_set_rejected_whole_request`) |

## Other chapters

The chapters not tabled above, walked for stage 1:

| Chapter | Stage 1 | Evidence or reason |
|---|---|---|
| V1 Encoding and sanitization | applies | SQL only through SQLAlchemy parameters (semgrep `gymtracker-no-formatted-sql`); React escapes output and `markdown.tsx` emits no HTML (3.2.2); the sign-in email escapes the link (`email/templates.py`); no shell, LDAP, XPath or template injection points |
| V5 File handling | N/A | no uploads; exercise pictures come from the pinned dataset through the seed and are served read-only without listings (13.4.3) |
| V9 Self-contained tokens | N/A | our tokens are opaque and looked up by hash; Google's ID token is validated by Authlib (6.8.2) |
| V10 OAuth and OIDC | applies (client only) | Google sign-in as a confidential client: `state` and `nonce` checked (`test_google_callback_without_start_rejected`, `test_google_wrong_nonce_rejected`), identity keyed by `sub` (6.8.1), issuer and audience checked (6.8.2); least scope: only `openid email` (F-S4, closed). The authorization server arrives in stage 2 (spec §9.8) and is reviewed then |
| V11 Cryptography | applies | `secrets` for every token, SHA-256 for stored token hashes, TLS at the edge, `age` (X25519, ChaCha20-Poly1305) for backups; the state cookie is signed with HMAC-SHA-256 (`test_google_state_cookie_is_signed_with_sha_256`) |
| V15 Secure coding and architecture | applies | dependencies pinned (`uv.lock`, `pnpm-lock.yaml`, image digests) and audited on every change and weekly (pip-audit, pnpm audit, Trivy); request models forbid unknown fields (mass assignment, 8.1.2); licences reviewed (`docs/licences.md`); F-S6, F-S9 |
| V17 WebRTC | N/A | none |

## Follow-ups in one place

All open items, with owners and target stages, are in
[`docs/superpowers/followups/2026-12-stage-1.md`](../superpowers/followups/2026-12-stage-1.md):
the owner decisions O1–O7 from the rows above, and the review findings F-P1, F-P2 and F-S1–F-S11.
