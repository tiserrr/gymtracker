"""One error shape for the whole API: `{"error": {"code": ..., "detail": ...}}`. Only what
agents call answers in another: the OAuth endpoints in OAuth's own, `{"error": "..."}`, and the MCP
server as JSON-RPC.

Codes are stable snake_case strings. The frontend translates them; the server never
sends user-facing prose.

This is also where refusals and unexpected errors are logged: one line each, with a code (or the
exception's type) and the route's pattern. Never an address, id, token or value: exception
messages and request paths can hold all of these.
"""

import logging
from collections.abc import Mapping
from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.routing import iter_route_contexts
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.types import ASGIApp, Message, Receive, Scope, Send

logger = logging.getLogger(__name__)

# Codes for the framework's own HTTP errors; anything else falls back to `http_error`.
_STATUS_CODES = {
    401: "unauthenticated",
    403: "forbidden",
    404: "not_found",
    405: "method_not_allowed",
    408: "request_timeout",
    413: "body_too_large",
    429: "rate_limited",
}

# Refusals that may be someone trying what they should not, so they are logged. Beside these,
# every "<something>_not_found": the caller named an object that is not theirs (or is gone).
_LOGGED_CODES = {
    "csrf_failed",
    "rate_limited",
    "revision_id_taken",  # the id sent for a change is another user's
    # An agent: with a token that is not good here, for another address, from a web page, or for
    # something the person did not allow.
    "agent_token_refused",
    "foreign_host",
    "foreign_origin",
    "missing_permission",
    # A sign-in that failed.
    "link_invalid",
    "link_used",
    "link_expired",
    "account_deleted",
    "identity_conflict",
}
# A month is a date, not something a person owns: an empty one is no refusal.
_NOT_REFUSALS = {"month_not_found"}


class ApiError(Exception):
    def __init__(self, code: str, status: int, detail: dict[str, Any] | None = None) -> None:
        super().__init__(code)
        self.code = code
        self.status = status
        self.detail = detail


def error_response(
    code: str,
    status: int,
    detail: dict[str, Any] | None,
    headers: Mapping[str, str] | None = None,
) -> JSONResponse:
    return JSONResponse(
        status_code=status,
        content={"error": {"code": code, "detail": detail}},
        headers=dict(headers) if headers else None,
    )


# Agents talk to these, and expect the errors of OAuth (RFC 6749 §5.2, RFC 7591 §3.2.2). What the
# library refuses has that shape already; this is for what is refused before or after it.
_OAUTH_ENDPOINTS = {
    f"/api/v1/oauth/{name}" for name in ("register", "authorize", "token", "revoke")
}
_OAUTH_CODES = {"rate_limited": "temporarily_unavailable", "internal_error": "server_error"}

MCP_PATH = "/mcp"
_JSONRPC_INVALID_REQUEST, _JSONRPC_INTERNAL_ERROR = -32600, -32603


def _answer(
    scope: Scope,
    code: str,
    status: int,
    detail: dict[str, Any] | None = None,
    headers: Mapping[str, str] | None = None,
) -> JSONResponse:
    """The error in the shape this address speaks: ours, or what agents expect of it."""
    agents_enabled = scope["app"].state.settings.agents_enabled
    if scope["path"] == MCP_PATH and agents_enabled:
        # Without an id: what is refused here was not read, or not to its end.
        number = _JSONRPC_INTERNAL_ERROR if status >= 500 else _JSONRPC_INVALID_REQUEST
        body = {"jsonrpc": "2.0", "id": None, "error": {"code": number, "message": code}}
        return JSONResponse(body, status, dict(headers) if headers else None)
    if scope["path"] in _OAUTH_ENDPOINTS and agents_enabled:
        oauth_code = _OAUTH_CODES.get(code, "invalid_request")
        return JSONResponse({"error": oauth_code}, status, dict(headers) if headers else None)
    return error_response(code, status, detail, headers)


def body_too_large(scope: Scope) -> JSONResponse:
    return _answer(scope, "body_too_large", 413)


def route_pattern(scope: Scope) -> str:
    """The route a request is for, as declared: `/api/v1/plans/{plan_id}`, never the path sent.

    Looked up in the route table, because a middleware may ask before the route is chosen.
    """
    for route in iter_route_contexts(scope["app"].routes):
        if (
            route.path_format is not None
            and scope["method"] in (route.methods or ())
            and route.path_regex.match(scope["path"])
        ):
            return route.path_format
    return "no route"


def log_refusal(request: Request, code: str) -> None:
    """One line for one refused request. The error handlers call this for every `ApiError` and
    HTTP error that counts; call it directly only for a refusal that is answered another way."""
    logger.warning("Refused: %s at %s", code, route_pattern(request.scope))


def _is_refusal(code: str) -> bool:
    not_theirs = code.endswith("_not_found") and code not in _NOT_REFUSALS
    return not_theirs or code in _LOGGED_CODES


def _log_if_refusal(request: Request, code: str) -> None:
    if _is_refusal(code):
        log_refusal(request, code)


def log_tool_refusal(tool: str, code: str) -> None:
    """The same for an agent's tool call, which is answered inside a 200. `tool` is our name for
    it, never what the agent sent."""
    if _is_refusal(code):
        logger.warning("Refused: %s in tool %s", code, tool)


async def _handle_api_error(request: Request, exc: Exception) -> JSONResponse:
    assert isinstance(exc, ApiError)
    _log_if_refusal(request, exc.code)
    return _answer(request.scope, exc.code, exc.status, exc.detail)


async def _handle_http_error(request: Request, exc: Exception) -> JSONResponse:
    assert isinstance(exc, StarletteHTTPException)
    code = _STATUS_CODES.get(exc.status_code, "http_error")
    _log_if_refusal(request, code)
    # Keep headers such as Retry-After and WWW-Authenticate.
    return _answer(request.scope, code, exc.status_code, headers=exc.headers)


async def _handle_validation_error(_: Request, exc: Exception) -> JSONResponse:
    assert isinstance(exc, RequestValidationError)
    fields = [".".join(str(part) for part in error["loc"]) for error in exc.errors()]
    return error_response("invalid_input", 422, {"fields": fields})


def install_error_handlers(app: FastAPI) -> None:
    app.add_exception_handler(ApiError, _handle_api_error)
    app.add_exception_handler(StarletteHTTPException, _handle_http_error)
    app.add_exception_handler(RequestValidationError, _handle_validation_error)


class UnexpectedErrors:
    """Answers 500 `internal_error` for an exception nothing else handled, and logs its type.

    A middleware of our own rather than an exception handler for `Exception`: Starlette calls
    that handler and then raises the exception again, so uvicorn would log its message and
    traceback, which can hold anything (an email address, a row from the database).

    It must be the outermost middleware, so it sets `no-store` itself.
    """

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        started = False

        async def watching_send(message: Message) -> None:
            nonlocal started
            started = started or message["type"] == "http.response.start"
            await send(message)

        try:
            await self.app(scope, receive, watching_send)
        except Exception as error:
            logger.error("Unexpected %s at %s", type(error).__name__, route_pattern(scope))
            if started:
                return  # too late for a 500: the server closes the unfinished answer
            no_store = {"Cache-Control": "no-store"}
            response = _answer(scope, "internal_error", 500, headers=no_store)
            await response(scope, receive, send)
