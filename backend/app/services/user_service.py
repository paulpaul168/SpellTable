"""
User account management: authentication, registration, and admin user CRUD.

Database logic lives here; ``app/routes/auth.py`` keeps the HTTP concerns
(parsing, token creation, auth dependencies, status codes). Domain errors
are raised as exceptions; the routes map them to status codes
(``LoginError`` -> 401, ``UserValidationError`` -> 400,
``UserNotFoundError`` -> 404).
"""

from __future__ import annotations

from sqlalchemy.orm import Session

from ..core.auth import get_password_hash, verify_password
from ..models.user import User, UserCreate, UserUpdate


class LoginError(RuntimeError):
    """Username/password combination did not match any account."""


class UserValidationError(ValueError):
    """Invalid user input, or an operation the service refuses."""


class UserNotFoundError(LookupError):
    """A user account does not exist."""


def get_user(db: Session, user_id: int) -> User | None:
    """Return the user row, or None when it does not exist."""
    return db.query(User).filter(User.id == user_id).first()


def authenticate(db: Session, username: str, password: str) -> User:
    """Return the user when credentials match; raises otherwise."""
    user = db.query(User).filter(User.username == username).first()
    if not user or not verify_password(password, user.hashed_password):
        raise LoginError("Incorrect username or password")

    if not user.is_active:
        raise UserValidationError("Inactive user")

    return user


def register_user(db: Session, user: UserCreate) -> User:
    """Create a new user; username and email must be unique."""
    if db.query(User).filter(User.username == user.username).first():
        raise UserValidationError("Username already registered")

    if db.query(User).filter(User.email == user.email).first():
        raise UserValidationError("Email already registered")

    db_user = User(
        username=user.username,
        email=user.email,
        hashed_password=get_password_hash(user.password),
        role=user.role,
    )
    db.add(db_user)
    db.commit()
    db.refresh(db_user)
    return db_user


def list_users(db: Session) -> list[User]:
    """Return all user rows."""
    return db.query(User).all()


def update_user(db: Session, user_id: int, update: UserUpdate) -> User:
    """Update user fields; uniqueness checks guard username/email changes."""
    db_user = get_user(db, user_id)
    if not db_user:
        raise UserNotFoundError("User not found")

    if update.username is not None:
        existing = (
            db.query(User)
            .filter(User.username == update.username, User.id != user_id)
            .first()
        )
        if existing:
            raise UserValidationError("Username already exists")
        db_user.username = update.username

    if update.email is not None:
        existing = (
            db.query(User)
            .filter(User.email == update.email, User.id != user_id)
            .first()
        )
        if existing:
            raise UserValidationError("Email already exists")
        db_user.email = update.email

    if update.password is not None:
        db_user.hashed_password = get_password_hash(update.password)

    if update.role is not None:
        db_user.role = update.role

    if update.is_active is not None:
        db_user.is_active = update.is_active

    db.commit()
    db.refresh(db_user)
    return db_user


def delete_user(db: Session, user_id: int, current_user_id: int) -> None:
    """Delete a user; admins cannot delete themselves."""
    if current_user_id == user_id:
        raise UserValidationError("Cannot delete yourself")

    db_user = get_user(db, user_id)
    if not db_user:
        raise UserNotFoundError("User not found")

    db.delete(db_user)
    db.commit()


def set_admin_state(db: Session, user: User, admin_state: dict) -> None:
    """Persist the admin's free-form UI state."""
    user.admin_state = admin_state
    db.commit()
    db.refresh(user)
