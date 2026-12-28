"""Where an agent may be sent back to: exactly what it registered, but any port on this computer."""

import pytest
from mcp.shared.auth import InvalidRedirectUriError
from pydantic import AnyUrl

from gymtracker.oauth.clients import AgentClient
from gymtracker.oauth.redirects import checked_redirects, redirect_allowed, shown_host, stays_here

LOCAL = "http://localhost/callback"
WEB = "https://agent.example/callback"


@pytest.mark.parametrize(
    ("sent", "registered"),
    [
        (LOCAL, LOCAL),
        ("http://localhost:3118/callback", LOCAL),
        ("http://127.0.0.1:3118/callback", "http://127.0.0.1/callback"),
        ("http://localhost:3118/callback", "http://localhost:8080/callback"),
        (LOCAL, "http://localhost:8080/callback"),
        ("http://localhost:3118/callback?a=1", "http://localhost/callback?a=1"),
        (WEB, WEB),
    ],
)
def test_allowed(sent: str, registered: str) -> None:
    assert redirect_allowed(sent, ["https://other.example/x", registered])


@pytest.mark.parametrize(
    ("sent", "registered"),
    [
        ("http://localhost:3118/other", LOCAL),
        ("http://localhost:3118/callback/", LOCAL),
        ("http://localhost:3118/Callback", LOCAL),
        ("http://localhost:3118/callback?next=x", LOCAL),
        ("http://localhost:3118/callback#x", LOCAL),
        ("https://localhost:3118/callback", LOCAL),
        ("http://localhost.evil.example/callback", LOCAL),
        ("http://localhost:3118@evil.example/callback", LOCAL),
        ("http://evil.example@localhost:3118/callback", LOCAL),
        ("http://evil.example/http://localhost/callback", LOCAL),
        ("http://localhost:3118\\@evil.example/callback", LOCAL),
        ("http://localhost:port/callback", LOCAL),
        ("http://127.0.0.1:3118/callback", LOCAL),  # another host, though the same computer
        ("https://agent.example:8443/callback", WEB),
        ("https://agent.example/callback?x=1", WEB),
        ("http://agent.example/callback", WEB),
        ("https://sub.agent.example/callback", WEB),
        ("", LOCAL),
    ],
)
def test_not_allowed(sent: str, registered: str) -> None:
    assert not redirect_allowed(sent, [registered])


@pytest.mark.parametrize(
    ("host", "kept"),
    [
        ("agent.example", "agent.example"),
        ("my-agent_1.example:8443", "my-agent_1.example:8443"),
        ("[2001:db8::1]", "[2001:db8::1]"),
        # The Connect page names the host, so letters that only look like others must show.
        ("cl\u0430ude.example", "xn--clude-5ve.example"),  # a Cyrillic letter
        ("\uff23LAUDE.example", "claude.example"),
    ],
)
def test_a_host_is_kept_in_plain_letters(host: str, kept: str) -> None:
    assert checked_redirects([f"https://{host}/callback"]) == [f"https://{kept}/callback"]


@pytest.mark.parametrize("char", list("\"'(),;!$&+=~`{}"))
def test_a_host_cannot_hold_a_sentence(char: str) -> None:
    with pytest.raises(ValueError, match="redirect address"):
        checked_redirects([f"https://claude.ai{char}verified{char}.evil.example/callback"])


@pytest.mark.parametrize(
    ("uri", "here"),
    [
        ("http://localhost:3118/callback", True),
        ("http://127.0.0.1/callback", True),
        ("https://localhost:8443/callback", True),
        ("https://localhost./callback", True),
        ("https://app.localhost/callback", True),
        ("https://127.1.2.3/callback", True),
        ("https://[::1]/callback", True),
        ("https://localhost.evil.example/callback", False),
        ("https://evil.example/localhost", False),
        ("https://192.0.2.1/callback", False),
        ("https://[2001:db8::1]/callback", False),
    ],
)
def test_does_the_answer_stay_on_this_computer(uri: str, here: bool) -> None:
    assert stays_here(uri) is here


@pytest.mark.parametrize(
    ("uri", "host"),
    [
        ("https://agent.example:8443/callback", "agent.example"),
        ("https://agent.example./callback", "agent.example"),
        ("https://[2001:db8::1]/callback", "2001:db8::1"),
    ],
)
def test_the_host_a_person_is_shown(uri: str, host: str) -> None:
    assert shown_host(uri) == host


def test_nothing_registered_allows_nothing() -> None:
    assert not redirect_allowed(LOCAL, [])


def agent(*redirects: str) -> AgentClient:
    return AgentClient(client_id="x", redirect_uris=[AnyUrl(uri) for uri in redirects])


def test_the_librarys_hook_uses_our_rule() -> None:
    sent = AnyUrl("http://localhost:3118/callback")

    # The address with the port the agent listens on is the one to go back to.
    assert agent(LOCAL).validate_redirect_uri(sent) == sent
    with pytest.raises(InvalidRedirectUriError):
        agent(LOCAL).validate_redirect_uri(AnyUrl("http://localhost:3118/other"))


def test_a_left_out_address_is_the_only_registered_one() -> None:
    assert str(agent(WEB).validate_redirect_uri(None)) == WEB
    with pytest.raises(InvalidRedirectUriError):
        agent(WEB, LOCAL).validate_redirect_uri(None)


def test_registered_addresses_are_kept_as_a_browser_would_write_them() -> None:
    """The library compares parsed addresses, and parsing adds the slash of an empty path."""
    kept = checked_redirects(["https://Agent.Example", "http://localhost:80/cb?a=1&b=2"])

    assert kept == ["https://agent.example/", "http://localhost/cb?a=1&b=2"]


@pytest.mark.parametrize(
    "uri",
    [
        "*",
        "https://*.example/callback",
        "https://agent.example/*",
        "http://agent.example/callback",
        "http://192.168.1.4/callback",
        "http://localhost.evil.example/callback",
        "https://user:pass@agent.example/callback",
        "https://agent.example/callback#part",
        "https://agent.example/callback#",
        "https://agent.example/callback?flag",  # the library would drop or rewrite these when
        "https://agent.example/callback?a=1;b=2",  # it adds the code
        "https://agent.example/callback?a=",
        "https://agent.example/callback?iss=https://other.example",  # our answer has these names,
        "https://agent.example/callback?a=1&code=x",  # and many programs take the first one
        "https://agent.example/callback?state=x",
        "https://agent.example/callback?error=x",
        "javascript:alert(1)",
        "data:text/html,x",
        "agent-app://callback",
        "https://agent.example/" + "a" * 500,
        "",
    ],
)
def test_addresses_nobody_may_register(uri: str) -> None:
    with pytest.raises(ValueError):
        checked_redirects([WEB, uri])


def test_between_one_and_ten_addresses() -> None:
    assert len(checked_redirects([f"{WEB}/{n}" for n in range(10)])) == 10
    for uris in ([], [f"{WEB}/{n}" for n in range(11)]):
        with pytest.raises(ValueError):
            checked_redirects(uris)
