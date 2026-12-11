"""The sign-in email. Plain, short, and the same for everyone."""

from html import escape

from gymtracker.auth.magic_link import LINK_LIFETIME

MINUTES = int(LINK_LIFETIME.total_seconds() // 60)


def sign_in_email(link: str) -> tuple[str, str, str]:
    """Returns `(subject, text, html)` for a sign-in link."""
    subject = "Your GymTracker sign-in link"
    text = (
        "Open this link to sign in to GymTracker:\n\n"
        f"{link}\n\n"
        f"It works once and expires in {MINUTES} minutes. "
        "If you did not ask for it, you can ignore this email.\n"
    )
    html = (
        "<p>Open this link to sign in to GymTracker:</p>"
        f'<p><a href="{escape(link)}">Sign in</a></p>'
        f"<p>It works once and expires in {MINUTES} minutes. "
        "If you did not ask for it, you can ignore this email.</p>"
    )
    return subject, text, html
