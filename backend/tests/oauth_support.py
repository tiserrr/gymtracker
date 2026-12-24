"""A stand-in for the web that agents' documents live on, for the tests of `oauth/`.

No test makes a real network request: names are resolved from a dictionary, and `FakeWeb` takes
the place of the network. It keeps what it was asked, so a test can say where a request went.
"""

import json
from collections.abc import AsyncIterator, Callable
from typing import Any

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
