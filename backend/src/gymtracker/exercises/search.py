"""Exercise search. One SQL query, ranked in tiers so the order is easy to explain.

For a text query the tiers are, best first:

  0. the name is exactly the query              "bench"        -> "Bench"
  1. the name starts with the query             "bench"        -> "Bench Press - Powerlifting"
  2. every query word starts a word in the name or its aliases (full-text prefix match)
                                                "bench"        -> "Close-Grip Barbell Bench Press"
  3. only close in spelling (trigram similarity) "bnech press" -> "Bench Press - Powerlifting"

Inside a tier, rows sort by `ts_rank` (full-text relevance) plus trigram `similarity` (how close
the name is to the query), then by name. Rows matching none of the tiers are left out.
Without a query the result is just the filtered list, by name.
"""

import re

from pydantic import BaseModel
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

# Below this similarity a name is not "close enough" to count as a typo of the query.
MIN_SIMILARITY = 0.3

_SEARCH_SQL = text(
    """
    WITH texts AS (
        -- one text row per exercise: the requested language, else English
        SELECT DISTINCT ON (exercise_id) *
        FROM exercise_texts
        WHERE lang IN (:lang, 'en')
        ORDER BY exercise_id, (lang = :lang) DESC
    ),
    ranked AS (
        SELECT
            e.slug, e.user_id, e.category, e.equipment, e.pattern, e.body_region, e.measure,
            e.is_unilateral, e.primary_muscles, e.secondary_muscles, e.body_areas, e.images,
            e.source, t.name, t.aliases,
            CASE
                WHEN CAST(:q AS text) IS NULL THEN 0
                WHEN lower(t.name) = lower(:q) THEN 0
                WHEN lower(t.name) LIKE lower(:q_like) || '%' ESCAPE '\\' THEN 1
                WHEN t.tsv @@ to_tsquery('simple', :prefix_query) THEN 2
                ELSE 3
            END AS tier,
            CASE WHEN CAST(:q AS text) IS NULL THEN 0 ELSE
                ts_rank(t.tsv, to_tsquery('simple', :prefix_query)) + similarity(t.name, :q)
            END AS score
        FROM exercises e
        JOIN texts t ON t.exercise_id = e.id
        -- the muscle filter matches primary or secondary muscles (ranking is unaffected)
        WHERE (CAST(:muscles AS text[]) = '{}'
               OR (e.primary_muscles || e.secondary_muscles) && CAST(:muscles AS text[]))
          AND (CAST(:equipment AS text[]) = '{}' OR e.equipment = ANY(CAST(:equipment AS text[])))
          AND (CAST(:pattern AS text) IS NULL OR e.pattern = :pattern)
          AND (CAST(:slugs AS text[]) IS NULL OR e.slug = ANY(CAST(:slugs AS text[])))
    )
    SELECT * FROM ranked
    -- tier 3 rows are kept only when the spelling is close; tiers 0 to 2 always match
    WHERE CAST(:q AS text) IS NULL OR tier < 3 OR similarity(name, :q) >= :min_similarity
    ORDER BY tier, score DESC, name
    LIMIT CAST(:limit AS bigint) OFFSET :offset
    """
)


class ExerciseSummary(BaseModel):
    slug: str
    name: str
    category: str
    equipment: str
    pattern: str
    body_region: str
    measure: str
    is_unilateral: bool
    primary_muscles: list[str]
    secondary_muscles: list[str]
    body_areas: list[str]
    images: list[str]
    source: str
    is_custom: bool


class ExerciseHit(ExerciseSummary):
    """What the search knows beyond the list the app shows: its routes leave this out."""

    aliases: list[str]


def _like_escape(value: str) -> str:
    """Make `%`, `_` and the escape character itself match literally in LIKE."""
    return re.sub(r"([\\%_])", r"\\\1", value)


def _prefix_tsquery(value: str) -> str:
    """`"close gri"` becomes `close:* & gri:*`: each word may be the start of a word.

    Only letters and digits survive, so the result is always a valid tsquery.
    """
    words = re.findall(r"\w+", value)
    return " & ".join(f"{word}:*" for word in words)


async def search_exercises(
    db: AsyncSession,
    *,
    q: str | None,
    muscles: list[str],
    equipment: list[str],
    pattern: str | None,
    lang: str,
    slugs: list[str] | None = None,
    limit: int | None = 50,
    offset: int = 0,
) -> list[ExerciseHit]:
    """Shared exercises plus the caller's own, named in `lang` or else in English.

    `slugs`: only these. `limit` None: all of them.

    Row-level security hides everyone else's custom exercises.
    """
    q = (q or "").strip() or None
    prefix_query = _prefix_tsquery(q) if q else ""
    if q and not prefix_query:
        return []  # only punctuation: nothing sensible to match
    rows = await db.execute(
        _SEARCH_SQL,
        {
            "q": q,
            "q_like": _like_escape(q) if q else None,
            "prefix_query": prefix_query,
            "muscles": muscles,
            "equipment": equipment,
            "pattern": pattern,
            "slugs": slugs,
            "lang": lang,
            "min_similarity": MIN_SIMILARITY,
            "limit": limit,
            "offset": offset,
        },
    )
    internal = {"user_id", "tier", "score"}  # used for ranking and ownership only
    return [
        ExerciseHit(
            **{key: value for key, value in row._mapping.items() if key not in internal},
            is_custom=row._mapping["user_id"] is not None,
        )
        for row in rows
    ]
