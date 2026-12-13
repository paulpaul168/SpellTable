"""
Shared pytest setup: isolated storage root, SQLite database, and API client.

Environment variables must be set before any ``app`` module is imported,
because ``app.core.constants`` and ``app.core.database`` bind storage paths
and the database URL at import time.
"""

import os
import tempfile
from pathlib import Path
from uuid import uuid4

os.environ["ALLOW_INSECURE_SECRET"] = "1"
os.environ["STORAGE_ROOT"] = tempfile.mkdtemp(prefix="spelltable-test-storage-")
os.environ["DATABASE_URL"] = (
    "sqlite:///"
    + (Path(tempfile.mkdtemp(prefix="spelltable-test-db-")) / "test.db").as_posix()
)

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

import main  # noqa: E402,F401  (importing creates the app and initializes the DB)
from app.core.auth import create_access_token, get_password_hash  # noqa: E402
from app.core.database import SessionLocal  # noqa: E402
from app.models.user import User, UserRole  # noqa: E402


@pytest.fixture()
def db():
    """SQLAlchemy session for direct DB seeding and assertions."""
    session = SessionLocal()
    try:
        yield session
    finally:
        session.close()


@pytest.fixture()
def client():
    """TestClient bound to the real application (all routers included)."""
    with TestClient(main.app) as test_client:
        yield test_client


def _make_user(role: UserRole) -> User:
    session = SessionLocal()
    try:
        suffix = uuid4().hex[:8]
        user = User(
            username=f"{role.value}-{suffix}",
            email=f"{role.value}-{suffix}@spelltable.test",
            hashed_password=get_password_hash("test-pass-123"),
            role=role,
        )
        session.add(user)
        session.commit()
        session.refresh(user)
        return user
    finally:
        session.close()


@pytest.fixture()
def admin_user():
    """An admin account committed to the test database."""
    return _make_user(UserRole.ADMIN)


@pytest.fixture()
def admin_headers(admin_user):
    """Bearer headers for the admin account."""
    token = create_access_token(data={"sub": admin_user.username})
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture()
def register(client):
    """Factory fixture: register a user via the API and return its payload."""

    def _register(username: str | None = None, password: str = "pw-123") -> dict:
        name = username or f"user-{uuid4().hex[:8]}"
        response = client.post(
            "/auth/register",
            json={
                "username": name,
                "email": f"{name}@spelltable.test",
                "password": password,
            },
        )
        assert response.status_code == 200, response.text
        return response.json()

    return _register


@pytest.fixture()
def user_headers(register):
    """Factory fixture: register a viewer and return (payload, bearer headers)."""
    payload = register()
    token = create_access_token(data={"sub": payload["username"]})
    return payload, {"Authorization": f"Bearer {token}"}
