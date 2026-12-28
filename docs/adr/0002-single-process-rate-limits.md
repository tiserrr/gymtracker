# 0002. In-memory rate limits in a single process

Date: 2026-12-10 (proposed in stage 1 Task 3), finalised 2026-12-11 (Task 21), updated 2026-12-28 (stage 2 Tasks 1 to 5)
Status: Accepted

## Context

Sign-in needs abuse limits: emailed links per address and per IP, link verification per IP,
Google sign-in (start and callback) per IP, and demo creation per IP (spec §11). A limit must be
cheap, easy to explain, and must not add a service to a one-person deployment.

## Options considered

- **A. In-memory sliding window in the API process.** A dictionary of recent hit times per
  key. No new infrastructure and no network call per request.
- **B. A table in PostgreSQL.** Survives restarts and works across processes, but adds a write
  to every limited request, including the ones being rejected.
- **C. Redis.** The usual choice for many workers, but a new container to run, secure and back
  up for a handful of counters.

## Decision

Option A (`ratelimit.RateLimiter`, one `RateLimits` set per app in `main.create_app`). The API
runs as exactly one uvicorn worker, so one process sees every request.

How stage 1 ships it:

- `deploy/api-entrypoint.sh` starts uvicorn with `--workers 1`, and `deploy/docker-compose.yml`
  runs one `api` container. Both are needed: a second worker or a second replica would each
  keep their own counters.
- The limits (all per 15 minutes unless noted): sign-in emails 5 per address and 20 per IP;
  link verification 20 per IP; Google start and callback together 30 per IP; demo creation 5
  per IP per hour. Tests: `test_email_start_rate_limited`, `test_verify_limited_per_ip`,
  `test_google_routes_are_rate_limited`, `test_demo_rate_limited`.
- Stage 2 adds limits on agents that register or name a document, for one caller and for all
  callers together, on requests for access, and on calls to the token endpoints. The numbers and reasons are in [ADR 0008](0008-authorization-server-library.md).
  Those on connected agents, and on wrong tokens, are in [ADR 0009](0009-mcp-server.md).
- The client IP is the direct peer, unless the peer is our own web container. Our Caddy
  overwrites both `X-Real-IP` and `X-Forwarded-For` with the address it believes, which comes
  from the edge Caddy only (`trusted_proxies` = `EDGE_PROXY_IP`, `deploy/Caddyfile`). In the API,
  `clientip.client_ip` reads `X-Real-IP` only when the direct peer is inside
  `GT_TRUSTED_PROXY_CIDR` (`172.30.77.0/24`, the app network); uvicorn's `--proxy-headers
  --forwarded-allow-ips` applies the same rule to `X-Forwarded-For` when it sets the peer
  address. A client cannot pick its own key by sending either header
  (`test_forwarded_ip_ignored_from_untrusted_peer`).

## Consequences

- Counts reset when the API restarts. An attacker could gain a few extra attempts after a
  deploy; the limits guard against floods and mail abuse, not against a determined attacker
  who can also restart the server.
- Running more than one worker (or replica) multiplies every limit by the worker count.
  `--workers 1` and a single `api` service are part of this decision, not a tuning choice.
- Memory is bounded: a key with no hits inside the window is dropped when it is next checked,
  and a sweep of all keys runs when more than 10,000 are tracked. The maintenance loop also
  sweeps every limiter about every 10 minutes, so no address outlives its window by more than
  15 minutes. A limiter must be a field of `RateLimits` to be swept; a test fails for one that
  is not (`test_every_limiter_belongs_to_rate_limits`).
- If the edge Caddy restarts with a new address, our Caddy stops believing its forwarded
  addresses until the next deploy writes the new one: every visitor then shares one key and
  limits bite sooner. Nothing can be spoofed. `deploy/README.md` says to re-run the last deploy.
- Signed-in routes share one limit per user, 600 requests a minute, counted once the session is
  known (`auth/deps.current_user`). It saves the work of a route, not the session lookup, and a
  write refused for its CSRF token is not counted. Signing out is never refused: the app forgets
  the user either way, and the session would live on unseen.
- A phone that reaches the limit keeps its unsent sets and tries again after `Retry-After`
  (`frontend/src/offline/sync.ts`), and opens from what it holds, as it does offline.

## When to change

Move to PostgreSQL (option B, same `hit(key)` interface) when a second worker or replica is
needed, or when limits must survive restarts, for example for the import
endpoints of later stages. Choose Redis only if the limited request volume makes a database
write per request a problem.
