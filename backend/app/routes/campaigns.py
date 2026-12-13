"""
Campaign routes for managing campaigns and user assignments.

Campaign CRUD logic lives in ``app/services/campaign_service.py``; these
endpoints only handle HTTP concerns (parsing, auth, access, status codes).
"""

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from ..core.auth import get_current_active_user, require_admin_role
from ..core.database import get_db
from ..models.campaign import (
    Campaign,
    CampaignCreate,
    CampaignResponse,
    CampaignUpdate,
)
from ..models.user import User, UserResponse
from ..services.campaign_service import (
    CampaignNotFoundError,
    CampaignValidationError,
    create_campaign,
    delete_campaign,
    get_campaign,
    list_campaigns,
    to_response,
    update_campaign,
    user_has_campaign_access,
)

router = APIRouter()


def _load_accessible_campaign(db: Session, campaign_id: int, user: User) -> Campaign:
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


@router.post("/", response_model=CampaignResponse)
async def create_campaign_route(
    campaign: CampaignCreate,
    current_user: User = Depends(require_admin_role),
    db: Session = Depends(get_db),
):
    """Create a new campaign (admin only)."""
    try:
        return create_campaign(db, campaign, current_user)
    except CampaignValidationError as e:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=str(e)
        ) from e


@router.get("/", response_model=list[CampaignResponse])
async def get_campaigns(
    current_user: User = Depends(get_current_active_user),
    db: Session = Depends(get_db),
):
    """Get campaigns for the current user."""
    return list_campaigns(db, current_user)


@router.get("/{campaign_id}", response_model=CampaignResponse)
async def get_campaign_route(
    campaign_id: int,
    current_user: User = Depends(get_current_active_user),
    db: Session = Depends(get_db),
):
    """Get a specific campaign."""
    campaign = _load_accessible_campaign(db, campaign_id, current_user)
    return to_response(campaign)


@router.get("/{campaign_id}/users", response_model=list[UserResponse])
async def get_campaign_users(
    campaign_id: int,
    current_user: User = Depends(get_current_active_user),
    db: Session = Depends(get_db),
):
    """Get users assigned to a specific campaign."""
    campaign = _load_accessible_campaign(db, campaign_id, current_user)
    return [UserResponse.model_validate(user) for user in campaign.users]


@router.put("/{campaign_id}", response_model=CampaignResponse)
async def update_campaign_route(
    campaign_id: int,
    campaign_update: CampaignUpdate,
    current_user: User = Depends(require_admin_role),
    db: Session = Depends(get_db),
):
    """Update a campaign (admin only)."""
    try:
        return update_campaign(db, campaign_id, campaign_update, current_user)
    except CampaignNotFoundError as e:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(e)) from e
    except CampaignValidationError as e:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=str(e)
        ) from e


@router.delete("/{campaign_id}")
async def delete_campaign_route(
    campaign_id: int,
    _current_user: User = Depends(require_admin_role),
    db: Session = Depends(get_db),
):
    """Delete a campaign (admin only)."""
    try:
        delete_campaign(db, campaign_id)
    except CampaignNotFoundError as e:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(e)) from e
    return {"message": "Campaign deleted successfully"}
