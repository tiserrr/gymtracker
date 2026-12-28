# 0009. The MCP server: our own door in front of the official library

Date: 2026-12-28
Status: Accepted

## Context

A connected agent calls tools at `/mcp` (spec §9.8). [ADR 0008](0008-authorization-server-library.md) settled how it gets a token. This is about what happens when it uses one: who gets in, how much it may ask, what is kept, and what the official `mcp` package (2.4.1) is trusted with.

The data is training history and, with consent, pain scores. The agent may be manipulated, and the address is open to the whole internet.

## Options considered

- **A. The library does all of it.** It has a hook for checking tokens (`TokenVerifier`), and compares the token's `resource` itself. But the hook gets the token and nothing else, so it cannot limit by address or log a refusal. The comparison ignores case and a last slash. And the library reads the clock itself, so a test could not move the time.
- **B. Our own protocol code.** Every line ours, but two revisions of a protocol that still changes.
- **C. A door of our own, then the library.** We check the token and the limits before the library sees the request. The library speaks the protocol, and makes the answer that tells an agent how to sign in.

## Decision

Option C.

| Part | Does |
|---|---|
| `mcp_server/auth.py` | The door: token, `resource`, limits. Keeps who is calling for the length of the request |
| `mcp_server/server.py` | Sets up the library, and the way in |
| `mcp_server/calls.py` | `tool_call`, the only way a tool reaches the database: permission, limit, `user_db`, errors, activity |
| `mcp_server/activity.py` | A line for each call that reaches a tool, for the person |

### Who gets in

- Only a token in the `Authorization` header counts. The session cookie is removed before the library sees the request, and a token in the address is ignored. So `/mcp` needs no CSRF token: a browser adds nothing to a request that would let it in.
- What does not look like a token of ours is refused without asking the database.
- The token is looked up for every request, in a short transaction of its own, and only once the whole request has arrived. Otherwise someone could open requests while they have access and finish them hours later. A request that has not arrived after 10 seconds gets 408.
- So access that is taken away is gone at the next request. A tool also checks its connection again and holds it until it is done. Disconnecting, and deleting the account, wait for that moment.
- `resource` must be our address exactly. The library's looser check runs as well.
- The library checks `Host` against our public address, against DNS rebinding. Any `Origin` is refused: agents are programs, and no web page has a reason to call. An assistant that calls from inside a web page therefore cannot connect. Whether any of the big ones sends an `Origin` is not documented, so the test with a real agent (stage 2, Task 11) has to show it.

### Without sessions or streams

Each request stands alone, and gets one JSON answer. The library can also hold a stream open for news (`subscriptions/listen`), which is switched off: it would outlive the token that opened it, and hold a connection to this small server. The price: an agent is not told when something changes. It reads again.

The library's session manager can start only once, so every start of the app builds a new server.

### Limits

| Limit | For | Past it |
|---|---|---|
| 120 tool calls a minute | One connection | The tool answers with an error that says how long to wait |
| 300 requests a minute | One connection. Everything it sends, listing tools too | 429 |
| 3 token lookups at once | Everyone together | They wait. Who waits more than 2 seconds gets 429 |
| 2 tool calls at once | One person, over all their agents | They wait. After 5 seconds the tool answers `busy` |
| 60 wrong tokens a minute | One network (IPv4 address or IPv6 /64) | Tokens from there are looked up one at a time, for all networks past it together. Who waits more than 2 seconds gets 429 |

None of them counts towards the person's own 600 requests a minute. The two "at once" protect the 15 database connections everyone shares: calls that change the same plan wait for each other, and each holds one.

The last one is not a refusal. Everyone who uses the same assistant can call from the same few addresses, so a stranger with an account there could otherwise cut off all the others with wrong tokens. One at a time, a flood costs one database connection, and those who share its address may have to try again. Requests without any token cost no lookup and are not limited.

### Permissions and errors

A tool that needs a permission the person did not give answers with an error that says so in words. The MCP specification suggests HTTP 403 with `insufficient_scope`, and that agents then ask for more access. We decided against it: that would send the person to the Connect page for something they had just switched off. The agent tells them, and they decide.

Errors of a tool say in short English what to do next. Anything unexpected is `internal_error`, and only its type is logged. Our own refusals before a tool runs (too large, too many) have the shape of JSON-RPC, without an id, because the request was not read.

### What is kept

`agent_activity` has a line per call that reaches a tool: which connection, which tool, when, whether it worked, an error code, and the plan revision or workout it made. Never what the agent sent or got.

- It is under row-level security, unlike the tables agents sign in with. By then we know whose call it is.
- It is written in a transaction of its own, so a call that failed has a line too. If the line cannot be written, the call still counts: an agent told that its change failed would make it again.
- 90 days, and at most the newest 20,000 lines for one person. Without the second, an agent at its limit could write 15 million in that time, on the disk the workouts are on. A call past the limit of 120 has no line, and neither has one that the library refuses first, for a wrong name or wrong arguments.
- Its only foreign key is to the connection, which goes with the account. One to the person as well would lock their row, and could deadlock with deleting the account.

## Consequences

- An update of `mcp` can change what we rely on: that it carries our record of the caller into the tasks it starts, that it answers 401, 403 and 421 as described, and what it logs. The tests in `backend/tests/mcp/` go through the real library over HTTP, and `test_every_logger_of_the_library` walks through all its loggers.
- All of the library's log lines are reduced to their type and place in the code. That hides some help when something breaks. It also logs tool names, arguments and headers, and those must not be kept.
- A tool makes its whole answer inside `tool_call`. The library checks the answer's type after the change is kept, so a mistake there would tell the agent of a failure that was none. Tests of the changing tools (Tasks 7 and 8) have to cover this.
- Tools must use `tool_call`. A tool that opened the database by itself would skip permission, limit and activity. `.semgrep.yml` lets only `auth.py` use a transaction without a user, and Task 6 adds the list of tools that a test compares.
- Waiting one at a time means that during a flood of wrong tokens, agents that share the flood's address may be asked to try again. Everyone else has a line of their own.
- The limits live in the memory of one process ([ADR 0002](0002-single-process-rate-limits.md)).
