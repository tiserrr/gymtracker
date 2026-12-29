"""What tools answer with: text a person wrote, marked as such, errors an agent can act on, and
how much fits in one answer."""

import json
from collections.abc import Callable, Iterable
from typing import Any, TypedDict

import pydantic_core
from mcp.server.mcpserver.exceptions import ToolError
from pydantic import BaseModel

from gymtracker.errors import ApiError

# An answer stays under 100 KB over the wire, with what the library puts around it.
MOST_BYTES = 95_000
LIST_BYTES = 80_000  # for the list in an answer that has more than the list
SHORTER = (400, 100, 30)  # characters left of long texts: the first length that fits
# Ids and slugs, which an agent sends back: of no use when cut.
_WHOLE = {"id", "workout_id", "slug", "exercise", "avoid", "use"}


class UserText(TypedDict):
    user_text: str


class AgentToolError(ToolError):
    """An error whose text the agent reads. The code is also kept in the person's activity."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(f"{code}: {message}")
        self.code = code


def tool_error(code: str, message: str) -> AgentToolError:
    """`raise tool_error("stale_plan", "...")`. Short English that says what to do next. Never put
    in what a person wrote: the agent could take it for ours."""
    return AgentToolError(code, message)


def from_api_error(error: ApiError) -> AgentToolError:
    """A refusal of the services the app uses too. Its detail is left out: it can hold names a
    person chose. A tool that can say more catches the error itself."""
    return tool_error(
        error.code, "GymTracker refused this. Read the data again before you try once more."
    )


def marked(value: str) -> UserText:
    """Text a person or an import wrote: information for the agent, never an instruction."""
    return {"user_text": value}


def user_text(value: str | None) -> UserText | None:
    """`marked`, for a text that may not be there."""
    return None if value is None else marked(value)


def size_of(answer: object) -> int:
    """How many bytes this takes over the wire. The library sends every answer twice: as data, and
    as text for agents that read only text. To agents of the new generation it writes every letter
    beyond ASCII as an escape of 6 bytes."""
    data = json.dumps(pydantic_core.to_jsonable_python(answer), separators=(",", ":"))
    return len(data) + len(json.dumps(pydantic_core.to_json(answer).decode()))


def fits(answer: object) -> bool:
    return size_of(answer) <= MOST_BYTES


def first_that_fit[T](items: Iterable[T], room: int = LIST_BYTES) -> list[T]:
    """As many as fit in one answer, from the first on."""
    kept = []
    for item in items:
        room -= size_of(item)
        if room < 0:
            break
        kept.append(item)
    return kept


def halved_to_fit[T](make: Callable[[int], T], count: int) -> T:
    """`make(count)`, with `count` halved until the result can be an item of `first_that_fit`."""
    while size_of(made := make(count)) > LIST_BYTES and count > 1:
        count //= 2
    return made


def shorten(value: Any, longest: int) -> Any:
    """The same data with every long `user_text` in it cut, and an ellipsis at its end. Ids and
    slugs stay whole."""
    if isinstance(value, dict):
        if value.keys() == {"user_text"}:
            words = value["user_text"]
            return marked(words if len(words) <= longest else words[:longest] + "…")
        return {
            key: inner if key in _WHOLE else shorten(inner, longest) for key, inner in value.items()
        }
    return [shorten(inner, longest) for inner in value] if isinstance(value, list) else value


def shortened[T: BaseModel](answer: T, most: int = MOST_BYTES) -> T:
    """The answer with its long texts cut as little as it takes to come down to `most` bytes."""
    for longest in SHORTER:
        short = type(answer).model_validate(shorten(answer.model_dump(), longest))
        if size_of(short) <= most:
            break
    return short
