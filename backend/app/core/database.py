"""
Database configuration and session management.
"""

import os
from collections.abc import Generator
from typing import Any

from loguru import logger
from sqlalchemy import create_engine, event
from sqlalchemy.orm import Session, declarative_base, sessionmaker


def _default_sqlite_url() -> str:
    """Default DB under ``storage/data/spelltable.db`` (cwd-independent)."""
    from .constants import DATA_DIR

    DATA_DIR.mkdir(parents=True, exist_ok=True)
    db_path = (DATA_DIR / "spelltable.db").resolve()
    return "sqlite:///" + db_path.as_posix()


SQLALCHEMY_DATABASE_URL = os.environ.get("DATABASE_URL") or _default_sqlite_url()

# Create engine
engine = create_engine(
    SQLALCHEMY_DATABASE_URL,
    connect_args={"check_same_thread": False},  # Needed for SQLite
)

_IS_SQLITE = SQLALCHEMY_DATABASE_URL.startswith("sqlite")


@event.listens_for(engine, "connect")
def _set_sqlite_pragmas(dbapi_connection: Any, _connection_record: Any) -> None:
    """Enable WAL mode and a lock-wait timeout for file-based SQLite."""
    if not _IS_SQLITE:
        return
    cursor = dbapi_connection.cursor()
    try:
        cursor.execute("PRAGMA journal_mode=WAL")
        cursor.execute("PRAGMA synchronous=NORMAL")
        cursor.execute("PRAGMA busy_timeout=5000")
    finally:
        cursor.close()


# Create SessionLocal class (SQLAlchemy naming; not UPPER_CASE)
# expire_on_commit=False keeps loaded objects usable after commit without
# re-SELECTing every attribute (response building reads in-memory values).
SessionLocal = sessionmaker(
    autocommit=False,
    autoflush=False,
    expire_on_commit=False,
    bind=engine,
)  # pylint: disable=invalid-name

# Create Base class - this will be shared across all models
Base = declarative_base()


def get_db() -> Generator[Session, None, None]:
    """Get database session."""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


# Indexes on foreign-key and filtered columns. create_all never alters
# existing tables, so these are also applied idempotently on startup.
_FOREIGN_KEY_INDEX_STATEMENTS = (
    "CREATE INDEX IF NOT EXISTS ix_campaigns_created_by ON campaigns (created_by)",
    "CREATE INDEX IF NOT EXISTS ix_campaign_images_campaign_id "
    "ON campaign_images (campaign_id)",
    "CREATE INDEX IF NOT EXISTS ix_campaign_images_uploaded_by "
    "ON campaign_images (uploaded_by)",
    "CREATE INDEX IF NOT EXISTS ix_campaign_notes_campaign_id "
    "ON campaign_notes (campaign_id)",
    "CREATE INDEX IF NOT EXISTS ix_campaign_notes_author_id "
    "ON campaign_notes (author_id)",
    "CREATE INDEX IF NOT EXISTS ix_tavern_option_definitions_campaign_id "
    "ON tavern_option_definitions (campaign_id)",
    "CREATE INDEX IF NOT EXISTS ix_tavern_option_instances_campaign_id "
    "ON tavern_option_instances (campaign_id)",
    "CREATE INDEX IF NOT EXISTS ix_tavern_option_instances_definition_id "
    "ON tavern_option_instances (definition_id)",
    "CREATE INDEX IF NOT EXISTS ix_tavern_ledger_entries_campaign_id "
    "ON tavern_ledger_entries (campaign_id)",
    "CREATE INDEX IF NOT EXISTS ix_tavern_ledger_entries_settled_day "
    "ON tavern_ledger_entries (settled_day)",
)


def _create_foreign_key_indexes() -> None:
    """Create the indexes above on databases that predate them."""
    with engine.begin() as conn:
        for statement in _FOREIGN_KEY_INDEX_STATEMENTS:
            conn.exec_driver_sql(statement)


def _add_missing_columns() -> None:
    """Add columns introduced after the initial release of a table."""
    if not _IS_SQLITE:
        return
    with engine.begin() as conn:
        existing = {
            row[1] for row in conn.exec_driver_sql("PRAGMA table_info(campaign_notes)")
        }
        if "folder" not in existing:
            conn.exec_driver_sql(
                "ALTER TABLE campaign_notes ADD COLUMN folder VARCHAR(200)"
            )
        if "tags" not in existing:
            conn.exec_driver_sql(
                "ALTER TABLE campaign_notes ADD COLUMN tags JSON NOT NULL DEFAULT '[]'"
            )


def init_db() -> None:
    """Initialize database tables."""
    logger.info("Creating database tables")

    # Import models here to ensure they are registered with the Base

    Base.metadata.create_all(bind=engine)
    _create_foreign_key_indexes()
    _add_missing_columns()
    logger.info("Database tables created successfully")
