"""Sending email. The rest of the app only knows the `EmailSender` protocol."""

import logging
from email.message import EmailMessage
from typing import Protocol

import aiosmtplib

from gymtracker.config import Settings

logger = logging.getLogger(__name__)


class EmailSender(Protocol):
    async def send(self, to: str, subject: str, text: str, html: str) -> None: ...


class ConsoleEmailSender:
    """Development stand-in that sends nothing.

    With `show_body` (dev only) the mail is printed so you can copy the sign-in link. Otherwise
    only the subject is logged: the body holds a live token and the address is personal.
    """

    def __init__(self, *, show_body: bool) -> None:
        self._show_body = show_body

    async def send(self, to: str, subject: str, text: str, html: str) -> None:
        if self._show_body:
            print(f"\n--- email to {to}: {subject} ---\n{text}", flush=True)
        else:
            logger.info("Email not sent (console backend): %s", subject)


class SmtpEmailSender:
    """Sends through an SMTP server, upgrading the connection with STARTTLS."""

    def __init__(
        self,
        *,
        host: str,
        port: int,
        from_address: str,
        username: str | None,
        password: str | None,
        starttls: bool,
    ) -> None:
        self._host = host
        self._port = port
        self._from_address = from_address
        self._username = username
        self._password = password
        self._starttls = starttls

    async def send(self, to: str, subject: str, text: str, html: str) -> None:
        message = EmailMessage()
        message["From"] = self._from_address
        message["To"] = to
        message["Subject"] = subject
        message.set_content(text)
        message.add_alternative(html, subtype="html")
        await aiosmtplib.send(
            message,
            # Named explicitly: never derived from the headers, so a crafted address cannot add one.
            recipients=[to],
            hostname=self._host,
            port=self._port,
            start_tls=self._starttls,
            username=self._username,
            password=self._password,
            timeout=10,
        )


def get_email_sender(settings: Settings) -> EmailSender:
    if settings.email_backend == "console":
        return ConsoleEmailSender(show_body=settings.environment == "dev")
    if settings.smtp_host is None or settings.smtp_from_address is None:
        raise ValueError("GT_SMTP_HOST and GT_SMTP_FROM_ADDRESS are required for the smtp backend")
    return SmtpEmailSender(
        host=settings.smtp_host,
        port=settings.smtp_port,
        from_address=settings.smtp_from_address,
        username=settings.smtp_user,
        password=settings.smtp_password.get_secret_value() if settings.smtp_password else None,
        starttls=settings.smtp_starttls,
    )
