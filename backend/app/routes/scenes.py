"""
This module contains the scenes routes for the FastAPI app.

Filesystem logic lives in ``app/services/scene_service.py``; these endpoints
only handle HTTP concerns (parsing, auth, status codes, responses).
"""

from typing import Any

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from fastapi.responses import FileResponse
from loguru import logger

from ..core.auth import get_current_active_user, require_admin_role
from ..models.scenes import FolderCreateRequest, FolderRenameRequest, SceneData
from ..models.user import User
from ..services.scene_service import (
    SceneNotFoundError,
    SceneValidationError,
    add_scene_image,
    create_folder,
    create_scene,
    delete_folder,
    delete_scene,
    delete_scene_image,
    list_scenes,
    load_scene,
    rename_folder,
    resolve_scene_image,
    resolve_table_handout,
    update_scene,
    upload_table_handout,
)

router = APIRouter()


@router.post("/save")
async def save_scene(
    scene: SceneData,
    _current_user: User = Depends(require_admin_role),
) -> dict[str, str]:
    """
    Save a new scene (Save As).
    """
    try:
        create_scene(scene)
        return {
            "message": "Scene saved successfully",
            "id": scene.id,
            "name": scene.name,
        }
    except SceneValidationError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except Exception as e:
        logger.exception(f"Error saving scene: {e}")
        raise HTTPException(status_code=500, detail=str(e)) from e


@router.get("/list")
async def list_scenes_route(
    _current_user: User = Depends(require_admin_role),
) -> dict[str, Any]:
    """
    List all scenes.
    """
    try:
        return list_scenes()
    except Exception as e:
        logger.exception(f"Error listing scenes: {e}")
        raise HTTPException(status_code=500, detail=str(e)) from e


@router.post("/folder")
async def create_folder_route(
    request: FolderCreateRequest,
    _current_user: User = Depends(require_admin_role),
) -> dict[str, str]:
    """
    Create a folder.
    """
    try:
        create_folder(request.parent_folder, request.folder_name)
        return {"message": "Folder created successfully"}
    except SceneValidationError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except Exception as e:
        logger.exception(f"Error creating folder: {e}")
        raise HTTPException(status_code=500, detail=str(e)) from e


@router.delete("/folder/{folder_path:path}")
async def delete_folder_route(
    folder_path: str,
    _current_user: User = Depends(require_admin_role),
) -> dict[str, str]:
    """
    Delete a folder.
    """
    try:
        delete_folder(folder_path)
        return {"message": "Folder deleted successfully"}
    except SceneValidationError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except SceneNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e)) from e
    except Exception as e:
        logger.exception(f"Error deleting folder: {e}")
        raise HTTPException(status_code=500, detail=str(e)) from e


@router.get("/load/{scene_id}")
async def load_scene_route(
    scene_id: str,
    _current_user: User = Depends(require_admin_role),
) -> dict[str, Any]:
    """
    Load a scene.
    """
    try:
        data = load_scene(scene_id)
        if data is None:
            raise HTTPException(status_code=404, detail="Scene not found")
        return data
    except HTTPException:
        raise
    except Exception as e:
        logger.exception(f"Error in load_scene: {e}")
        raise HTTPException(status_code=500, detail=str(e)) from e


@router.delete("/{scene_id}")
async def delete_scene_route(
    scene_id: str,
    _current_user: User = Depends(require_admin_role),
) -> dict[str, str]:
    """
    Delete a scene.
    """
    try:
        if not delete_scene(scene_id):
            raise HTTPException(status_code=404, detail="Scene not found")
        return {"message": "Scene deleted successfully"}
    except HTTPException:
        raise
    except Exception as e:
        logger.exception(f"Error in delete_scene: {e}")
        raise HTTPException(status_code=500, detail=str(e)) from e


@router.put("/{scene_id}")
async def update_scene_route(
    scene_id: str,
    scene: SceneData,
    _current_user: User = Depends(require_admin_role),
) -> dict[str, str]:
    """
    Update a scene.
    """
    try:
        update_scene(scene_id, scene)
        return {"message": "Scene updated successfully"}
    except SceneValidationError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except SceneNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e)) from e
    except Exception as e:
        logger.exception(f"Error in update_scene: {e}")
        raise HTTPException(status_code=500, detail=str(e)) from e


@router.post("/{scene_id}/image")
async def upload_scene_image(
    scene_id: str,
    file: UploadFile = File(...),
    _current_user: User = Depends(require_admin_role),
) -> dict[str, str]:
    """
    Upload a scene image.
    """
    try:
        content = await file.read()
        return add_scene_image(scene_id, file.filename, content)
    except SceneValidationError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except SceneNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e)) from e
    except Exception as e:
        logger.exception(f"Error in upload_scene_image: {e}")
        raise HTTPException(status_code=500, detail=str(e)) from e


@router.get("/image/{image_path:path}")
async def get_scene_image(
    image_path: str,
    _current_user: User = Depends(get_current_active_user),
) -> FileResponse:
    """
    Get a scene image (any authenticated user).
    Prefer /scenes/table-handout-image/... for public table hub handouts.
    """
    try:
        return FileResponse(resolve_scene_image(image_path))
    except SceneValidationError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except SceneNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e)) from e
    except Exception as e:
        logger.exception(f"Error in get_scene_image: {e}")
        raise HTTPException(status_code=500, detail=str(e)) from e


@router.get("/table-handout-image/{image_path:path}")
async def get_table_handout_image(image_path: str) -> FileResponse:
    """
    Public handout files for the player table hub (no auth).
    Only paths under table_handouts/ are allowed.
    """
    try:
        return FileResponse(resolve_table_handout(image_path))
    except SceneValidationError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except SceneNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e)) from e
    except Exception as e:
        logger.exception(f"Error in get_table_handout_image: {e}")
        raise HTTPException(status_code=500, detail=str(e)) from e


@router.post("/table-handout")
async def upload_table_handout_route(
    file: UploadFile = File(...),
    _current_user: User = Depends(require_admin_role),
) -> dict[str, str]:
    """
    Upload an image for the player table hub (letters / props).
    Stored under scenes/table_handouts/; served via GET /scenes/image/...
    """
    try:
        content = await file.read()
        return upload_table_handout(file.filename, content)
    except SceneValidationError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except Exception as e:
        logger.exception(f"Error in upload_table_handout: {e}")
        raise HTTPException(status_code=500, detail=str(e)) from e


@router.delete("/{scene_id}/image/{image_id}")
async def delete_scene_image_route(
    scene_id: str,
    image_id: str,
    _current_user: User = Depends(require_admin_role),
) -> dict[str, str]:
    """
    Delete a scene image.
    """
    try:
        delete_scene_image(scene_id, image_id)
        return {"message": "Image deleted successfully"}
    except SceneNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e)) from e
    except Exception as e:
        logger.exception(f"Error in delete_scene_image: {e}")
        raise HTTPException(status_code=500, detail=str(e)) from e


@router.put("/folder/{folder_path:path}")
async def rename_folder_route(
    folder_path: str,
    request: FolderRenameRequest,
    _current_user: User = Depends(require_admin_role),
) -> dict[str, str]:
    """Rename a folder in the scenes directory."""
    try:
        rename_folder(folder_path, request.new_name)
        return {"message": "Folder renamed successfully"}
    except SceneValidationError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except SceneNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e)) from e
    except Exception as e:
        logger.exception(f"Error in rename_folder: {e}")
        raise HTTPException(status_code=500, detail=str(e)) from e
