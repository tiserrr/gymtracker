"""Agents that identify themselves with the address of a document (CIMD).

Anyone can name an address, and this server then fetches it. So most of these tests are about
what it must not do: reach a private address, follow a redirect, wait, or read without end.
"""

import asyncio
import gzip
import logging
import socket
import ssl
import threading
from collections.abc import AsyncIterator, Iterable
from datetime import timedelta
from typing import Any
from uuid import UUID

import httpcore2
import httpx2
import pytest
from sqlalchemy import func, select
from starlette.requests import Request

from conftest import FakeClock, MakeUser
from gymtracker.config import Settings
from gymtracker.db.engine import system_db
from gymtracker.main import create_app
from gymtracker.oauth import cimd
from gymtracker.oauth.cimd import (
    MAX_DOCUMENT_BYTES,
    ClientDocuments,
    DocumentRefused,
    document_client,
    fetch_client_metadata,
)
from gymtracker.oauth.library_log import quiet_library_logs
from gymtracker.oauth.models import AgentConnection, OAuthClient
from gymtracker.oauth.provider import AgentOAuthProvider
from gymtracker.oauth.routes import oauth_provider
from gymtracker.ratelimit import RateLimiter, RateLimits
from oauth_support import (
    CALLBACK,
    DOCUMENT_URL,
    PUBLIC_ADDRESS,
    RESOURCE,
    FakeWeb,
    Pieces,
    document,
    json_answer,
)


@pytest.fixture
def web() -> FakeWeb:
    return FakeWeb()


async def fetch(web: FakeWeb, url: str = DOCUMENT_URL) -> cimd.ClientMetadata:
    async with document_client(web) as http:
        return await fetch_client_metadata(url, http=http, resolve_host=web.resolve_host)


async def refused(web: FakeWeb, url: str = DOCUMENT_URL) -> str:
    """The reason the document is refused for."""
    with pytest.raises(DocumentRefused) as caught:
        await fetch(web, url)
    return caught.value.reason


async def test_a_document_is_read(web: FakeWeb) -> None:
    client = await fetch(web)

    assert client.name == "Example Agent"
    assert client.redirect_uris == [CALLBACK, "http://localhost/callback"]


# --- where the request goes ---


@pytest.mark.parametrize(
    "address",
    [
        "127.0.0.1",
        "10.0.0.5",
        "172.30.77.2",
        "192.168.1.1",
        "100.64.0.1",  # shared (carrier NAT)
        "169.254.169.254",  # a cloud provider's metadata service
        "0.0.0.0",
        "224.0.0.1",
        "239.1.1.1",
        "224.0.1.1",  # multicast, and "global" to Python
        "240.0.0.1",
        "255.255.255.255",
        "198.18.0.1",
        "::",
        "::1",
        "fd00::1",
        "fe80::1",
        "fe80::1%eth0",
        "ff02::1",
        "ff0e::1",
        "2001:db8::1",
        "::ffff:10.0.0.5",  # IPv4 inside IPv6: mapped
        "::ffff:93.184.215.14",
        "::10.0.0.5",  # compatible
        "64:ff9b::a00:5",  # NAT64
        "64:ff9b:1::a00:5",
        "2002:a00:5::1",  # 6to4
        "2001:0:a00:5::1",  # Teredo
        "not an address",
    ],
)
async def test_an_address_that_is_not_public_is_never_connected_to(
    web: FakeWeb, address: str
) -> None:
    # Also when the name has a public address too: one hidden behind it is a trap.
    for addresses in ([address], [PUBLIC_ADDRESS, address]):
        web.addresses = addresses
        assert await refused(web) == "not_public"
    assert web.requests == []


async def test_a_name_with_no_address(web: FakeWeb) -> None:
    web.addresses = []

    assert await refused(web) == "not_public"


@pytest.mark.parametrize(
    "url",
    [
        "http://agent.example/client.json",
        "ftp://agent.example/client.json",
        "https://user:pass@agent.example/client.json",
        "https://user@agent.example/client.json",
        "https://agent.example:8443/client.json",
        "https://agent.example:22/client.json",
        "https://agent.example:443/client.json",
        "https://@agent.example/client.json",
        "https://Agent.example/client.json",
        "https://agent.example?client.json",
        "https://[2606:2800::1]/client.json",
        "https://agent.example",
        "https://agent.example/",
        "https://agent.example/client.json#part",
        "https://agent.example/client.json#",
        "https:///client.json",
        "https://agent.example\\@10.0.0.5/client.json",
        "https://agent.example/client json",
        "https://agent.example/client.json\n",
        "https://agént.example/client.json",
        "https://[::1/client.json",
        "https://agent.example/" + "a" * 1000,
        "",
    ],
)
async def test_an_address_we_do_not_even_look_up(web: FakeWeb, url: str) -> None:
    assert await refused(web, url) == "bad_address"
    assert web.resolved == []


async def test_the_address_that_was_checked_is_the_one_connected_to(web: FakeWeb) -> None:
    """If the name were looked up again to connect, a second answer could be a private address."""
    await fetch(web)

    assert web.resolved == ["agent.example"]
    [request] = web.requests
    assert str(request.url) == f"https://{PUBLIC_ADDRESS}/oauth/client.json"
    assert request.headers["host"] == "agent.example"


async def test_an_ipv6_address(web: FakeWeb) -> None:
    web.addresses = ["2606:2800:21f:cb07:6820:80da:af6b:8b2c"]

    await fetch(web)

    assert web.requests[0].url.host == "2606:2800:21f:cb07:6820:80da:af6b:8b2c"


async def test_ipv4_is_preferred(web: FakeWeb) -> None:
    """The server's own network may have no IPv6 at all."""
    web.addresses = ["2606:2800:21f:cb07:6820:80da:af6b:8b2c", PUBLIC_ADDRESS]

    await fetch(web)

    assert web.requests[0].url.host == PUBLIC_ADDRESS


class RecordingNetwork(httpcore2.AsyncNetworkBackend):
    """The lowest layer under the real HTTP client: what is connected to, and TLS on it."""

    def __init__(self) -> None:
        self.connected: list[tuple[str, int]] = []
        self.tls: list[tuple[str | None, ssl.SSLContext]] = []

    async def connect_tcp(
        self,
        host: str,
        port: int,
        timeout: float | None = None,
        local_address: str | None = None,
        socket_options: Iterable[Any] | None = None,
    ) -> httpcore2.AsyncNetworkStream:
        self.connected.append((host, port))
        return RecordingStream(self)


class RecordingStream(httpcore2.AsyncNetworkStream):
    def __init__(self, network: RecordingNetwork) -> None:
        self._network = network

    async def start_tls(
        self,
        ssl_context: ssl.SSLContext,
        server_hostname: str | None = None,
        timeout: float | None = None,
    ) -> httpcore2.AsyncNetworkStream:
        self._network.tls.append((server_hostname, ssl_context))
        raise httpcore2.ConnectError("far enough")

    async def aclose(self) -> None:
        pass


async def test_tls_still_verifies_the_name_and_no_proxy_is_used(
    web: FakeWeb, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Through the real HTTP client: only the network under it is replaced."""
    for name in ("HTTPS_PROXY", "ALL_PROXY", "https_proxy", "all_proxy"):
        monkeypatch.setenv(name, "http://10.0.0.5:3128")
    network = RecordingNetwork()
    async with document_client() as http:
        assert http._mounts == {}  # where httpx keeps the proxies of the environment
        pool = http._transport._pool  # type: ignore[attr-defined]
        pool._network_backend = network
        with pytest.raises(DocumentRefused):
            await fetch_client_metadata(DOCUMENT_URL, http=http, resolve_host=web.resolve_host)

    assert network.connected == [(PUBLIC_ADDRESS, 443)]
    [(server_name, context)] = network.tls
    assert server_name == "agent.example"
    assert context.check_hostname
    assert context.verify_mode is ssl.CERT_REQUIRED


async def test_resolving_a_name(monkeypatch: pytest.MonkeyPatch) -> None:
    asked = []

    def getaddrinfo(host: str, port: int, **kwargs: Any) -> list[Any]:
        asked.append((host, port, kwargs))
        stream = socket.SOCK_STREAM
        return [
            (socket.AF_INET6, stream, 6, "", ("2606:2800::1", 443, 0, 0)),
            (socket.AF_INET, stream, 6, "", ("93.184.215.14", 443)),
        ]

    monkeypatch.setattr(socket, "getaddrinfo", getaddrinfo)

    assert await cimd.system_resolver()("agent.example") == ["2606:2800::1", "93.184.215.14"]
    assert asked == [("agent.example", 443, {"type": socket.SOCK_STREAM})]


async def test_a_name_that_tls_cannot_check(web: FakeWeb) -> None:
    def fail() -> httpx2.Response:
        raise ValueError("server_hostname cannot be an empty string or start with a leading dot.")

    web.answer = fail

    assert await refused(web, "https://.agent.example/client.json") == "unreachable"


async def test_strangers_slow_names_do_not_hold_up_connected_agents(
    web: FakeWeb, limits: RateLimits, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Looking up a name cannot be stopped, so slow ones keep their threads for a while."""
    release = threading.Event()

    def getaddrinfo(host: str, port: int, **_: Any) -> list[Any]:
        if host == "slow.example":
            release.wait(5)
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (PUBLIC_ADDRESS, 443))]

    monkeypatch.setattr(socket, "getaddrinfo", getaddrinfo)
    monkeypatch.setattr(cimd, "FETCH_TIMEOUT_S", 0.3)
    documents = ClientDocuments(limits, transport=web)
    try:
        slow = [
            documents.fetch(f"https://slow.example/{n}", caller="x", connected=False)
            for n in range(8)
        ]
        found = await asyncio.gather(*slow, return_exceptions=True)
        assert [str(each) for each in found] == ["unreachable"] * 8

        await documents.fetch(DOCUMENT_URL, caller="x", connected=True)
        # Nor the names everything else looks up, such as the database's.
        async with asyncio.timeout(0.3):
            await asyncio.get_running_loop().run_in_executor(None, lambda: None)
    finally:
        release.set()


async def test_a_name_that_does_not_resolve(web: FakeWeb) -> None:
    async def nowhere(host: str) -> list[str]:
        raise socket.gaierror("no such name")

    async with document_client(web) as http:
        with pytest.raises(DocumentRefused) as caught:
            await fetch_client_metadata(DOCUMENT_URL, http=http, resolve_host=nowhere)
    assert caught.value.reason == "unreachable"


# --- what comes back ---


@pytest.mark.parametrize("status", [301, 302, 303, 307, 308])
async def test_a_redirect_is_not_followed(web: FakeWeb, status: int) -> None:
    web.answer = lambda: json_answer(status=status, headers={"Location": "https://10.0.0.5/x"})

    assert await refused(web) == "bad_status"
    assert len(web.requests) == 1


@pytest.mark.parametrize("status", [201, 204, 403, 404, 410, 429, 500, 503])
async def test_any_status_but_200(web: FakeWeb, status: int) -> None:
    """A site in trouble is told apart: it says nothing about the agent."""
    web.answer = lambda: json_answer(status=status)

    assert await refused(web) == ("site_down" if status in (429, 500, 503) else "bad_status")


async def test_a_document_of_64_kib_is_read_and_one_byte_more_is_not(web: FakeWeb) -> None:
    def padded(size: int) -> httpx2.Response:
        body = json_answer().content
        return httpx2.Response(
            200,
            content=body + b" " * (size - len(body)),
            headers={"Content-Type": "application/json"},
        )

    assert MAX_DOCUMENT_BYTES == 64 * 1024
    web.answer = lambda: padded(MAX_DOCUMENT_BYTES)
    await fetch(web)
    web.answer = lambda: padded(MAX_DOCUMENT_BYTES + 1)
    assert await refused(web) == "too_big"


async def test_reading_stops_at_the_limit(web: FakeWeb) -> None:
    async def endless() -> AsyncIterator[bytes]:
        while True:
            yield b" " * 1024

    body = Pieces(endless)
    web.answer = lambda: httpx2.Response(
        200, stream=body, headers={"Content-Type": "application/json"}
    )

    assert await refused(web) == "too_big"
    assert body.sent == 65


class EndlessHeaders(httpcore2.AsyncNetworkStream):
    """A server that never gets to its answer: "wait, more is coming", again and again."""

    def __init__(self) -> None:
        self.sent = 0

    async def start_tls(self, *_: Any, **__: Any) -> httpcore2.AsyncNetworkStream:
        return self

    async def write(self, buffer: bytes, timeout: float | None = None) -> None:
        pass

    async def read(self, max_bytes: int, timeout: float | None = None) -> bytes:
        await asyncio.sleep(0)
        self.sent += 8 * 1024
        assert self.sent < 10_000_000, "read without end"
        return b"HTTP/1.1 103 Please wait...\r\n\r\n" * 256 if max_bytes else b""

    async def aclose(self) -> None:
        pass


async def test_what_comes_before_the_document_is_limited_too(
    web: FakeWeb, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Reading headers keeps the one processor busy, which everyone's workouts wait for."""
    stream = EndlessHeaders()

    async def connect(*_: Any, **__: Any) -> httpcore2.AsyncNetworkStream:
        return stream

    monkeypatch.setattr(httpcore2.AnyIOBackend, "connect_tcp", connect)
    async with document_client() as http:
        with pytest.raises(DocumentRefused) as caught:
            await fetch_client_metadata(DOCUMENT_URL, http=http, resolve_host=web.resolve_host)

    assert caught.value.reason == "too_big"
    assert stream.sent <= 128 * 1024


async def test_a_compressed_answer_is_refused(web: FakeWeb) -> None:
    """A few kilobytes can unpack to gigabytes, so we ask for none and accept none."""
    web.answer = lambda: httpx2.Response(
        200,
        stream=httpx2.ByteStream(gzip.compress(json_answer().content)),
        headers={"Content-Type": "application/json", "Content-Encoding": "gzip"},
    )

    assert await refused(web) == "bad_type"
    assert web.requests[0].headers["accept-encoding"] == "identity"


async def test_a_slow_document_is_given_up_in_all(
    web: FakeWeb, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Each piece comes in good time; only the total is too long."""

    async def dripping() -> AsyncIterator[bytes]:
        while True:
            await asyncio.sleep(0.02)
            yield b" "

    assert cimd.FETCH_TIMEOUT_S == 5
    monkeypatch.setattr(cimd, "FETCH_TIMEOUT_S", 0.1)
    web.answer = lambda: httpx2.Response(
        200, stream=Pieces(dripping), headers={"Content-Type": "application/json"}
    )

    async with asyncio.timeout(2):
        assert await refused(web) == "unreachable"


async def test_a_slow_name_server_counts_too(web: FakeWeb, monkeypatch: pytest.MonkeyPatch) -> None:
    async def hanging(host: str) -> list[str]:
        await asyncio.Event().wait()
        return []

    monkeypatch.setattr(cimd, "FETCH_TIMEOUT_S", 0.05)
    async with asyncio.timeout(2), document_client(web) as http:
        with pytest.raises(DocumentRefused):
            await fetch_client_metadata(DOCUMENT_URL, http=http, resolve_host=hanging)


@pytest.mark.parametrize("error", [httpx2.ConnectError("x"), httpx2.ReadTimeout("x"), OSError()])
async def test_a_connection_that_fails(web: FakeWeb, error: Exception) -> None:
    def fail() -> httpx2.Response:
        raise error

    web.answer = fail

    assert await refused(web) == "unreachable"


async def test_only_json_is_read(web: FakeWeb) -> None:
    web.answer = lambda: json_answer(headers={"Content-Type": "text/html"})
    assert await refused(web) == "bad_type"

    web.answer = lambda: json_answer(headers={"Content-Type": "application/cimd+json; charset=x"})
    await fetch(web)


@pytest.mark.parametrize(
    "body",
    [
        b"",
        b"not json",
        b"[]",
        b"[" * 60_000,
        b"\xff\xfe",
        b'{"client_name": "No id"}',
        b'{"client_id": 5}',
    ],
)
async def test_what_is_not_a_document(web: FakeWeb, body: bytes) -> None:
    web.answer = lambda: httpx2.Response(
        200, content=body, headers={"Content-Type": "application/json"}
    )

    assert await refused(web) == "bad_document"


@pytest.mark.parametrize(
    "client_id",
    [
        "https://other.example/oauth/client.json",
        DOCUMENT_URL + "/",
        DOCUMENT_URL.upper(),
        "https://agent.example/oauth/../oauth/client.json",
    ],
)
async def test_a_document_that_names_another_client(web: FakeWeb, client_id: str) -> None:
    web.answer = lambda: json_answer(document(client_id=client_id))

    assert await refused(web) == "wrong_client_id"


@pytest.mark.parametrize("redirects", [[], None, ["http://agent.example/x"], ["https://*.x/y"]])
async def test_the_redirect_rules_hold(web: FakeWeb, redirects: object) -> None:
    web.answer = lambda: json_answer(document(redirect_uris=redirects))

    assert await refused(web) == "bad_redirects"


@pytest.mark.parametrize(
    ("name", "kept"),
    [
        ("  Example\nAgent\x00 ", "ExampleAgent"),
        ("Agent\u202egnp.exe", "Agentgnp.exe"),  # turns the reading direction around
        ("\u3164\u2800\u115f\u1160\uffa0\u034f\u17b4\ufe0f\U000e0100", None),  # looks like nothing
        ("a" * 500, "a" * 100),
        ("\n", None),
        (" YOU ", None),  # "You changed Friday" is the person's own change
        ("Your helper", "Your helper"),
        (None, None),
    ],
)
async def test_a_name_is_cleaned(web: FakeWeb, name: str | None, kept: str | None) -> None:
    web.answer = lambda: json_answer(document(client_name=name))

    assert (await fetch(web)).name == kept


@pytest.mark.parametrize(
    ("cache_control", "minutes"),
    [
        (None, 60),
        ("public", 60),
        ("max-age=1200", 20),
        ("public, Max-Age=1200, must-revalidate", 20),
        ("max-age=0", 5),
        ("max-age=99999999", 24 * 60),
        ("max-age=" + "9" * 5000, 60),
        ("max-age=-5", 60),
        ("max-age=soon", 60),
        ("s-maxage=1200", 60),
        ("no-store", 5),
        ("no-cache, max-age=1200", 5),
    ],
)
async def test_how_long_it_is_kept(web: FakeWeb, cache_control: str | None, minutes: int) -> None:
    headers = {"Cache-Control": cache_control} if cache_control else {}
    web.answer = lambda: json_answer(headers=headers)

    assert (await fetch(web)).keep_for == timedelta(minutes=minutes)


# --- through the provider: kept, and limited ---


@pytest.fixture
def limits() -> RateLimits:
    return RateLimits()


@pytest.fixture
def documents(web: FakeWeb, limits: RateLimits) -> ClientDocuments:
    return ClientDocuments(limits, transport=web, resolve_host=web.resolve_host)


class Ask:
    """Asks the provider for a client, as the library's handlers do."""

    def __init__(self, documents: ClientDocuments, clock: FakeClock) -> None:
        self._documents, self._clock = documents, clock

    async def __call__(self, client_id: str = DOCUMENT_URL, caller: str = "203.0.113.9") -> Any:
        provider = AgentOAuthProvider(
            self._documents, RateLimits(), self._clock(), caller, resource=RESOURCE
        )
        return await provider.get_client(client_id)


@pytest.fixture
def ask(documents: ClientDocuments, clock: FakeClock) -> Ask:
    return Ask(documents, clock)


async def stored_clients() -> int:
    async with system_db() as db:
        return await db.scalar(select(func.count()).select_from(OAuthClient)) or 0


async def test_a_document_is_fetched_once_within_its_time(
    web: FakeWeb, ask: Ask, clock: FakeClock
) -> None:
    first = await ask()
    clock.advance(minutes=59)
    second = await ask()

    assert len(web.requests) == 1
    for client in (first, second):
        assert client.client_id == DOCUMENT_URL
        assert client.client_name == "Example Agent"
        assert client.token_endpoint_auth_method == "none"
        assert client.client_secret is None
        assert [str(uri) for uri in client.redirect_uris] == [
            CALLBACK,
            "http://localhost/callback",
        ]


async def test_after_its_time_the_new_document_counts(
    web: FakeWeb, ask: Ask, clock: FakeClock
) -> None:
    await ask()
    web.answer = lambda: json_answer(
        document(client_name="Renamed", redirect_uris=["https://agent.example/new"])
    )
    clock.advance(minutes=61)

    client = await ask()

    assert client.client_name == "Renamed"
    assert [str(uri) for uri in client.redirect_uris] == ["https://agent.example/new"]
    assert await stored_clients() == 1


async def test_a_document_that_went_bad_is_no_longer_believed(
    web: FakeWeb, ask: Ask, clock: FakeClock
) -> None:
    await ask()
    web.answer = lambda: json_answer(status=404)
    clock.advance(minutes=61)

    assert await ask() is None


async def test_many_at_once_fetch_it_once(web: FakeWeb, ask: Ask) -> None:
    clients = await asyncio.gather(*(ask() for _ in range(10)))

    assert all(client is not None for client in clients)
    assert len(web.requests) == 1


async def test_a_refused_document_is_not_stored(web: FakeWeb, ask: Ask) -> None:
    web.answer = lambda: json_answer(document(client_id="https://other.example/x"))

    assert await ask() is None
    assert await stored_clients() == 0


@pytest.mark.parametrize(
    "client_id",
    ["unknown", "", "\x00", "https://\x00", "http://agent.example/x", "a" * 5000, "\ud800"],
)
async def test_an_id_that_is_neither_known_nor_an_address(
    web: FakeWeb, ask: Ask, client_id: str
) -> None:
    assert await ask(client_id) is None
    assert web.resolved == []


async def test_one_address_that_fails_is_tried_three_times_in_five_minutes(
    web: FakeWeb, ask: Ask, limits: RateLimits
) -> None:
    web.answer = lambda: json_answer(status=500)

    for n in range(10):  # from ten callers, so only the limit per document can stop it
        assert await ask(caller=f"203.0.113.{n}") is None

    assert len(web.requests) == 3
    assert limits.client_document_each.retry_after(DOCUMENT_URL) <= 5 * 60


async def test_a_caller_can_name_ten_new_documents_in_fifteen_minutes(
    web: FakeWeb, ask: Ask, limits: RateLimits
) -> None:
    for n in range(12):
        await ask(f"https://agent.example/{n}")

    assert len(web.requests) == 10
    assert limits.new_client_document_per_ip.retry_after("203.0.113.9") <= 15 * 60
    await ask("https://agent.example/other", caller="203.0.113.10")
    assert len(web.requests) == 11


async def test_new_documents_have_a_limit_over_all_callers(
    web: FakeWeb, ask: Ask, limits: RateLimits
) -> None:
    assert [limits.new_client_document_total.hit("all") for _ in range(101)][-2:] == [True, False]

    assert await ask() is None
    assert web.resolved == []


async def connect(user_id: UUID, client_id: str = DOCUMENT_URL, **changes: Any) -> None:
    async with system_db() as db:
        agent = await db.scalar(select(OAuthClient.id).where(OAuthClient.client_id == client_id))
        db.add(
            AgentConnection(
                user_id=user_id, oauth_client_id=agent, scopes=["history:read"], **changes
            )
        )


async def test_a_connected_agent_is_not_shut_out_by_strangers(
    web: FakeWeb, ask: Ask, clock: FakeClock, limits: RateLimits, make_user: MakeUser
) -> None:
    """Otherwise anyone could use up the limits and cut off the agents people already use."""
    await ask()
    await connect((await make_user()).id)
    limits.new_client_document_total = RateLimiter(0, 60)
    limits.new_client_document_per_ip = RateLimiter(0, 60)
    clock.advance(minutes=61)

    assert await ask() is not None


@pytest.mark.parametrize("disconnected", [False, True])
async def test_a_document_seen_before_is_still_a_strangers(
    web: FakeWeb,
    ask: Ask,
    clock: FakeClock,
    limits: RateLimits,
    make_user: MakeUser,
    disconnected: bool,
) -> None:
    """Anyone can have a document stored. If that lifted the limits, a stranger could collect
    hundreds and then have them all fetched at once."""
    await ask()
    if disconnected:
        await connect((await make_user()).id, revoked_at=clock())
    limits.new_client_document_per_ip = RateLimiter(0, 60)
    clock.advance(minutes=61)

    assert await ask() is None
    assert len(web.requests) == 1


async def test_a_connected_agent_that_fails_is_limited_too(
    web: FakeWeb, ask: Ask, clock: FakeClock, limits: RateLimits, make_user: MakeUser
) -> None:
    """Someone with an account can connect an agent of their own."""
    await ask()
    await connect((await make_user()).id)
    limits.client_document_each = RateLimiter(3, 60)
    web.answer = lambda: json_answer(status=500)
    clock.advance(minutes=61)

    assert [await ask() for _ in range(5)] == [None] * 5
    assert len(web.requests) == 1 + 3
    limits.client_document_each = RateLimiter(3, 60)
    assert [limits.connected_client_document_total.hit("all") for _ in range(98)][-2:] == [
        True,
        False,
    ]
    await ask()
    assert len(web.requests) == 1 + 3


async def test_our_own_address_is_not_asked(web: FakeWeb, limits: RateLimits) -> None:
    """The server would call itself, with an id that makes it call itself again."""
    documents = ClientDocuments(limits, own_host="agent.example", transport=web)

    with pytest.raises(DocumentRefused, match="bad_address"):
        await documents.fetch(DOCUMENT_URL, caller="x", connected=False)
    assert web.requests == []


async def test_the_app_counts_each_caller(
    web: FakeWeb, settings: Settings, clock: FakeClock
) -> None:
    """As the routes get their provider."""
    app = create_app(
        settings.model_copy(update={"agents_enabled": True}),
        now=clock,
        document_transport=web,
        resolve_document_host=web.resolve_host,
        maintenance_interval_s=None,
    )
    app.state.rate_limits.new_client_document_per_ip = RateLimiter(1, 60)

    async def name_document(number: int, address: str) -> Any:
        scope = {"type": "http", "app": app, "headers": [], "client": (address, 50000)}
        provider = oauth_provider(Request(scope), clock(), app.state.rate_limits)
        return await provider.get_client(f"https://agent.example/{number}")

    for number, address in enumerate(["203.0.113.9", "203.0.113.9", "203.0.113.10"]):
        await name_document(number, address)

    assert [request.url.path for request in web.requests] == ["/0", "/2"]


async def test_the_database_is_not_held_while_waiting(web: FakeWeb) -> None:
    """A slow document would otherwise keep a connection the workouts need."""
    from gymtracker.db import engine

    in_use = []

    async def resolve(host: str) -> list[str]:
        in_use.append(engine._engine.pool.checkedout())  # type: ignore[union-attr]
        return [PUBLIC_ADDRESS]

    documents = ClientDocuments(RateLimits(), transport=web, resolve_host=resolve)
    await Ask(documents, FakeClock())()

    assert in_use == [0]


async def test_logs_say_why_and_nothing_else(
    web: FakeWeb, ask: Ask, caplog: pytest.LogCaptureFixture
) -> None:
    quiet_library_logs()
    caplog.set_level(logging.DEBUG)
    await ask()
    web.answer = lambda: json_answer(document(client_id="https://other.example/x"))

    await ask("https://secret-agent.example/client.json")

    ours = [r.getMessage() for r in caplog.records if r.name.startswith("gymtracker")]
    assert ours == ["Client document refused: wrong_client_id"]
    for private in ("agent.example", "other.example", PUBLIC_ADDRESS, "Example Agent", "203.0"):
        assert private not in caplog.text
