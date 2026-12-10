"""Who is calling? The peer address, unless our own reverse proxy vouches for someone else."""

from ipaddress import ip_address, ip_network

from starlette.requests import Request


def client_ip(request: Request) -> str:
    """The caller's IP address, used for rate limits and nothing else.

    `X-Real-IP` is set by our Caddy, but any client can send that header too. So it is believed
    only when the direct peer is inside `trusted_proxy_cidr` (the app's own Caddy network);
    from anywhere else the peer address is used and the header is ignored.
    """
    if request.client is None:
        return "unknown"
    peer = request.client.host
    trusted = ip_network(request.app.state.settings.trusted_proxy_cidr)
    try:
        peer_is_proxy = ip_address(peer) in trusted
    except ValueError:  # not an IP address at all (some test clients)
        return peer
    forwarded = request.headers.get("x-real-ip")
    if peer_is_proxy and forwarded:
        try:
            return str(ip_address(forwarded.strip()))
        except ValueError:
            return peer
    return peer
