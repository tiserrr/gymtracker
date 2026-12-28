"""Fetching the document an agent identifies itself with (Client ID Metadata Document, CIMD).

The agent's id is an `https` address, and the document there says its name and where it may be
sent back to. Anyone can name any address, and this server then makes the request. Without care
that lets a stranger reach what only this server can reach (server-side request forgery): the
database, other containers, the hosting provider's internal services. So:

- The name is resolved first, and refused if any of its addresses is not public.
- The connection goes to the address that was checked. Resolving again to connect would let a
  name server give a second, different answer.
- No redirects, no proxy from the environment, no compression. 5 seconds in all, 64 KiB for the
  document and 96 KiB for everything the other side sends.
- What is refused is only named by a reason. The agent, and the log, never see what was found.
- How often strangers can make us ask is limited (`ClientDocuments`).
"""

import asyncio
import logging
import re
import socket
import ssl
from collections.abc import Awaitable, Callable, Iterable, Sequence
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import timedelta
from ipaddress import IPv4Address, IPv6Address, IPv6Network, ip_address
from typing import Any
from weakref import WeakValueDictionary

import httpcore2
import httpx2
from mcp.shared.auth import OAuthClientInformationFull
from pydantic import ValidationError

from gymtracker.oauth.clients import clean_name
from gymtracker.oauth.redirects import checked_redirects
from gymtracker.ratelimit import RateLimits, hit_all

logger = logging.getLogger(__name__)

ResolveHost = Callable[[str], Awaitable[Sequence[str]]]

FETCH_TIMEOUT_S = 5.0
MAX_DOCUMENT_BYTES = 64 * 1024
MAX_RECEIVED_BYTES = MAX_DOCUMENT_BYTES + 32 * 1024  # with the headers
MAX_ADDRESS_LENGTH = 1000

KEEP_AT_LEAST = timedelta(minutes=5)
KEEP_AT_MOST = timedelta(hours=24)
KEEP_BY_DEFAULT = timedelta(hours=1)

# The part of IPv6 that is handed out for the public internet. The ways to write an IPv4 address
# inside an IPv6 one are outside it (mapped ::ffff:0:0/96, NAT64 64:ff9b::/96), or are not
# "global" to Python (6to4 2002::/16, Teredo 2001::/32).
_PUBLIC_IPV6 = IPv6Network("2000::/3")
_MAX_AGE = re.compile(r"(?:^|[\s,])max-age=([0-9]{1,9})(?![0-9])", re.IGNORECASE)
_NOT_KEPT = re.compile(r"\bno-(?:store|cache)\b", re.IGNORECASE)


# Reasons that say nothing about the agent: its site did not answer, or we may not ask now. With
# every other reason its site did answer, or its name now leads somewhere it should not.
_NO_ANSWER = {"unreachable", "site_down", "too_many"}


class DocumentRefused(Exception):
    """`reason` is a fixed word, safe to log."""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason

    @property
    def is_outage(self) -> bool:
        return self.reason in _NO_ANSWER


@dataclass(frozen=True)
class ClientMetadata:
    """What we keep of a document. Its logo is not among it: the page's security policy forbids
    pictures from elsewhere, and a logo is easy to fake."""

    name: str | None
    redirect_uris: list[str]
    keep_for: timedelta


def system_resolver() -> ResolveHost:
    """Looks names up as every program here does, but on threads of its own.

    A lookup cannot be stopped, so a name server that never answers holds a thread long after we
    gave up. On the default threads that would hold up the names of the database and the mail
    server.
    """
    threads = ThreadPoolExecutor(max_workers=4, thread_name_prefix="client-documents")

    async def resolve_host(host: str) -> list[str]:
        found = await asyncio.get_running_loop().run_in_executor(
            threads, lambda: socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
        )
        return [str(address[0]) for *_, address in found]

    return resolve_host


def _is_public(address: IPv4Address | IPv6Address) -> bool:
    if isinstance(address, IPv6Address) and address not in _PUBLIC_IPV6:
        return False
    return address.is_global and not address.is_multicast


def _checked_address(addresses: Sequence[str]) -> str:
    """The address to connect to. Refused if any is not public: a name with a private address
    beside a public one is a trap, or at best not a web site."""
    try:
        parsed = [ip_address(address) for address in addresses]
    except ValueError:
        raise DocumentRefused("not_public") from None
    if not parsed or not all(_is_public(address) for address in parsed):
        raise DocumentRefused("not_public")
    # IPv4 first: the server's container network may have no IPv6.
    return str(min(parsed, key=lambda address: address.version))


def _parsed_url(url: str) -> httpx2.URL:
    if not is_document_address(url):
        raise DocumentRefused("bad_address")
    try:
        parsed = httpx2.URL(url)
    except httpx2.InvalidURL:
        raise DocumentRefused("bad_address") from None
    # One way to write an address: no user name, no port, no capitals in the name. And a path.
    host = parsed.raw_host.decode("ascii")
    if not host or not url.startswith(f"https://{host}/") or parsed.path == "/":
        raise DocumentRefused("bad_address")
    return parsed


def is_document_address(client_id: str) -> bool:
    """Could this id be the address of a document? Only its text is looked at."""
    return (
        client_id.startswith("https://")
        and len(client_id) <= MAX_ADDRESS_LENGTH
        and client_id.isascii()
        and client_id.isprintable()
        and not any(char in client_id for char in " #\\")
    )


class _LimitedStream(httpcore2.AsyncNetworkStream):
    """A connection that is refused once the other side has sent too much, headers included. The
    limit on the document alone would let endless headers keep the processor busy."""

    def __init__(self, stream: httpcore2.AsyncNetworkStream) -> None:
        self._stream = stream
        self._received = 0

    async def read(self, max_bytes: int, timeout: float | None = None) -> bytes:
        data = await self._stream.read(max_bytes, timeout)
        self._received += len(data)
        if self._received > MAX_RECEIVED_BYTES:
            raise DocumentRefused("too_big")
        return data

    async def write(self, buffer: bytes, timeout: float | None = None) -> None:
        await self._stream.write(buffer, timeout)

    async def aclose(self) -> None:
        await self._stream.aclose()

    async def start_tls(
        self,
        ssl_context: ssl.SSLContext,
        server_hostname: str | None = None,
        timeout: float | None = None,
    ) -> httpcore2.AsyncNetworkStream:
        return _LimitedStream(await self._stream.start_tls(ssl_context, server_hostname, timeout))

    def get_extra_info(self, info: str) -> Any:
        return self._stream.get_extra_info(info)


class _LimitedNetwork(httpcore2.AnyIOBackend):
    async def connect_tcp(
        self,
        host: str,
        port: int,
        timeout: float | None = None,
        local_address: str | None = None,
        socket_options: Iterable[Any] | None = None,
    ) -> httpcore2.AsyncNetworkStream:
        return _LimitedStream(
            await super().connect_tcp(host, port, timeout, local_address, socket_options)
        )


def _limited_transport() -> httpx2.AsyncHTTPTransport:
    """httpx2 has no setting for the network under it, so its pool is replaced by one that has.
    `test_what_comes_before_the_document_is_limited_too` fails if an update breaks this."""
    transport = httpx2.AsyncHTTPTransport(trust_env=False)
    transport._pool = httpcore2.AsyncConnectionPool(
        ssl_context=httpx2.create_ssl_context(trust_env=False), network_backend=_LimitedNetwork()
    )
    return transport


def document_client(transport: httpx2.AsyncBaseTransport | None = None) -> httpx2.AsyncClient:
    """An HTTP client for one fetch. Never share it: a connection is reused by address, and two
    names can have the same one, so the second would skip the check of its certificate."""
    return httpx2.AsyncClient(
        transport=transport or _limited_transport(),
        trust_env=False,  # no proxy, and no password file, from the environment
        follow_redirects=False,
        timeout=FETCH_TIMEOUT_S,
        headers={
            "Accept": "application/json",
            "Accept-Encoding": "identity",  # a small compressed answer can unpack to gigabytes
            "User-Agent": "GymTracker",
        },
    )


async def fetch_client_metadata(
    url: str, *, http: httpx2.AsyncClient, resolve_host: ResolveHost
) -> ClientMetadata:
    """Fetch and check the document at `url`, or raise `DocumentRefused`."""
    parsed = _parsed_url(url)
    host = parsed.raw_host.decode("ascii")
    try:
        async with asyncio.timeout(FETCH_TIMEOUT_S):
            address = _checked_address(await resolve_host(host))
            body, cache_control = await _read(http, parsed, host, address)
    # OSError covers a name that does not resolve and the timeout; ValueError a name that cannot be
    # one, from the lookup or from TLS.
    except (httpx2.HTTPError, OSError, ValueError):
        raise DocumentRefused("unreachable") from None
    return _checked_document(url, body, cache_control)


async def _read(
    http: httpx2.AsyncClient, url: httpx2.URL, host: str, address: str
) -> tuple[bytes, str]:
    """The body, at most `MAX_DOCUMENT_BYTES` of it, and its `Cache-Control`.

    The request is for the checked address. `Host` and `sni_hostname` carry the name: the site
    needs it, and the certificate is checked against it.
    """
    async with http.stream(
        "GET",
        url.copy_with(host=address),
        headers={"Host": host},
        extensions={"sni_hostname": host},
    ) as response:
        if response.status_code >= 500 or response.status_code == 429:
            raise DocumentRefused("site_down")
        if response.status_code != 200:
            raise DocumentRefused("bad_status")
        media_type = response.headers.get("content-type", "").split(";")[0].strip().lower()
        is_json = media_type == "application/json" or (
            media_type.startswith("application/") and media_type.endswith("+json")
        )
        if not is_json or response.headers.get("content-encoding", "identity") != "identity":
            raise DocumentRefused("bad_type")
        body = bytearray()
        async for piece in response.aiter_raw():
            body += piece
            if len(body) > MAX_DOCUMENT_BYTES:
                raise DocumentRefused("too_big")
        return bytes(body), response.headers.get("cache-control", "")


def _checked_document(url: str, body: bytes, cache_control: str) -> ClientMetadata:
    try:
        document = OAuthClientInformationFull.model_validate_json(body)
    except ValidationError:
        raise DocumentRefused("bad_document") from None
    # The document must claim the very address it came from, or it speaks for someone else.
    if document.client_id != url:
        raise DocumentRefused("wrong_client_id")
    try:
        redirect_uris = checked_redirects(document.redirect_uris or [])
    except ValueError:
        raise DocumentRefused("bad_redirects") from None
    return ClientMetadata(
        name=clean_name(document.client_name),
        redirect_uris=redirect_uris,
        keep_for=_keep_for(cache_control),
    )


def _keep_for(cache_control: str) -> timedelta:
    if _NOT_KEPT.search(cache_control):
        return KEEP_AT_LEAST
    max_age = _MAX_AGE.search(cache_control)
    if max_age is None:
        return KEEP_BY_DEFAULT
    return min(max(timedelta(seconds=int(max_age.group(1))), KEEP_AT_LEAST), KEEP_AT_MOST)


class ClientDocuments:
    """Fetches documents for the whole app, and limits how often others can make it do so.

    - One document: 3 times in 5 minutes. One that is fetched well is kept at least that long, so
      only one that fails can reach this.
    - Agents nobody has connected: 10 in 15 minutes for one caller, 100 for all together. Also
      when we have seen the document before, because anyone can have one stored.
    - Connected agents: 100 in 15 minutes for all together. They have a limit, and threads to look
      up names, of their own: otherwise a stranger could use these up and cut off the agents
      people already use.

    `own_host` is never asked: the server would be calling itself.
    """

    def __init__(
        self,
        limits: RateLimits,
        *,
        own_host: str | None = None,
        transport: httpx2.AsyncBaseTransport | None = None,
        resolve_host: ResolveHost | None = None,
    ) -> None:
        self._limits = limits
        self._own_host = own_host
        self._transport = transport
        self._resolve_for_strangers = resolve_host or system_resolver()
        self._resolve_for_connected = resolve_host or system_resolver()
        self._locks: WeakValueDictionary[str, asyncio.Lock] = WeakValueDictionary()

    def lock(self, url: str) -> asyncio.Lock:
        """Held while a document is looked up and fetched, so many requests at once fetch it
        once. A lock is forgotten when nobody holds or waits for it."""
        return self._locks.setdefault(url, asyncio.Lock())

    async def fetch(self, url: str, *, caller: str, connected: bool) -> ClientMetadata:
        """The document, or `DocumentRefused`, also when a limit is reached. Logs only why."""
        try:
            if url.startswith(f"https://{self._own_host}/"):
                raise DocumentRefused("bad_address")
            if not self._within_limits(url, caller, connected):
                raise DocumentRefused("too_many")
            resolve_host = self._resolve_for_connected if connected else self._resolve_for_strangers
            async with document_client(self._transport) as http:
                return await fetch_client_metadata(url, http=http, resolve_host=resolve_host)
        except DocumentRefused as refusal:
            logger.warning("Client document refused: %s", refusal.reason)
            raise

    def _within_limits(self, url: str, caller: str, connected: bool) -> bool:
        limits = self._limits
        if connected:
            return hit_all(
                (limits.client_document_each, url), (limits.connected_client_document_total, "all")
            )
        return hit_all(
            (limits.client_document_each, url),
            (limits.new_client_document_per_ip, caller),
            (limits.new_client_document_total, "all"),
        )
