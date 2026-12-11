# 0002. In-memory rate limits in a single process

Date: 2026-12-10
Status: accepted

## Context

Sign-in needs abuse limits: emailed links per address and per IP, link verification per IP,
Google sign-in (start and callback) per IP, and demo creation per IP (spec §11). A limit must be cheap, easy to explain, and must not add
a service to a one-person deployment.

## Options considered

- **A. In-memory sliding window in the API process.** A dictionary of recent hit times per
  key. No new infrastructure and no network call per request.
- **B. A table in PostgreSQL.** Survives restarts and works across processes, but adds a write
  to every limited request, including the ones being rejected.
- **C. Redis.** The usual choice for many workers, but a new container to run, secure and back
  up for a handful of counters.

## Decision

Option A (`ratelimit.RateLimiter`). The API runs as exactly one uvicorn worker, so one process
sees every request.

## Consequences

- Counts reset when the API restarts. An attacker could gain a few extra attempts after a
  deploy; the limits guard against floods and mail abuse, not against a determined attacker
  who can also restart the server.
- Running more than one worker (or replica) multiplies every limit by the worker count.
  Keep `--workers 1` (the deploy task must set it explicitly).
- Memory is bounded: a key with no hits inside the window is dropped, and a sweep runs when
  more than 10,000 keys are tracked.
- The client IP comes from `X-Real-IP` only when the direct peer is our own Caddy
  (`GT_TRUSTED_PROXY_CIDR`); otherwise the peer address is used.

## When to change

Move to PostgreSQL (option B, same `hit(key)` interface) when a second worker or replica is
needed, or when limits must survive restarts, for example for agent and import endpoints in
later stages. Choose Redis only if the limited request volume makes a database write per
request a problem.
