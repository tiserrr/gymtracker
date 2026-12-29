"""A cap on request body size: anything larger is refused with 413 `body_too_large`.

Pydantic limits the shape of what we accept, but only after the whole body is read into memory.
This stops an oversized body first: at once when `Content-Length` announces it, otherwise
while it arrives (a chunked upload announces no length).

It runs before the CSRF check, so a body announced as too large costs no database query. Between
here and the route are middlewares that wrap an exception raised while the body is read, and the
route would answer 400 for it. So the 413 is sent from here, in place of the app's answer.

It is our own small middleware rather than FastAPI's `max_body_size`, because that one answers
with a plain-text body instead of the API's error shape.
"""

from starlette.datastructures import Headers
from starlette.exceptions import HTTPException
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from gymtracker.errors import body_too_large

# The biggest real bodies, a full plan document or a sync batch of 500 sets, stay well under
# 1 MiB.
MAX_BODY_BYTES = 1024 * 1024


class BodySizeLimit:
    def __init__(self, app: ASGIApp, max_bytes: int = MAX_BODY_BYTES) -> None:
        self.app = app
        self.max_bytes = max_bytes

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        declared = Headers(scope=scope).get("content-length", "")
        if declared.isdigit() and int(declared) > self.max_bytes:
            await body_too_large(scope)(scope, receive, send)
            return

        received = 0
        too_big = False
        started = False

        async def counting_receive() -> Message:
            nonlocal received, too_big
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > self.max_bytes:
                    too_big = True
                    raise HTTPException(413)  # stops the route from reading on
            return message

        async def watching_send(message: Message) -> None:
            nonlocal started
            if too_big and not started:
                return  # what the app makes of the interrupted body; ours is sent below
            started = True
            await send(message)

        try:
            await self.app(scope, counting_receive, watching_send)
        except Exception:
            # A route answers 400 when its body is cut off. The MCP server lets the exception
            # through.
            if not too_big or started:
                raise
        if too_big and not started:
            await body_too_large(scope)(scope, receive, send)
