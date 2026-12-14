"""Exercise library: exercises, their texts per language, and substitutions.

Revision ID: 0002
Revises: 0001
"""

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

from gymtracker.db.rls import enable_user_rls

revision = "0002"
down_revision = "0001"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # pg_trgm gives the similarity() function and trigram indexes used for typo-tolerant search.
    op.execute("CREATE EXTENSION IF NOT EXISTS pg_trgm")

    # `user_id` is NULL for the shared library (free-exercise-db and our own rehab exercises)
    # and the owner's id for a private custom exercise. All three tables use the same policy:
    # everyone can read the NULL rows, and only the owner can read or write their own.
    op.create_table(
        "exercises",
        sa.Column("id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("slug", sa.String(), nullable=False),
        sa.Column("user_id", sa.Uuid()),
        sa.Column("category", sa.String(), nullable=False),
        sa.Column("equipment", sa.String(), nullable=False),
        sa.Column("pattern", sa.String(), nullable=False),
        sa.Column("body_region", sa.String(), nullable=False),
        sa.Column("measure", sa.String(), nullable=False),
        sa.Column("is_unilateral", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("primary_muscles", postgresql.ARRAY(sa.Text()), nullable=False),
        sa.Column(
            "secondary_muscles",
            postgresql.ARRAY(sa.Text()),
            server_default=sa.text("'{}'"),
            nullable=False,
        ),
        # Body areas this exercise protects or trains for rehab ("shoulder", "knee", ...).
        sa.Column(
            "body_areas",
            postgresql.ARRAY(sa.Text()),
            server_default=sa.text("'{}'"),
            nullable=False,
        ),
        # Paths below the media directory, e.g. "free-exercise-db/Barbell_Squat/0.jpg".
        sa.Column(
            "images", postgresql.ARRAY(sa.Text()), server_default=sa.text("'{}'"), nullable=False
        ),
        sa.Column("source", sa.String(), nullable=False),
        sa.CheckConstraint("body_region IN ('upper', 'lower', 'core', 'full')", name="body_region"),
        sa.CheckConstraint(
            "measure IN ('weight_reps', 'reps', 'time', 'distance', 'intervals')", name="measure"
        ),
        sa.CheckConstraint("source IN ('free-exercise-db', 'gymtracker', 'user')", name="source"),
        # A user's own exercise says so; a shared one never does.
        sa.CheckConstraint(
            "(source = 'user') = (user_id IS NOT NULL)", name="source_matches_owner"
        ),
        sa.ForeignKeyConstraint(
            ["user_id"], ["users.id"], name="fk_exercises_user_id_users", ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id", name="pk_exercises"),
        sa.UniqueConstraint("slug", name="uq_exercises_slug"),
    )
    op.create_index("ix_exercises_user_id", "exercises", ["user_id"])
    op.create_index(
        "ix_exercises_primary_muscles", "exercises", ["primary_muscles"], postgresql_using="gin"
    )
    enable_user_rls("exercises", allow_global_rows=True)

    # A SQL function is only accepted in a generated column if it is marked IMMUTABLE, and the
    # built-in array_to_string is not. For text[] it is in fact deterministic, so we wrap it.
    op.execute(
        "CREATE FUNCTION gt_search_text(name text, aliases text[]) RETURNS text "
        "LANGUAGE sql IMMUTABLE AS $$ SELECT name || ' ' || array_to_string(aliases, ' ') $$"
    )
    # `user_id` repeats the exercise's owner so this table can carry the same RLS policy.
    op.create_table(
        "exercise_texts",
        sa.Column("exercise_id", sa.Uuid(), nullable=False),
        sa.Column("lang", sa.String(), nullable=False),
        sa.Column("user_id", sa.Uuid()),
        sa.Column("name", sa.Text(), nullable=False),
        sa.Column(
            "aliases", postgresql.ARRAY(sa.Text()), server_default=sa.text("'{}'"), nullable=False
        ),
        sa.Column(
            "instructions",
            postgresql.ARRAY(sa.Text()),
            server_default=sa.text("'{}'"),
            nullable=False,
        ),
        sa.Column(
            "cues", postgresql.ARRAY(sa.Text()), server_default=sa.text("'{}'"), nullable=False
        ),
        # The 'simple' configuration does no stemming, so it works for any language.
        sa.Column(
            "tsv",
            postgresql.TSVECTOR(),
            sa.Computed("to_tsvector('simple', gt_search_text(name, aliases))", persisted=True),
        ),
        sa.ForeignKeyConstraint(
            ["exercise_id"],
            ["exercises.id"],
            name="fk_exercise_texts_exercise_id_exercises",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"], ["users.id"], name="fk_exercise_texts_user_id_users", ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("exercise_id", "lang", name="pk_exercise_texts"),
    )
    op.create_index("ix_exercise_texts_tsv", "exercise_texts", ["tsv"], postgresql_using="gin")
    op.create_index(
        "ix_exercise_texts_name_trgm",
        "exercise_texts",
        ["name"],
        postgresql_using="gin",
        postgresql_ops={"name": "gin_trgm_ops"},
    )
    enable_user_rls("exercise_texts", allow_global_rows=True)

    op.create_table(
        "exercise_substitutions",
        sa.Column("from_id", sa.Uuid(), nullable=False),
        sa.Column("to_id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid()),
        # {"en": "why this is a good swap", ...}
        sa.Column("reason", postgresql.JSONB(), nullable=False),
        sa.CheckConstraint("from_id <> to_id", name="different_exercises"),
        sa.ForeignKeyConstraint(
            ["from_id"],
            ["exercises.id"],
            name="fk_exercise_substitutions_from_id_exercises",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["to_id"],
            ["exercises.id"],
            name="fk_exercise_substitutions_to_id_exercises",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name="fk_exercise_substitutions_user_id_users",
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("from_id", "to_id", name="pk_exercise_substitutions"),
    )
    enable_user_rls("exercise_substitutions", allow_global_rows=True)


def downgrade() -> None:
    op.drop_table("exercise_substitutions")
    op.drop_table("exercise_texts")
    op.execute("DROP FUNCTION gt_search_text(text, text[])")
    op.drop_table("exercises")
    op.execute("DROP EXTENSION IF EXISTS pg_trgm")
