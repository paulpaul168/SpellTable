"""
Campaign notes routes for managing diary-style notes.

Note logic lives in ``app/services/campaign_note_service.py``; these
endpoints only handle HTTP concerns (parsing, auth, campaign access,
status codes).
"""

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from ..core.auth import get_current_active_user
from ..core.database import get_db
from ..models.campaign import Campaign
from ..models.campaign_notes import (
    CampaignNoteCreate,
    CampaignNoteResponse,
    CampaignNoteUpdate,
)
from ..models.user import User
from ..services.campaign_note_service import (
    NoteNotFoundError,
    NotePermissionError,
    create_note,
    delete_note,
    get_campaign,
    get_note,
    list_notes,
    update_note,
)
from ..services.campaign_service import user_has_campaign_access

router = APIRouter()


def _load_campaign(db: Session, campaign_id: int, user: User) -> Campaign:
    """Fetch the campaign; 404 when missing, 403 when the user lacks access."""
    campaign = get_campaign(db, campaign_id)
    if not campaign:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Campaign not found"
        )
    if not user_has_campaign_access(db, campaign_id, user):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Access denied to this campaign",
        )
    return campaign


@router.post("/campaigns/{campaign_id}/notes", response_model=CampaignNoteResponse)
async def create_campaign_note(
    campaign_id: int,
    note: CampaignNoteCreate,
    current_user: User = Depends(get_current_active_user),
    db: Session = Depends(get_db),
):
    """Create a new campaign note."""
    _load_campaign(db, campaign_id, current_user)
    return create_note(db, campaign_id, note, current_user)


@router.get("/campaigns/{campaign_id}/notes", response_model=list[CampaignNoteResponse])
async def get_campaign_notes(
    campaign_id: int,
    current_user: User = Depends(get_current_active_user),
    db: Session = Depends(get_db),
):
    """Get all notes for a campaign."""
    _load_campaign(db, campaign_id, current_user)
    return list_notes(db, campaign_id)


@router.get(
    "/campaigns/{campaign_id}/notes/{note_id}", response_model=CampaignNoteResponse
)
async def get_campaign_note(
    campaign_id: int,
    note_id: int,
    current_user: User = Depends(get_current_active_user),
    db: Session = Depends(get_db),
):
    """Get a specific campaign note."""
    _load_campaign(db, campaign_id, current_user)
    try:
        return get_note(db, campaign_id, note_id)
    except NoteNotFoundError as e:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(e)) from e


@router.put(
    "/campaigns/{campaign_id}/notes/{note_id}", response_model=CampaignNoteResponse
)
async def update_campaign_note(
    campaign_id: int,
    note_id: int,
    note_update: CampaignNoteUpdate,
    current_user: User = Depends(get_current_active_user),
    db: Session = Depends(get_db),
):
    """Update a campaign note (only author or admin can update)."""
    _load_campaign(db, campaign_id, current_user)
    try:
        return update_note(db, campaign_id, note_id, note_update, current_user)
    except NoteNotFoundError as e:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(e)) from e
    except NotePermissionError as e:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(e)) from e


@router.delete("/campaigns/{campaign_id}/notes/{note_id}")
async def delete_campaign_note(
    campaign_id: int,
    note_id: int,
    current_user: User = Depends(get_current_active_user),
    db: Session = Depends(get_db),
):
    """Delete a campaign note (only author or admin can delete)."""
    _load_campaign(db, campaign_id, current_user)
    try:
        delete_note(db, campaign_id, note_id, current_user)
    except NoteNotFoundError as e:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(e)) from e
    except NotePermissionError as e:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(e)) from e
    return {"message": "Note deleted successfully"}
