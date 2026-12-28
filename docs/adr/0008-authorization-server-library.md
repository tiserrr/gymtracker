# 0008. Agents sign in through the official `mcp` package, inside the API

Date: 2026-12-24
Status: Accepted (owner's decision)

## Context

A person lets their own AI agent in, over OAuth 2.1 as the MCP specification asks (spec §9.8). That needs an authorization server: agents identify themselves, the person approves, and the agent gets tokens. Mistakes here are security holes, and the owner must be able to explain every part. The API is a FastAPI service run by one person on one small server.

## Options considered

- **A. Write the protocol ourselves.** No new dependency, and every line is ours to explain. But the rules are many and easy to get subtly wrong (PKCE, code reuse, which errors may redirect), and they change with each revision of the specification.
- **B. Authlib,** which already does our Google sign-in. As a client, it supports Starlette. Its server side supports Flask and Django only, so we would write the FastAPI part ourselves.
- **C. A hosted identity provider.** The least code. But people's sign-ins would go through another company, it costs money or limits users, and support for agents that identify themselves with a document is new and uneven.
- **D. The handlers of the official `mcp` package** (`mcp.server.auth`). We need the package anyway for the MCP server. It is written for Starlette, on which FastAPI is built, and follows the specification.

## Decision

Option D, pinned to an exact version (2.4.1). The library checks requests, PKCE and clients, and writes the answers. We write the provider it calls (storage, rotation, revoking) and what it lacks. We use its handler classes behind our own routes, and never patch or copy its code.

| The library lacks | Ours, and the hook it goes through |
|---|---|
| Agents identified by a document (CIMD) | `AgentOAuthProvider.get_client` fetches and keeps it (`oauth/cimd.py`) |
| Any port on the person's own computer (RFC 8252 §7.3); dropping unknown scopes | `AgentClient.validate_redirect_uri` and `validate_scope`, in a subclass of its client record |
| Metadata that says "no secrets", CIMD and `iss` | We build its `OAuthMetadata` ourselves (`oauth/metadata.py`) |
| Public clients only: it makes a secret unless a client asks for none | `register_client` removes the secret before anything is stored or answered |
| `iss` on error redirects; a page for a wrong agent or address, where it answers JSON | The authorize route (`oauth/routes.py`). Nobody is ever sent to an address that is not registered |
| `resource` at the token endpoint, which it reads and does not check | The token route |
| Deciding whether a code or token may still be used, safely when two calls come at once | `oauth/grants.py`, under a lock on the connection |
| Quiet logs: it logs an unexpected error with message and traceback | `oauth/library_log.py` keeps only the exception's type |

Its `create_auth_routes` is not used: it fixes the addresses and offers client secrets.

### Fetching a document safely

Anyone can name any address as their id, and this server then makes the request. So the name is resolved first and refused if any of its addresses is not public. The connection goes to the address that was checked, while TLS still checks the certificate against the name. There are no redirects and no proxies. A fetch may take 5 seconds, 64 KiB of document, and 96 KiB of anything the other side sends: without the last, endless headers would keep the server's processor busy.

Naming documents must not turn this server into a way to send many requests:

| Limit | For |
|---|---|
| 3 fetches in 5 minutes | One document. One fetched well is kept at least 5 minutes, so only a failing one gets here |
| 10 in 15 minutes for one caller, 100 for all callers | Agents nobody has connected, also when their document was fetched before |
| 100 in 15 minutes in all | Connected agents |

Connected agents have a limit and name-lookup threads of their own. Otherwise strangers could use these up and cut off the agents people already use. "One caller" is an IPv4 address or an IPv6 /64 network.

### Registering

Agents without a document register themselves (DCR): 10 an hour for one caller, 300 stored for all. Each is a row on the disk the workouts are on. Only JSON is accepted, because a web page can make its visitors send plain text here, but not JSON. Clients nobody connected are removed after 24 hours.

### When an agent's site does not answer

A document is kept for at most a day, then fetched again. If that fails, `/authorize` refuses: nobody should let in an agent whose site cannot vouch for it. But `/token` and `/revoke` serve agents a person let in before, and an agent told `invalid_client` may drop a connection that works. So there the document we stored will do while the site is down (owner's decision, 2026-12-24).

That must not become a way around a refusal. What counts is whether the site answered:

| What happened | At `/token` and `/revoke` |
|---|---|
| No answer, an error of the site's own (5xx) or "too many requests" (429); or we have reached our own limit on asking | The stored document, unless it was refused before |
| Any other answer: gone (404, 410), moved, not a document, another agent's id, forbidden redirect addresses; or the name now leads to a private address | `invalid_client` |
| A new document that is good | It replaces the stored one, and counts from then on |

A refusal is written down (`oauth_clients.document_refused_at`) and holds until the site has a good document again. Without that, an agent whose own site has withdrawn it would be let in once more as soon as the site went down, or as soon as we reached our limit of three fetches in five minutes. The cost: a broken release of the agent's site, one that answers 404, disconnects it until that is fixed. There is no end to how long an outage may last: the person's approval still stands, and they can disconnect the agent at any time.

### Codes and tokens

- Random strings of 256 bits, stored only as SHA-256 hashes, and looked up on every call. So access that is taken away is gone at once, which signed tokens (JWT) could not do.
- A code or refresh token used a second time ends the whole sign-in it belongs to, also when two uses come at the same moment. An agent that refreshes twice at once therefore has to be connected again. We cannot tell it from a thief.
- A used code counts only with the right verifier (OAuth 2.1 §4.1.3). Otherwise whoever saw a code in passing could disconnect the agent.
- `resource` is required at `/authorize` and at `/token`, as the MCP specification asks of agents, and must be the exact address of our MCP server.
- `redirect_uri` is required at `/authorize`, though OAuth lets it be left out when only one is registered. Then there is one rule at `/token`: the same address again.
- 60 calls a minute to `/token` and `/revoke` for one agent *from one network*. An agent's id is public, so a limit for the agent alone would let a stranger lock out everyone who uses it.
- 120 refreshes an hour for one person, over all their agents. A spent refresh token is kept until it runs out, to notice a copy, so refreshing without a limit would fill the disk.
- The token endpoints read only the plain form OAuth uses. In a multipart form the sender chooses how the text is decoded, and some of Python's decoders take many seconds: one stranger could have stopped the server.
- 30 requests for access in 15 minutes from one network, and 1,000 in all. Each is a row on disk and needs no account.

## Consequences

- The package brings nine others into the API's image (`docs/licences.md`), some only for the MCP server ([ADR 0009](0009-mcp-server.md)).
- An update of `mcp` can change a hook. The tests in `backend/tests/oauth/` go through the library's real handlers, so they would show it.
- The new tables have no row-level security, because a token is read before its user is known. Only `oauth/` and `agents/` may touch them, and `test_identity_tables_access.py` enforces it.
- An agent that only accepts a redirect address of its own scheme (`some-app://`) cannot connect.
- A stranger with many networks can use up the limits over all callers, for as long as they keep going. Then nobody can connect an agent that is new here, or one that registers anew each time. Agents already connected keep working, and so do the workouts, which these limits protect.
- A redirect address with an unusual query (such as `?flag`) is refused, because the library would change it when it adds the code. So is one that already has a name our answer adds, such as `code` or `iss`.
- A wrong request goes back to the agent, as OAuth says, only if the agent's own site has a document for it. Anyone can register an agent, so for those that registered themselves we show a page of ours: otherwise a link to our site could lead to any other (RFC 9700 §4.11.2). The cost: such an agent is not told of its mistake, and waits until it gives up. A stranger who puts a document on a site of their own can still make such a link. Nothing but the error goes along.
- Used codes are forgotten a few minutes after they ran out. A copy that is tried later is refused, but ends nothing.
- One private attribute of `httpx2` is set, to put the limit on what is received under it. A test fails if an update breaks that.
- When an agent's document has run out and its site is down, nobody new can connect it until the site is back. Connections people already have keep working.
