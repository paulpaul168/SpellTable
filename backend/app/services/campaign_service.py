"""
Campaign CRUD: creation, listing, updates, deletion, and user assignments.

Database logic lives here; ``app/routes/campaigns.py`` keeps the HTTP
concerns (parsing, auth, campaign access, status codes). Domain errors are
raised as exceptions; the routes map them to status codes
(``CampaignValidationError`` -> 400, ``CampaignNotFoundError`` -> 404).
"""

from __future__ import annotations

from sqlalchemy.orm import Session, selectinload

from ..models.campaign import (
    Campaign,
    CampaignCreate,
    CampaignResponse,
    CampaignUpdate,
)
from ..models.user import User


class CampaignValidationError(ValueError):
    """Invalid campaign input, or an operation the service refuses."""


class CampaignNotFoundError(LookupError):
    """A campaign does not exist."""


def get_campaign(db: Session, campaign_id: int) -> Campaign | None:
    """Return the campaign row, or None when it does not exist."""
    return db.query(Campaign).filter(Campaign.id == campaign_id).first()


def user_has_campaign_access(db: Session, campaign_id: int, user: User) -> bool:
    """Admins always pass; membership is checked with a single EXISTS query."""
    if user.role == "admin":
        return True
    return (
        db.query(Campaign.id)
        .filter(Campaign.id == campaign_id, Campaign.users.any(id=user.id))
        .first()
        is not None
    )


def to_response(campaign: Campaign) -> CampaignResponse:
    """Shape a campaign row for the API (with user count)."""
    return CampaignResponse(
        id=campaign.id,
        name=campaign.name,
        description=campaign.description,
        is_active=campaign.is_active,
        created_by=campaign.created_by,
        created_at=campaign.created_at,
        updated_at=campaign.updated_at,
        user_count=len(campaign.users),
    )


def create_campaign(
    db: Session, campaign: CampaignCreate, creator: User
) -> CampaignResponse:
    """Create a campaign; the creator is always assigned."""
    existing = db.query(Campaign).filter(Campaign.name == campaign.name).first()
    if existing:
        raise CampaignValidationError("Campaign name already exists")

    db_campaign = Campaign(
        name=campaign.name, description=campaign.description, created_by=creator.id
    )

    if campaign.user_ids:
        users = db.query(User).filter(User.id.in_(campaign.user_ids)).all()
        db_campaign.users = users

    if creator not in db_campaign.users:
        db_campaign.users.append(creator)

    db.add(db_campaign)
    db.commit()
    db.refresh(db_campaign)
    return to_response(db_campaign)


def list_campaigns(db: Session, user: User) -> list[CampaignResponse]:
    """Admins see all campaigns; regular users only their assigned ones."""
    query = db.query(Campaign).options(selectinload(Campaign.users))
    if user.role != "admin":
        query = query.filter(Campaign.users.any(id=user.id))
    return [to_response(campaign) for campaign in query.all()]


def update_campaign(
    db: Session, campaign_id: int, update: CampaignUpdate, current_user: User
) -> CampaignResponse:
    """Update campaign fields; a rename checks name uniqueness."""
    db_campaign = get_campaign(db, campaign_id)
    if not db_campaign:
        raise CampaignNotFoundError("Campaign not found")

    if update.name is not None:
        existing = (
            db.query(Campaign)
            .filter(Campaign.name == update.name, Campaign.id != campaign_id)
            .first()
        )
        if existing:
            raise CampaignValidationError("Campaign name already exists")
        db_campaign.name = update.name

    if update.description is not None:
        db_campaign.description = update.description

    if update.is_active is not None:
        db_campaign.is_active = update.is_active

    if update.user_ids is not None:
        users = db.query(User).filter(User.id.in_(update.user_ids)).all()
        db_campaign.users = users
        # Only ensure the creator is in the campaign if they're not already there
        # This allows removing users but prevents the creator from being removed
        if (
            current_user.id == db_campaign.created_by
            and current_user not in db_campaign.users
        ):
            db_campaign.users.append(current_user)

    db.commit()
    db.refresh(db_campaign)
    return to_response(db_campaign)


def delete_campaign(db: Session, campaign_id: int) -> None:
    """Delete a campaign; raises when it does not exist."""
    db_campaign = get_campaign(db, campaign_id)
    if not db_campaign:
        raise CampaignNotFoundError("Campaign not found")
    db.delete(db_campaign)
    db.commit()
