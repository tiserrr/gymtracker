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

## Consequences

- The package brings nine others into the API's image (`docs/licences.md`), some only for the MCP server that follows.
- An update of `mcp` can change a hook. The tests in `backend/tests/oauth/` go through the library's real handlers, so they would show it.
- The new tables have no row-level security, because a token is read before its user is known. Only `oauth/` and `agents/` may touch them, and `test_identity_tables_access.py` enforces it.
- An agent that only accepts a redirect address of its own scheme (`some-app://`) cannot connect.
- A stranger with many networks can use up the limits over all callers, for as long as they keep going. Then nobody can connect an agent that is new here, or one that registers anew each time. Agents already connected keep working, and so do the workouts, which these limits protect.
- A redirect address with an unusual query (such as `?flag`) is refused, because the library would change it when it adds the code.
- One private attribute of `httpx2` is set, to put the limit on what is received under it. A test fails if an update breaks that.
- When an agent's document has run out and its site is down, the agent is unknown until the site is back.
