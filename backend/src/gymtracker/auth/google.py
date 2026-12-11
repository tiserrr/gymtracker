"""Google sign-in (OpenID Connect, authorization-code flow) on top of Authlib.

Authlib does the protocol: the redirect, the one-time `state` and `nonce`, the token exchange
and checking the ID token's signature, issuer, audience, expiry and nonce. This module adds our
own rules: the email must be verified, and what we keep is only Google's stable account id
(`sub`) and the email address.
"""

import logging
from dataclasses import dataclass

from authlib.integrations.base_client import OAuthError
from authlib.integrations.starlette_client import OAuth, StarletteOAuth2App
from fastapi import Request, Response
from httpx2 import AsyncBaseTransport, HTTPError
from joserfc.errors import JoseError

from gymtracker.config import Settings

logger = logging.getLogger(__name__)

DISCOVERY_URL = "https://accounts.google.com/.well-known/openid-configuration"
CLIENT_NAME = "google"
CALLBACK_PATH = "/api/v1/auth/google/callback"
# The signed cookie that carries `state` and `nonce` between start and callback.
STATE_COOKIE = "gt_oauth"
STATE_MAX_AGE_S = 600


class GoogleSignInError(Exception):
    """The sign-in cannot continue. `code` is what the sign-in page is sent as `?error=`."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


@dataclass(frozen=True)
class GoogleProfile:
    subject: str  # Google's stable account id; the email address can change, this cannot
    email: str


def build_oauth(settings: Settings, transport: AsyncBaseTransport | None = None) -> OAuth:
    """The Authlib registry. Google is registered only when a client id is configured.

    `transport` replaces the network for every call to Google (discovery, keys, token). Tests
    pass a fake Google here; production leaves it unset.
    """
    oauth = OAuth()
    if (settings.google_client_id is None) != (settings.google_client_secret is None):
        # Easy to miss in a deploy: the button just disappears. Neither value is logged.
        logger.warning(
            "Google sign-in is off: set both GT_GOOGLE_CLIENT_ID and GT_GOOGLE_CLIENT_SECRET"
        )
    if settings.google_client_id is not None and settings.google_client_secret is not None:
        oauth.register(
            CLIENT_NAME,
            client_id=settings.google_client_id.get_secret_value(),
            client_secret=settings.google_client_secret.get_secret_value(),
            server_metadata_url=DISCOVERY_URL,
            client_kwargs={"scope": "openid email profile", "transport": transport},
        )
    return oauth


def google_client(request: Request) -> StarletteOAuth2App | None:
    """The configured Google client, or None when sign-in with Google is switched off."""
    client: StarletteOAuth2App | None = request.app.state.oauth.create_client(CLIENT_NAME)
    return client


def callback_url(settings: Settings) -> str:
    return settings.public_url.rstrip("/") + CALLBACK_PATH


# What talking to Google can raise: a protocol refusal (state mismatch or expired cookie, the
# user pressing "Cancel", a rejected code), a bad ID token, Google being unreachable, or an
# answer that is not what OpenID Connect promises (Authlib raises ValueError or KeyError for
# a token response that is not JSON or has malformed fields). None of them is the user's to fix.
GOOGLE_FAILURES = (OAuthError, JoseError, HTTPError, ValueError, KeyError)


async def redirect_to_google(
    client: StarletteOAuth2App, request: Request, settings: Settings
) -> Response:
    """Start the sign-in: the redirect to Google's consent page."""
    try:
        redirect: Response = await client.authorize_redirect(request, callback_url(settings))
    except GOOGLE_FAILURES:  # Google's discovery document could not be fetched or read
        raise GoogleSignInError("sign_in_failed") from None
    return redirect


async def read_profile(client: StarletteOAuth2App, request: Request) -> GoogleProfile:
    """Finish the sign-in: exchange the code, validate the ID token, apply our rules."""
    try:
        token = await client.authorize_access_token(request)
    except GOOGLE_FAILURES:
        raise GoogleSignInError("sign_in_failed") from None
    claims = token.get("userinfo")
    if not isinstance(claims, dict) or not claims.get("sub") or not claims.get("email"):
        raise GoogleSignInError("sign_in_failed")
    # Only an address Google has verified proves ownership. Without this check anyone could
    # sign up at Google with someone else's address and take over their account here.
    if claims.get("email_verified") is not True:
        raise GoogleSignInError("google_email_unverified")
    return GoogleProfile(subject=str(claims["sub"]), email=str(claims["email"]).strip().lower())
