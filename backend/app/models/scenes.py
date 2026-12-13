"""
This module contains the scene models.
"""

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field


class SceneImage(BaseModel):
    """
    A scene image model.
    """

    id: str
    name: str
    path: str


class TableHandout(BaseModel):
    """Handout shown on the player table hub (not the map viewer)."""

    model_config = ConfigDict(populate_by_name=True)

    kind: str = "scene"
    path: str
    name: str | None = None


class TableDisplay(BaseModel):
    """Live state for the /table player hub."""

    model_config = ConfigDict(populate_by_name=True)

    handout: TableHandout | None = None
    auto_show_monster_art: bool = Field(default=False, alias="autoShowMonsterArt")


class CompassSettings(BaseModel):
    """DM-configurable compass rose overlay for a scene."""

    model_config = ConfigDict(populate_by_name=True)

    visible: bool = True
    corner: Literal["top-left", "top-right", "bottom-left", "bottom-right"] = (
        "top-right"
    )
    rotation: int = 0


class SceneData(BaseModel):
    """
    A scene data model.
    """

    model_config = ConfigDict(populate_by_name=True)

    id: str
    name: str
    folder: str | None = None
    sort_order: int = Field(default=0, alias="sortOrder")
    maps: list[dict[str, Any]] = []
    active_map_id: str | None = Field(default=None, alias="activeMapId")
    grid_settings: dict[str, Any] = Field(
        default_factory=lambda: {"showGrid": True, "gridSize": 50},
        alias="gridSettings",
    )
    initiative_order: list[dict[str, Any]] = Field(
        default_factory=list,
        alias="initiativeOrder",
    )
    show_current_player: bool = Field(default=True, alias="showCurrentPlayer")
    encounter_history: list[dict[str, Any]] = Field(
        default_factory=list,
        alias="encounterHistory",
    )
    images: list[SceneImage] = []
    aoe_markers: list[dict[str, Any]] = Field(
        default_factory=list,
        alias="aoeMarkers",
    )
    fog_of_war: list[dict[str, Any]] = Field(
        default_factory=list,
        alias="fogOfWar",
    )
    table_display: TableDisplay | None = Field(default=None, alias="tableDisplay")
    compass: CompassSettings | None = None


class FolderCreateRequest(BaseModel):
    """
    A folder create request model.
    """

    folder_name: str
    parent_folder: str | None = None


class FolderRenameRequest(BaseModel):
    """
    A folder rename request model.
    """

    new_name: str
