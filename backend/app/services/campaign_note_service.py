"""
Campaign notes: diary-style notes per campaign.

Database logic lives here; ``app/routes/campaign_notes.py`` keeps the HTTP
concerns (parsing, auth, campaign access, status codes). Domain errors are
raised as exceptions; the routes map them to status codes
(``NoteNotFoundError`` -> 404, ``NotePermissionError`` -> 403).
"""

from __future__ import annotations

from sqlalchemy.orm import Session

from ..models.campaign import Campaign
from ..models.campaign_notes import (
    CampaignNote,
    CampaignNoteCreate,
    CampaignNoteResponse,
    CampaignNoteUpdate,
)
from ..models.user import User


class NoteNotFoundError(LookupError):
    """A campaign note does not exist."""


class NotePermissionError(PermissionError):
    """The user may not edit or delete this note."""


def get_campaign(db: Session, campaign_id: int) -> Campaign | None:
    """Return the campaign row, or None when it does not exist."""
    return db.query(Campaign).filter(Campaign.id == campaign_id).first()


def _get_note(db: Session, campaign_id: int, note_id: int) -> CampaignNote | None:
    return (
        db.query(CampaignNote)
        .filter(CampaignNote.id == note_id, CampaignNote.campaign_id == campaign_id)
        .first()
    )


def _to_response(
    db: Session, note: CampaignNote, author_name: str | None = None
) -> CampaignNoteResponse:
    if author_name is None:
        author = db.query(User).filter(User.id == note.author_id).first()
        author_name = author.username if author else "Unknown"
    return CampaignNoteResponse(
        id=note.id,
        campaign_id=note.campaign_id,
        author_id=note.author_id,
        title=note.title,
        content=note.content,
        folder=note.folder,
        tags=note.tags or [],
        created_at=note.created_at,
        updated_at=note.updated_at,
        author_name=author_name,
    )


def create_note(
    db: Session, campaign_id: int, note: CampaignNoteCreate, author: User
) -> CampaignNoteResponse:
    """Create a new campaign note."""
    db_note = CampaignNote(
        campaign_id=campaign_id,
        author_id=author.id,
        title=note.title,
        content=note.content,
        folder=note.folder.strip() if note.folder else None,
        tags=[tag.strip() for tag in note.tags if tag.strip()],
    )

    db.add(db_note)
    db.commit()
    db.refresh(db_note)
    return _to_response(db, db_note)


def list_notes(db: Session, campaign_id: int) -> list[CampaignNoteResponse]:
    """Get all notes for a campaign, newest first."""
    notes = (
        db.query(CampaignNote)
        .filter(CampaignNote.campaign_id == campaign_id)
        .order_by(CampaignNote.created_at.desc())
        .all()
    )
    author_ids = {note.author_id for note in notes}
    names: dict[int, str] = {}
    if author_ids:
        authors = db.query(User).filter(User.id.in_(author_ids)).all()
        names = {author.id: author.username for author in authors}
    return [
        _to_response(db, note, names.get(note.author_id, "Unknown")) for note in notes
    ]


def get_note(db: Session, campaign_id: int, note_id: int) -> CampaignNoteResponse:
    """Get a specific campaign note."""
    note = _get_note(db, campaign_id, note_id)
    if not note:
        raise NoteNotFoundError("Note not found")
    return _to_response(db, note)


def update_note(
    db: Session,
    campaign_id: int,
    note_id: int,
    note_update: CampaignNoteUpdate,
    current_user: User,
) -> CampaignNoteResponse:
    """Update a note; only the author or an admin may edit."""
    note = _get_note(db, campaign_id, note_id)
    if not note:
        raise NoteNotFoundError("Note not found")

    if current_user.role != "admin" and note.author_id != current_user.id:
        raise NotePermissionError("Only the author or admin can edit this note")

    if note_update.title is not None:
        note.title = note_update.title
    if note_update.content is not None:
        note.content = note_update.content
    if note_update.folder is not None:
        # An empty string clears the folder.
        note.folder = note_update.folder.strip() or None
    if note_update.tags is not None:
        note.tags = [tag.strip() for tag in note_update.tags if tag.strip()]

    db.commit()
    db.refresh(note)
    return _to_response(db, note)


def delete_note(
    db: Session, campaign_id: int, note_id: int, current_user: User
) -> None:
    """Delete a note; only the author or an admin may delete."""
    note = _get_note(db, campaign_id, note_id)
    if not note:
        raise NoteNotFoundError("Note not found")

    if current_user.role != "admin" and note.author_id != current_user.id:
        raise NotePermissionError("Only the author or admin can delete this note")

    db.delete(note)
    db.commit()
