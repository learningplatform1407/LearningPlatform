"""learning plans span several books

Revision ID: e3b8c41d7a52
Revises: d7a51c3e9b20
Create Date: 2026-12-09 12:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "e3b8c41d7a52"
down_revision: str | Sequence[str] | None = "d7a51c3e9b20"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# A plan's one `book_id` (a foreign key that deleted the plan with its book)
# becomes `book_ids`, the books in the order chosen, plus `book_order`, how
# they were laid out across the days. Existing plans keep their one book.


def upgrade() -> None:
    """Upgrade schema."""
    op.add_column("learning_plans", sa.Column("book_ids", sa.JSON(), nullable=True))
    op.add_column(
        "learning_plans",
        sa.Column("book_order", sa.String(), nullable=False, server_default="parallel"),
    )
    op.execute("UPDATE learning_plans SET book_ids = json_build_array(book_id::text)")
    op.alter_column("learning_plans", "book_ids", nullable=False)
    op.alter_column("learning_plans", "book_order", server_default=None)
    op.create_check_constraint(
        "ck_learning_plans_book_order",
        "learning_plans",
        "book_order IN ('parallel', 'sequential')",
    )
    op.drop_column("learning_plans", "book_id")


def downgrade() -> None:
    """Downgrade schema."""
    op.add_column("learning_plans", sa.Column("book_id", sa.Uuid(), nullable=True))
    op.execute("UPDATE learning_plans SET book_id = (book_ids->>0)::uuid")
    # Plans whose first book is gone had nothing to point at before either.
    op.execute(
        "DELETE FROM learning_plans WHERE book_id IS NULL OR book_id NOT IN (SELECT id FROM books)"
    )
    op.alter_column("learning_plans", "book_id", nullable=False)
    op.create_foreign_key(
        "learning_plans_book_id_fkey",
        "learning_plans",
        "books",
        ["book_id"],
        ["id"],
        ondelete="CASCADE",
    )
    op.drop_constraint("ck_learning_plans_book_order", "learning_plans", type_="check")
    op.drop_column("learning_plans", "book_order")
    op.drop_column("learning_plans", "book_ids")
