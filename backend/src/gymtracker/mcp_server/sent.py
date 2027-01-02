"""What agents send, for the tools that change something: texts without the marks of the answers,
that the database can store, and exercises that exist."""

import re
from collections.abc import Collection
from typing import Annotated, Any

from pydantic import AfterValidator, BeforeValidator, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from gymtracker.exercises.models import Exercise
from gymtracker.mcp_server.results import tool_error
from gymtracker.plans.service import LONGEST_REASON

MOST_NAMED = 10  # problems or slugs in one error


def unmarked(value: Any) -> Any:
    """What was sent, in the form the app sends it: without the marks of the answers, and 60.0 as
    60, which is how a weight comes back that was read as a number."""
    if isinstance(value, dict):
        if value.keys() == {"user_text"} and isinstance(value["user_text"], str):
            return value["user_text"]
        return {key: unmarked(inner) for key, inner in value.items()}
    if isinstance(value, list):
        return [unmarked(inner) for inner in value]
    return int(value) if isinstance(value, float) and value.is_integer() else value


def storable(value: str) -> bool:
    """The database refuses a zero character, and half of a surrogate pair is no text."""
    return "\x00" not in value and not any("\ud800" <= char <= "\udfff" for char in value)


def checkstorable(value: str) -> str:
    if not storable(value):
        raise ValueError("has a character that cannot be stored")
    return value


def _check_says_something(value: str) -> str:
    if not re.search(r"\w", value):
        raise ValueError("needs words")
    return value


# Asked of agents, not checked: no machine can tell. A plan and its history hold no health data.
_NO_HEALTH = (
    "Never name pain, an injury, an illness or a pregnancy in it, nor that an exercise is for "
    "rehab or came from a physiotherapist: write 'changed to suit you'."
)
NO_HEALTH_IN_PLANS = (
    "Never name pain, an injury, an illness or a pregnancy in any text of a plan, nor a body part "
    "that hurts, nor that an exercise is for rehab or came from a physiotherapist, also not in a "
    "substitution or in `protects`, which you leave as it is. A reason can say "
    "'changed to suit you'."
)
Text = Annotated[str, BeforeValidator(unmarked), AfterValidator(checkstorable)]
Words = Annotated[Text, AfterValidator(_check_says_something)]
ShortText = Annotated[Text, Field(min_length=1, max_length=200)]
Reason = Annotated[
    Words,
    Field(
        min_length=1,
        max_length=LONGEST_REASON,
        description=f"Why, in words the person will understand. They read it later. {_NO_HEALTH}",
    ),
]
ReasonNotKept = Annotated[
    Words,
    Field(
        min_length=1,
        max_length=LONGEST_REASON,
        description="Why, in words the person would understand. It is not kept, so tell them "
        f"too. {_NO_HEALTH}",
    ),
]


def inlined(schema: dict[str, Any]) -> dict[str, Any]:
    """The schema without references, which not every agent follows, and without what only
    programs use."""
    definitions = schema.get("$defs", {})

    def shown(part: Any) -> Any:
        if isinstance(part, list):
            return [shown(inner) for inner in part]
        if not isinstance(part, dict):
            return part
        if "$ref" in part:
            return shown(definitions[part["$ref"].rpartition("/")[2]])
        kept = {
            key: {name: shown(inner) for name, inner in value.items()}
            if key == "properties"
            else shown(value)
            for key, value in part.items()
            if key not in ("$defs", "discriminator")
            and not (key == "title" and isinstance(value, str))
        }
        # Names the kind, so it has to be sent, though the model has a default for it.
        named = [name for name in ("type", "kind", "op") if "const" in _property(kept, name)]
        if named:
            kept["required"] = [*named, *(n for n in kept.get("required", []) if n not in named)]
        return kept

    result: dict[str, Any] = shown(schema)
    return result


def _property(schema: dict[str, Any], name: str) -> dict[str, Any]:
    found: dict[str, Any] = schema.get("properties", {}).get(name, {})
    return found


async def must_exist(db: AsyncSession, slugs: Collection[str]) -> None:
    """Every one has to be an exercise the person can see: of the library, or their own."""
    there = await db.scalars(select(Exercise.slug).where(Exercise.slug.in_(slugs)))
    unknown = sorted(set(slugs) - set(there))
    if not unknown:
        return
    # Something that is no slug is not repeated: it could be anybody's words.
    named = [slug for slug in unknown if re.fullmatch(r"[a-z0-9_.,'()-]{1,80}", slug)]
    which = f" ({', '.join(named[:MOST_NAMED])})" if named else ""
    raise tool_error(
        "unknown_exercise",
        f"Not every exercise is in the library{which}. Nothing was done. Look each one up with "
        "search_exercises and use the slug it gives, or make it with create_exercise.",
    )
