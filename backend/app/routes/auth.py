"""
Authentication routes for user login, registration, and management.

User logic lives in ``app/services/user_service.py``; these endpoints
only handle HTTP concerns (parsing, token creation, auth dependencies,
status codes).
"""

from datetime import timedelta

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from ..core.auth import (
    ACCESS_TOKEN_EXPIRE_MINUTES,
    create_access_token,
    get_current_active_user,
    require_admin_role,
)
from ..core.database import get_db
from ..models.user import (
    Token,
    User,
    UserCreate,
    UserResponse,
    UserRole,
    UserUpdate,
)
from ..services.user_service import (
    LoginError,
    UserNotFoundError,
    UserValidationError,
    authenticate,
    delete_user,
    get_user,
    list_users,
    register_user,
    set_admin_state,
    update_user,
)

router = APIRouter()


@router.post("/login", response_model=Token)
async def login(user_credentials: dict, db: Session = Depends(get_db)):
    """Login endpoint."""
    try:
        user = authenticate(
            db,
            user_credentials.get("username", ""),
            user_credentials.get("password", ""),
        )
    except LoginError as e:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=str(e),
            headers={"WWW-Authenticate": "Bearer"},
        ) from e
    except UserValidationError as e:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=str(e)
        ) from e

    access_token_expires = timedelta(minutes=ACCESS_TOKEN_EXPIRE_MINUTES)
    access_token = create_access_token(
        data={"sub": user.username, "role": str(user.role)},
        expires_delta=access_token_expires,
    )

    return {
        "access_token": access_token,
        "token_type": "bearer",
        "user": UserResponse.model_validate(user),
    }


@router.post("/register", response_model=UserResponse)
async def register(user: UserCreate, db: Session = Depends(get_db)):
    """Register a new user (admin only)."""
    try:
        db_user = register_user(db, user)
    except UserValidationError as e:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=str(e)
        ) from e

    return UserResponse.model_validate(db_user)


@router.get("/users", response_model=list[UserResponse])
async def get_users(
    _current_user: User = Depends(require_admin_role), db: Session = Depends(get_db)
):
    """Get all users (admin only)."""
    return [UserResponse.model_validate(user) for user in list_users(db)]


@router.get("/users/{user_id}", response_model=UserResponse)
async def get_user_route(
    user_id: int,
    _current_user: User = Depends(require_admin_role),
    db: Session = Depends(get_db),
):
    """Get a specific user (admin only)."""
    user = get_user(db, user_id)
    if not user:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="User not found"
        )
    return UserResponse.model_validate(user)


@router.put("/users/{user_id}", response_model=UserResponse)
async def update_user_route(
    user_id: int,
    user_update: UserUpdate,
    _current_user: User = Depends(require_admin_role),
    db: Session = Depends(get_db),
):
    """Update a user (admin only)."""
    try:
        db_user = update_user(db, user_id, user_update)
    except UserNotFoundError as e:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(e)) from e
    except UserValidationError as e:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=str(e)
        ) from e

    return UserResponse.model_validate(db_user)


@router.delete("/users/{user_id}")
async def delete_user_route(
    user_id: int,
    current_user: User = Depends(require_admin_role),
    db: Session = Depends(get_db),
):
    """Delete a user (admin only)."""
    try:
        delete_user(db, user_id, current_user.id)
    except UserValidationError as e:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=str(e)
        ) from e
    except UserNotFoundError as e:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(e)) from e

    return {"message": "User deleted successfully"}


@router.get("/me", response_model=UserResponse)
async def get_current_user_info(current_user: User = Depends(get_current_active_user)):
    """Get current user information."""
    return UserResponse.model_validate(current_user)


@router.put("/me/admin-state")
async def update_admin_state(
    admin_state: dict,
    current_user: User = Depends(get_current_active_user),
    db: Session = Depends(get_db),
):
    """Update admin state for the current user."""
    if current_user.role != UserRole.ADMIN:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only admins can update admin state",
        )

    set_admin_state(db, current_user, admin_state)

    return {"message": "Admin state updated successfully"}


@router.get("/me/admin-state")
async def get_admin_state(current_user: User = Depends(get_current_active_user)):
    """Get admin state for the current user."""
    if current_user.role != UserRole.ADMIN:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only admins can access admin state",
        )

    return {"admin_state": current_user.admin_state or {}}
