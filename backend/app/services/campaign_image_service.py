"""
Campaign images: upload, listing, file serving, and deletion per campaign.

Database and upload-file logic lives here; ``app/routes/campaign_images.py``
keeps the HTTP concerns (parsing, auth, campaign access, status codes).
Domain errors are raised as exceptions; the routes map them to status codes
(``ImageValidationError`` -> 400, ``ImageNotFoundError`` -> 404,
``ImagePermissionError`` -> 403).
"""

from __future__ import annotations

import uuid
from pathlib import Path

from sqlalchemy.orm import Session

from ..core.constants import CAMPAIGN_IMAGES_DIR
from ..models.campaign import Campaign
from ..models.campaign_images import CampaignImage, CampaignImageResponse
from ..models.user import User

UPLOADS_DIR = Path(CAMPAIGN_IMAGES_DIR)
UPLOADS_DIR.mkdir(parents=True, exist_ok=True)

ALLOWED_CONTENT_TYPES = [
    "image/jpeg",
    "image/jpg",
    "image/png",
    "image/gif",
    "image/webp",
]
MAX_FILE_SIZE = 10 * 1024 * 1024  # 10MB


class ImageValidationError(ValueError):
    """Invalid image upload (type or size)."""


class ImageNotFoundError(LookupError):
    """A campaign image or its file does not exist."""


class ImagePermissionError(PermissionError):
    """The user may not delete this image."""


def get_campaign(db: Session, campaign_id: int) -> Campaign | None:
    """Return the campaign row, or None when it does not exist."""
    return db.query(Campaign).filter(Campaign.id == campaign_id).first()


def _get_image(db: Session, campaign_id: int, image_id: int) -> CampaignImage | None:
    return (
        db.query(CampaignImage)
        .filter(CampaignImage.id == image_id, CampaignImage.campaign_id == campaign_id)
        .first()
    )


def _to_response(
    db: Session,
    campaign_id: int,
    image: CampaignImage,
    uploader_name: str | None = None,
) -> CampaignImageResponse:
    if uploader_name is None:
        uploader = db.query(User).filter(User.id == image.uploaded_by).first()
        uploader_name = uploader.username if uploader else "Unknown"
    return CampaignImageResponse(
        id=image.id,
        campaign_id=image.campaign_id,
        uploaded_by=image.uploaded_by,
        filename=image.filename,
        original_filename=image.original_filename,
        file_path=image.file_path,
        file_size=image.file_size,
        mime_type=image.mime_type,
        description=image.description,
        created_at=image.created_at,
        uploader_name=uploader_name,
        url=f"/campaigns/{campaign_id}/images/{image.id}/file",
    )


def upload_image(
    db: Session,
    campaign_id: int,
    uploader: User,
    filename: str | None,
    content_type: str | None,
    content: bytes,
    description: str | None,
) -> CampaignImageResponse:
    """Save an uploaded image file and record it; cleans up the file on failure."""
    if content_type not in ALLOWED_CONTENT_TYPES:
        raise ImageValidationError(
            "Only image files (JPEG, PNG, GIF, WebP) are allowed"
        )

    if len(content) > MAX_FILE_SIZE:
        raise ImageValidationError("File size must be less than 10MB")

    file_extension = Path(filename or "").suffix
    unique_filename = f"{uuid.uuid4()}{file_extension}"
    file_path = UPLOADS_DIR / unique_filename

    try:
        with open(file_path, "wb") as buffer:
            buffer.write(content)

        db_image = CampaignImage(
            campaign_id=campaign_id,
            uploaded_by=uploader.id,
            filename=unique_filename,
            original_filename=filename,
            file_path=str(file_path),
            file_size=len(content),
            mime_type=content_type,
            description=description,
        )

        db.add(db_image)
        db.commit()
        db.refresh(db_image)
    except Exception:
        # Clean up file if database operation fails
        if file_path.exists():
            file_path.unlink()
        raise

    return _to_response(db, campaign_id, db_image)


def list_images(db: Session, campaign_id: int) -> list[CampaignImageResponse]:
    """Get all images for a campaign, newest first."""
    images = (
        db.query(CampaignImage)
        .filter(CampaignImage.campaign_id == campaign_id)
        .order_by(CampaignImage.created_at.desc())
        .all()
    )
    uploader_ids = {image.uploaded_by for image in images}
    names: dict[int, str] = {}
    if uploader_ids:
        uploaders = db.query(User).filter(User.id.in_(uploader_ids)).all()
        names = {uploader.id: uploader.username for uploader in uploaders}
    return [
        _to_response(db, campaign_id, image, names.get(image.uploaded_by, "Unknown"))
        for image in images
    ]


def get_image_file(
    db: Session, campaign_id: int, image_id: int
) -> tuple[Path, str, str]:
    """Return (file path, mime type, original filename) for an image."""
    image = _get_image(db, campaign_id, image_id)
    if not image:
        raise ImageNotFoundError("Image not found")

    file_path = Path(image.file_path)
    if not file_path.exists():
        raise ImageNotFoundError("Image file not found")

    return file_path, image.mime_type, image.original_filename


def delete_image(
    db: Session, campaign_id: int, image_id: int, current_user: User
) -> None:
    """Delete the image file and record; only the uploader or an admin may."""
    image = _get_image(db, campaign_id, image_id)
    if not image:
        raise ImageNotFoundError("Image not found")

    if current_user.role != "admin" and image.uploaded_by != current_user.id:
        raise ImagePermissionError("Only the uploader or admin can delete this image")

    file_path = Path(image.file_path)
    if file_path.exists():
        file_path.unlink()

    db.delete(image)
    db.commit()
