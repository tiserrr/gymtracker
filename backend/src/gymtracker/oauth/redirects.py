"""The addresses an agent may be sent back to, with the code that lets it in.

This is what keeps a code from reaching anyone else, so an address must be exactly one the agent
registered. The one exception is a program on the person's own computer: it listens on whichever
port is free, so there the port is ignored (RFC 8252 §7.3).
"""

import re
from collections.abc import Iterable, Sequence
from ipaddress import ip_address
from urllib.parse import parse_qsl, urlsplit

from mcp.server.auth.provider import construct_redirect_uri
from pydantic import AnyUrl, ValidationError

MAX_REDIRECTS = 10
MAX_REDIRECT_LENGTH = 500

# "http://localhost" or "http://127.0.0.1", then maybe a port, then the path, query or end. A
# pattern on the text, not a parsed address: two parsers can disagree about where a host ends.
_THIS_COMPUTER = re.compile(r"(http://(?:localhost|127\.0\.0\.1))(?::[0-9]{1,5})?(?=[/?]|\Z)")
# What our answers add to the address. With one of them there already, an agent that takes the first
# it finds would believe the wrong one.
_OUR_NAMES = {"code", "state", "iss", "error", "error_description", "error_uri"}
# The Connect page names the host, so it holds only what real hosts do. `AnyUrl` has already written
# other alphabets as "xn--...".
_WEB = re.compile(r"https://(?:[a-z0-9._-]+|\[[0-9a-f:.]+\])(?::[0-9]{1,5})?(?=[/?])")


def _is_local(uri: str) -> bool:
    """Is this a program on the person's own computer, which may use any port?"""
    return _THIS_COMPUTER.match(uri) is not None


def shown_host(uri: str) -> str:
    """The host as the Connect page names it, in plain letters."""
    return (urlsplit(uri).hostname or "").removesuffix(".")


def stays_here(uri: str) -> bool:
    """Does the answer stay on the person's own computer? Only for what the person is told: `https`
    and the other names of this computer count too, but do not make the port free."""
    host = shown_host(uri)
    try:
        return ip_address(host).is_loopback
    except ValueError:
        return host == "localhost" or host.endswith(".localhost")


def _without_local_port(uri: str) -> str:
    local = _THIS_COMPUTER.match(uri)
    return uri if local is None else local.group(1) + uri[local.end() :]


def redirect_allowed(sent: str, registered: Sequence[str]) -> bool:
    return _without_local_port(sent) in [_without_local_port(uri) for uri in registered]


def checked_redirects(uris: Iterable[object]) -> list[str]:
    """The addresses an agent wants to register, as they are kept. ValueError if one is not
    allowed: `https`, or `http` on this computer; no user name, no `#` part, and no `*`, because
    nothing here matches patterns.

    `AnyUrl` writes an address the way a browser does (lower-case host, a slash for an empty
    path). The library parses the address an agent sends later in the same way.
    """
    kept = []
    for uri in uris:
        try:
            text = str(AnyUrl(str(uri)))
        except ValidationError:
            raise ValueError("a redirect address is not an address") from None
        if not (_is_local(text) or _WEB.match(text)):
            raise ValueError("redirect addresses are https, or http on localhost or 127.0.0.1")
        if "#" in text or "*" in text:
            raise ValueError("a redirect address must not contain # or *")
        # The library takes the query apart to add the code, and may write it differently: it drops
        # "?flag", for one. Then the agent would not get back the address it registered.
        if construct_redirect_uri(text) != text:
            raise ValueError("the query of a redirect address must be plain name=value pairs")
        if _OUR_NAMES & {name for name, _ in parse_qsl(urlsplit(text).query)}:
            raise ValueError("the query of a redirect address must not hold what our answer adds")
        if len(text) > MAX_REDIRECT_LENGTH:
            raise ValueError("a redirect address is too long")
        kept.append(text)
    if not 1 <= len(kept) <= MAX_REDIRECTS:
        raise ValueError(f"between 1 and {MAX_REDIRECTS} redirect addresses are needed")
    return kept
