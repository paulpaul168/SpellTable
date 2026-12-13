"""
Campaign images routes for managing image uploads.

Image and upload logic lives in ``app/services/campaign_image_service.py``;
these endpoints only handle HTTP concerns (parsing, auth, campaign access,
status codes).
"""

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile, status
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session

from ..core.auth import get_current_active_user
from ..core.database import get_db
from ..models.campaign import Campaign
from ..models.campaign_images import CampaignImageResponse
from ..models.user import User
from ..services.campaign_image_service import (
    ImageNotFoundError,
    ImagePermissionError,
    ImageValidationError,
    delete_image,
    get_campaign,
    get_image_file,
    list_images,
    upload_image,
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


@router.post("/campaigns/{campaign_id}/images", response_model=CampaignImageResponse)
async def upload_campaign_image(
    campaign_id: int,
    file: UploadFile = File(...),
    description: str = Form(None),
    current_user: User = Depends(get_current_active_user),
    db: Session = Depends(get_db),
):
    """Upload an image for a campaign."""
    _load_campaign(db, campaign_id, current_user)
    try:
        return upload_image(
            db,
            campaign_id,
            current_user,
            file.filename,
            file.content_type,
            await file.read(),
            description,
        )
    except ImageValidationError as e:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=str(e)
        ) from e
    except Exception as e:
        # Clean up file if database operation fails
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to upload image: {str(e)}",
        ) from e


@router.get(
    "/campaigns/{campaign_id}/images", response_model=list[CampaignImageResponse]
)
async def get_campaign_images(
    campaign_id: int,
    current_user: User = Depends(get_current_active_user),
    db: Session = Depends(get_db),
):
    """Get all images for a campaign."""
    _load_campaign(db, campaign_id, current_user)
    return list_images(db, campaign_id)


@router.get("/campaigns/{campaign_id}/images/{image_id}/file")
async def get_campaign_image_file(
    campaign_id: int,
    image_id: int,
    current_user: User = Depends(get_current_active_user),
    db: Session = Depends(get_db),
):
    """Get the actual image file."""
    _load_campaign(db, campaign_id, current_user)
    try:
        file_path, mime_type, original_filename = get_image_file(
            db, campaign_id, image_id
        )
    except ImageNotFoundError as e:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(e)) from e

    return FileResponse(
        path=file_path,
        media_type=mime_type,
        filename=original_filename,
    )


@router.delete("/campaigns/{campaign_id}/images/{image_id}")
async def delete_campaign_image(
    campaign_id: int,
    image_id: int,
    current_user: User = Depends(get_current_active_user),
    db: Session = Depends(get_db),
):
    """Delete a campaign image (only uploader or admin can delete)."""
    _load_campaign(db, campaign_id, current_user)
    try:
        delete_image(db, campaign_id, image_id, current_user)
    except ImageNotFoundError as e:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(e)) from e
    except ImagePermissionError as e:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(e)) from e
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to delete image: {str(e)}",
        ) from e

    return {"message": "Image deleted successfully"}
