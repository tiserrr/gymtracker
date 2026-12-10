"""Random secrets for sign-in links and sessions. Only their SHA-256 hashes are stored."""

import base64
import hashlib
import secrets


def new_token() -> tuple[str, bytes]:
    """A fresh secret and its hash: `(token to give out, hash to store)`.

    32 random bytes is 256 bits, so a fast hash is enough: there is nothing to brute-force.
    """
    token = base64.urlsafe_b64encode(secrets.token_bytes(32)).rstrip(b"=").decode("ascii")
    return token, hash_token(token)


def hash_token(token: str) -> bytes:
    return hashlib.sha256(token.encode()).digest()
