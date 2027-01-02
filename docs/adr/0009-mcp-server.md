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

### What the tools that read answer

Seven tools, all with the permission to read history (`mcp_server/tools_read.py`). They call the services the screens use, so there is no second calculation. What they decide themselves:

- **A person's words are marked.** They arrive as `{"user_text": "..."}`, so an instruction hidden in a note can be told from our text. In a plan it works the other way round from a list of fields: every text is marked unless it is known to be ours, so a field added to plans later is marked from the first day. In a private exercise every field the person fills in counts, also equipment and muscles. So does an exercise slug the library does not know, because an import can bring any text there, and an id that is not a UUID. Marking alone stops nobody (spec §9.8): the tools that change something need a permission of their own, a reason, and leave a change the person can see and undo.
- **Pain needs the person's consent, read at each call.** Without it the scores are left out where the sets are loaded, before anything is worked out from them. A lift held back because of pain would tell as much as the score. Notes of sets and plans, and the reasons and body areas in a plan, are free text and go out, marked, whatever they say.
- **An answer stays under 100 KB.** The library sends each one twice, as data and as text, and writes other alphabets as escapes to newer agents, so the size is measured the same way. Lists end early and texts are shortened only when they must be, ids and slugs never. The answer then has `cut`, which says what is missing and how to read on.
- **What is missing, deleted or somebody else's gets the same error**, which says where to find the right name and never repeats what was sent.

- **Every plan the person has can be found and read** (owner's decision, 2026-12-29). `get_profile` lists them, and `get_plan` takes the id of any. Without one it gives the plan they follow. Both say which plan is the followed one, so that an agent does not take a draft for what the person trains. A plan the person deleted is gone for agents.

To make reading on possible, three optional arguments were added to those planned: `before` for workouts and for plan changes, and `workout_id` for a plan too long for one answer.

### What the tools that change a plan do

Six tools, all with the permission to edit plans (`mcp_server/tools_plan.py`): `create_plan`, `change_plan`, `swap_exercise`, `undo_plan_change`, `follow_plan` and `create_exercise`. They call the services of the app, so a change by an agent is a revision like any other, with the name the agent gave itself and a reason.

- **All or nothing.** The answer is made before the transaction ends. If anything in it fails, the change is not kept.
- **The version the agent read comes with every change** (`base_revision_id`). If the plan has moved on, nothing is done and the agent is told to read again. Undoing needs it too, although the app's undo does not: putting an earlier plan back takes away later changes, and an agent must not do that to one it has not seen.
- **A call sent twice does nothing more**, but for the case named at `follow_plan`. The version sees to that for changes. `create_plan` returns the plan that is there when the content is the same, whatever the ids, and does not make it the followed one: the person may have gone back to another since. `create_exercise` finds the exercise it made before. Agents do repeat calls when an answer gets lost. So the tools may call themselves idempotent.
- **Text comes in plain.** One that was read as `{"user_text": ...}` may be sent back as it is and means the same: an agent that copies part of a plan must not break it. A text that was shortened for the agent is refused when it is sent back, whichever plan it came from, because the rest of it would be lost. So is the outline of a workout, which has a mark for that.
- **Only exercises that exist.** The check looks at what is new in the plan. An exercise the person has deleted since may stay where it was, or the plan could no longer be changed.
- **Replacing the followed plan is a choice of its own** (`make_active`, off by default). The answer names the plan that was replaced, which is kept.
- **A plan that is there can become the followed one** (`follow_plan`, owner's decision, 2026-12-30). It makes no revision, so it takes no reason and no `base_revision_id`. It takes the plan the person followed when the agent looked instead (`instead_of`): if they follow another by now, nothing is done. One case is accepted: when they have gone back to the very plan the call names, the same call sent again switches once more. Agents repeat calls within seconds, and the person can go back. Each switch is in the security log. After 100 changes and switches in 24 hours an agent cannot switch any more. Today does not announce a switch, as it does a change: the notice there is made of revisions. The person sees the other plan, and a line on the Agents page, without the name of the plan.
- **Later changes of the same things stop an undo.** That is an answer and not an error: it lists them, and the person decides.
- **Bounds:** 500 operations and 150 KB in one change, 50 plans, 200 private exercises, and 100 changes in 24 hours for one person over all agents. Everything made here stays on the disk, and a revision holds the whole plan. In the app only the number of operations is limited, because a person works at the speed of a person. The size is checked before anything is worked out, because one process serves everybody.
- **One change at a time for each person.** The row of their settings is locked first, so what was counted stays true. The plan is locked after it, as in the app.

What a change did is worked out by comparing the plan before and after (`plans/describe.py`), not by reading the operations. Putting a whole plan back replaces every workout, and would otherwise read as if everything had changed. The lines are stored with the revision, as a key, slugs and figures, and worded when shown. Working them out for each reading would mean loading two whole plans for every line of the history.

### What the tool that logs a workout does

One tool, `log_workout`, with a permission of its own (`mcp_server/tools_log.py`). The person tells the agent what they did, and it becomes one finished workout, sent through the `sync` the phone uses. So there is one way to store a workout.

- **It can only add.** The ids are made on our side, so a workout that is there, finished or open on the phone, cannot be reached. The person corrects or deletes a logged workout in the app.
- **It says who logged it** (`logged_by`) **and that its times are made up** (`times_known`). Nobody timed the sets. They get moments a millisecond apart, only to keep their order, on the right day where the person is. A second workout told for that day comes after the first. The workout counts by its day everywhere: Today, Wall, records, Strength, achievements. The learned pace and the Time view leave it out. Its length is shown only when the person said it. The phone cannot send either field, and no later edit changes them.
- **The same workout is not logged twice.** The day has it already when a finished or open workout there, from an agent or the app, has the same name, is the same workout of the same plan, or shares an exercise. That is wide on purpose: a workout too many falsifies every figure, while a question costs a sentence. The agent asks, and calls again with `second_that_day`. Then only the very same is held back, the same name and the same sets, so that this call can be sent twice as well. Without that rule the tool could not call itself idempotent. It goes by what is there: once the person has corrected or deleted the workout in the app, the old call sent again would log it anew. Agents repeat calls within seconds, so we accept that.
- **What that cannot see:** a workout that is still only on a phone without a connection. When it arrives later, both are there, and the person deletes one.
- **Kilograms, as in every tool,** also for a person who uses pounds, with three decimals: 135 lb is 61.235 kg and shows as 135 again.
- **Pain only with consent**, decided by `sync` as for the phone. The answer says when it was left out.
- **Bounds:** those of the app for each set, 500 sets in a workout, and 50 workouts in 24 hours for one person over all agents.

### What the coach's tools do

Two tools (`mcp_server/tools_about.py`). `get_coaching_guide`, with the permission to read history, gives a text of ours on how to get to know a person before planning. It is a tool because every agent can call one, and it costs nothing until it is needed. `update_about_you`, with the permission to edit plans, saves what the person said to their About you page. `get_profile` gives those answers back, marked.

- **No `reason`:** the text speaks for itself.
- **Each answer comes with the version that was read**, so nothing newer is overwritten. All are saved, or none. The same text again changes nothing. One case is accepted: when the person clears an answer that was the first, and the call that wrote it is sent again after that, it is back.
- **Pain and limits needs its own consent.** Without it that answer is left out and the agent is told so.
- **Answers are never shortened,** because one that was cut and sent back would replace the whole. A profile that is too long loses names and then plans instead.
- **Bounds:** 500 characters an answer, and 50 changes in 24 hours for one person over all agents, because each has a line in the security log, which nothing deletes from.
- **Health stays out of plans because agents are asked to**, in the instructions, the guide and the descriptions of the arguments. We cannot check that by machine.

### What is kept

`agent_activity` has a line per call that reaches a tool: which connection, which tool, when, whether it worked, an error code, and the plan revision or workout it made. Never what the agent sent or got.

- It is under row-level security, unlike the tables agents sign in with. By then we know whose call it is.
- It is written in a transaction of its own, so a call that failed has a line too. If the line cannot be written, the call still counts: an agent told that its change failed would make it again.
- 90 days, and at most the newest 20,000 lines for one person. Without the second, an agent at its limit could write 15 million in that time, on the disk the workouts are on. A call past the limit of 120 has no line, and neither has one that the library refuses first, for a wrong name or wrong arguments.
- Its only foreign key is to the connection, which goes with the account. One to the person as well would lock their row, and could deadlock with deleting the account.

### What the person sees of it, and can take back

The Agents page (`agents/`) reads those lines.

- **Reading in a row is one line.** An agent looks many things up for one answer, and hundreds of "read your plan" would bury the one change. So calls that made nothing join while they come from the same connection, on the same day of the person, with no hour between them. Whatever was made stands alone. A refused permission is told for each tool, because that is a thing the person decides.
- **Permissions are only taken away here.** What is left is what the connection has *and* the person kept, worked out while the row is locked. Two tabs, or a token being renewed at the same time, cannot bring one back. To give more, the agent asks again on the Connect page.
- **A tool looks at the permissions again once it holds the connection.** The token was checked before the call waited. Without the second look, a call that waited for the person's change would still use what was just taken away. A call that already holds the row finishes first.
- **Both are in the security log**, with the connection's id only. Taking a permission away is ending a part of the access, and the log has whatever gives or ends access.
- **"Signed out" is not "disconnected".** An agent can end its own sign-in, or stay away until its token runs out. The connection and its permissions stay, and the page says that it is signed out. Only the person disconnects.
- **Midnights are worked out in Python.** PostgreSQL does not know every name of a time zone that Python and browsers do (`Europe/Kiev`), so no such name goes into a query.

## Consequences

- An update of `mcp` can change what we rely on: that it carries our record of the caller into the tasks it starts, that it answers 401, 403 and 421 as described, and what it logs. The tests in `backend/tests/mcp/` go through the real library over HTTP, and `test_every_logger_of_the_library` walks through all its loggers.
- All of the library's log lines are reduced to their type and place in the code. That hides some help when something breaks. It also logs tool names, arguments and headers, and those must not be kept.
- A tool makes its whole answer inside `tool_call`. The library checks the answer's type after the change is kept, so a mistake there would tell the agent of a failure that was none. `test_a_failure_while_answering_keeps_nothing` covers every tool that changes something.
- Tools must use `tool_call`. A tool that opened the database by itself would skip permission, limit and activity. `.semgrep.yml` lets only `auth.py` use a transaction without a user, and `tests/mcp/test_inventory.py` holds the closed list of tools.
- Waiting one at a time means that during a flood of wrong tokens, agents that share the flood's address may be asked to try again. Everyone else has a line of their own.
- The limits live in the memory of one process ([ADR 0002](0002-single-process-rate-limits.md)).
