"""Stand-ins for the tests of `oauth/`: the web that agents' documents live on, and an agent.

No test makes a real network request: names are resolved from a dictionary, and `FakeWeb` takes
the place of the network. It keeps what it was asked, so a test can say where a request went.
"""

import base64
import hashlib
import json
from collections.abc import AsyncIterator, Callable
from typing import Any
from urllib.parse import parse_qsl, urlsplit

import httpx2

DOCUMENT_URL = "https://agent.example/oauth/client.json"
PUBLIC_ADDRESS = "93.184.215.14"
REGISTER = "/api/v1/oauth/register"
CALLBACK = "https://agent.example/callback"


def document(**changes: Any) -> dict[str, Any]:
    """An invented agent's client metadata document."""
    return {
        "client_id": DOCUMENT_URL,
        "client_name": "Example Agent",
        "redirect_uris": [CALLBACK, "http://localhost/callback"],
        "token_endpoint_auth_method": "none",
    } | changes


def json_answer(
    body: object = None, *, status: int = 200, headers: dict[str, str] | None = None
) -> httpx2.Response:
    return httpx2.Response(
        status,
        content=json.dumps(document() if body is None else body).encode(),
        headers={"Content-Type": "application/json"} | (headers or {}),
    )


class FakeWeb(httpx2.AsyncBaseTransport):
    """Answers every request with `answer`, and resolves every name to `addresses`."""

    def __init__(self) -> None:
        self.answer: Callable[[], httpx2.Response] = json_answer
        self.addresses = [PUBLIC_ADDRESS]
        self.requests: list[httpx2.Request] = []
        self.resolved: list[str] = []

    async def handle_async_request(self, request: httpx2.Request) -> httpx2.Response:
        self.requests.append(request)
        answer = self.answer()
        if answer.is_closed:  # made with its whole body: give that as a stream, like a network
            stream = httpx2.ByteStream(answer.content)
            return httpx2.Response(answer.status_code, headers=answer.headers, stream=stream)
        return answer

    async def resolve_host(self, host: str) -> list[str]:
        self.resolved.append(host)
        return self.addresses


class Pieces(httpx2.AsyncByteStream):
    """A body that arrives in pieces; `sent` counts how many were asked for."""

    def __init__(self, pieces: Callable[[], AsyncIterator[bytes]]) -> None:
        self._pieces = pieces
        self.sent = 0

    async def __aiter__(self) -> AsyncIterator[bytes]:
        async for piece in self._pieces():
            self.sent += 1
            yield piece


ISSUER = "https://testserver"
RESOURCE = "https://testserver/mcp"
OAUTH = "/api/v1/oauth"
VERIFIER = "an-invented-verifier-of-more-than-43-characters"
CHALLENGE = (
    base64.urlsafe_b64encode(hashlib.sha256(VERIFIER.encode()).digest()).decode().rstrip("=")
)
STATE = "state-of-the-agent"


def query_of(address: str) -> dict[str, str]:
    """The query of an address, where no name may come twice."""
    pairs = parse_qsl(urlsplit(address).query, keep_blank_values=True)
    assert len(dict(pairs)) == len(pairs), address
    return dict(pairs)


class Agent:
    """A small agent that signs in as a real one does, over HTTP.

    `changes` replace what it sends; None leaves a field out.
    """

    def __init__(self, http: httpx2.AsyncClient, client_id: str) -> None:
        self.http, self.client_id = http, client_id

    async def authorize(self, **changes: str | None) -> httpx2.Response:
        """What the person's browser gets when the agent sends it to us."""
        return await self.http.get(
            f"{OAUTH}/authorize",
            params=_sent(
                {
                    "client_id": self.client_id,
                    "redirect_uri": CALLBACK,
                    "response_type": "code",
                    "code_challenge": CHALLENGE,
                    "code_challenge_method": "S256",
                    "resource": RESOURCE,
                    "state": STATE,
                },
                changes,
            ),
        )

    async def ask(self, **changes: str | None) -> str:
        """The id of a new request."""
        answer = await self.authorize(**changes)
        assert answer.status_code == 302, answer.text
        assert answer.headers["location"].startswith("/connect?request="), answer.headers
        return query_of(answer.headers["location"])["request"]

    async def approved(
        self, person: httpx2.AsyncClient, scopes: list[str] | None = None, **changes: str | None
    ) -> str:
        """The code the agent gets once `person` allowed it."""
        request_id = await self.ask(**changes)
        asked = await person.get(f"{OAUTH}/requests/{request_id}")
        assert asked.status_code == 200, asked.text
        answer = await decide(person, request_id, scopes or asked.json()["scopes"])
        assert answer.status_code == 200, answer.text
        return query_of(answer.json()["redirect_to"])["code"]

    async def exchange(self, code: str, **changes: str | None) -> httpx2.Response:
        return await self.token(
            changes,
            grant_type="authorization_code",
            code=code,
            redirect_uri=CALLBACK,
            code_verifier=VERIFIER,
        )

    async def refresh(self, token: str, **changes: str | None) -> httpx2.Response:
        return await self.token(changes, grant_type="refresh_token", refresh_token=token)

    async def token(self, changes: dict[str, str | None], **fields: str) -> httpx2.Response:
        usual = {"client_id": self.client_id, "resource": RESOURCE, **fields}
        return await self.http.post(f"{OAUTH}/token", data=_sent(usual, changes))

    async def revoke(self, token: str, **changes: str | None) -> httpx2.Response:
        usual = {"client_id": self.client_id, "token": token}
        return await self.http.post(f"{OAUTH}/revoke", data=_sent(usual, changes))

    async def connect(
        self, person: httpx2.AsyncClient, scopes: list[str] | None = None
    ) -> dict[str, Any]:
        """The first tokens of a new connection."""
        answer = await self.exchange(await self.approved(person, scopes))
        assert answer.status_code == 200, answer.text
        tokens: dict[str, Any] = answer.json()
        return tokens


def _sent(usual: dict[str, str], changes: dict[str, str | None]) -> dict[str, str]:
    return {name: value for name, value in (usual | changes).items() if value is not None}


async def registered_agent(http: httpx2.AsyncClient, *redirects: str) -> Agent:
    answer = await http.post(
        REGISTER,
        json={"client_name": "Example Agent", "redirect_uris": list(redirects or [CALLBACK])},
    )
    assert answer.status_code == 201, answer.text
    return Agent(http, answer.json()["client_id"])


async def decide(
    person: httpx2.AsyncClient, request_id: str, scopes: list[str], *, allow: bool = True
) -> httpx2.Response:
    return await person.post(
        f"{OAUTH}/requests/{request_id}/decision", json={"allow": allow, "scopes": scopes}
    )
