"""
Campaign notes model and schemas.
"""

from datetime import datetime

from pydantic import BaseModel
from sqlalchemy import JSON, Column, DateTime, ForeignKey, Integer, String, Text
from sqlalchemy.orm import relationship

from .user import Base


class CampaignNote(Base):
    """Campaign note model for database."""

    __tablename__ = "campaign_notes"

    id = Column(Integer, primary_key=True, index=True)
    campaign_id = Column(
        Integer, ForeignKey("campaigns.id"), nullable=False, index=True
    )
    author_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    title = Column(String(200), nullable=False)
    content = Column(Text, nullable=False)
    folder = Column(String(200), nullable=True)
    tags = Column(JSON, nullable=False, default=list)
    created_at = Column(DateTime, default=datetime.utcnow, nullable=False)
    updated_at = Column(
        DateTime, default=datetime.utcnow, onupdate=datetime.utcnow, nullable=False
    )

    # Relationships
    campaign = relationship("Campaign", back_populates="notes")
    author = relationship("User", back_populates="campaign_notes")


class CampaignNoteCreate(BaseModel):
    """Schema for creating a new campaign note."""

    title: str
    content: str
    folder: str | None = None
    tags: list[str] = []


class CampaignNoteUpdate(BaseModel):
    """Schema for updating a campaign note."""

    title: str | None = None
    content: str | None = None
    folder: str | None = None
    tags: list[str] | None = None


class CampaignNoteResponse(BaseModel):
    """Schema for campaign note response."""

    id: int
    campaign_id: int
    author_id: int
    title: str
    content: str
    folder: str | None = None
    tags: list[str] = []
    created_at: datetime
    updated_at: datetime
    author_name: str

    class Config:
        from_attributes = True
