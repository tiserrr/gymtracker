"""What a person tells their coach: one short answer per topic."""

from datetime import datetime
from uuid import UUID

from sqlalchemy import CheckConstraint, ForeignKey, text
from sqlalchemy.orm import Mapped, mapped_column

from gymtracker.db.base import Base


class AboutAnswer(Base):
    """One answer, and the one an agent replaced. Protected by row-level security.

    A row for `limits` is health data. It exists only while `users.limits_consent_at` is set.
    """

    __tablename__ = "about_answers"
    __table_args__ = (
        CheckConstraint(
            "topic IN ('goal', 'experience', 'days', 'place', 'likes', 'limits')", name="topic"
        ),
        CheckConstraint("char_length(text) BETWEEN 1 AND 500", name="text_length"),
        CheckConstraint("written_by IN ('you', 'agent')", name="written_by"),
        CheckConstraint("before_written_by IN ('you', 'agent')", name="before_written_by"),
        CheckConstraint(
            "(before_text IS NULL) = (before_written_by IS NULL)"
            " AND (before_text IS NULL) = (before_written_at IS NULL)",
            name="before_whole",
        ),
    )

    user_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    topic: Mapped[str] = mapped_column(primary_key=True)
    # New with every text. Not a number: after "Clear" it would start again, and what was read
    # before would fit the answer written after.
    version: Mapped[UUID] = mapped_column(server_default=text("gen_random_uuid()"))
    text: Mapped[str]
    written_by: Mapped[str]
    agent: Mapped[str | None]  # what the agent calls itself; some give no name
    written_at: Mapped[datetime]
    seen_at: Mapped[datetime | None]  # None: an agent wrote it, and the person has not looked
    # What "Put back" returns.
    before_text: Mapped[str | None]
    before_written_by: Mapped[str | None]
    before_agent: Mapped[str | None]
    before_written_at: Mapped[datetime | None]
