"""
This module contains the maps routes for the FastAPI app.

Map-library logic lives in ``app/services/map_service.py``; these endpoints
only handle HTTP concerns (parsing, auth, status codes, responses, and
background tile scheduling).
"""

from typing import Any

from fastapi import (
    APIRouter,
    BackgroundTasks,
    Body,
    Depends,
    File,
    Form,
    HTTPException,
    Query,
    UploadFile,
)
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse, JSONResponse, Response
from loguru import logger
from pydantic import BaseModel, ConfigDict, Field

from ..core.auth import require_admin_role
from ..models.map import FolderItem, FolderRenameRequest, MapData, MapOrderRequest
from ..models.user import User
from ..services import comfyui, map_layers, map_tiles
from ..services.map_service import (
    MapConflictError,
    MapNotFoundError,
    MapValidationError,
    accept_ai_draft,
    ai_edit_map,
    ai_inpaint_map,
    create_folder,
    delete_folder,
    delete_map,
    delete_portrait,
    generate_map,
    get_folder_structure,
    get_maps_in_structure,
    list_portraits,
    load_map_data,
    map_rel_path,
    move_map,
    normalize_folder_query,
    rename_folder,
    rename_map,
    replace_map_file,
    resolve_map_file_path,
    set_map_order,
    store_map_data,
    upload_map,
    upload_portrait,
)

router = APIRouter()


def _schedule_tile_generation(
    background_tasks: BackgroundTasks,
    rel_path: str,
    *,
    force: bool = False,
) -> None:
    if not map_tiles.is_tileable(rel_path):
        return

    def _run() -> None:
        try:
            map_tiles.generate_tiles_for_map(rel_path, force=force)
        except Exception as e:
            logger.exception(f"Background tile generation failed for {rel_path}: {e}")

    background_tasks.add_task(_run)


def _require_comfyui() -> None:
    if not comfyui.is_configured():
        raise HTTPException(
            status_code=503,
            detail="ComfyUI is not configured (set COMFYUI_BASE_URL)",
        )


@router.get("/list")
async def list_maps(
    _current_user: User = Depends(require_admin_role),
) -> dict[str, list[dict[str, Any]]]:
    """List all available maps with their folder structure."""
    return {"maps": get_maps_in_structure()}


@router.get("/folders")
async def list_folders(
    _current_user: User = Depends(require_admin_role),
) -> dict[str, list[FolderItem]]:
    """List all folders in the maps directory."""
    return {"folders": get_folder_structure()}


@router.get("/portraits")
async def list_portraits_route(
    folder: str | None = Query(
        default=None,
        description="Map folder whose portraits/ dir to list (all if omitted)",
    ),
    _current_user: User = Depends(require_admin_role),
) -> dict[str, list[dict[str, str]]]:
    """List player portrait images under maps/*/portraits/."""
    try:
        return {"portraits": list_portraits(folder)}
    except MapValidationError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e


@router.post("/portraits/{folder_path:path}")
async def upload_portrait_route(
    folder_path: str,
    file: UploadFile = File(...),
    character_name: str | None = Form(
        default=None,
        description="Rename file to this character (keeps extension)",
    ),
    _current_user: User = Depends(require_admin_role),
) -> dict[str, str]:
    """Upload a player portrait into maps/<folder>/portraits/."""
    try:
        return upload_portrait(
            folder_path, file.filename, character_name, await file.read()
        )
    except MapValidationError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except OSError as e:
        raise HTTPException(status_code=500, detail=str(e)) from e


@router.delete("/portraits/file/{image_path:path}")
async def delete_portrait_route(
    image_path: str,
    _current_user: User = Depends(require_admin_role),
) -> dict[str, str]:
    """Delete a player portrait file (must be under a portraits/ directory)."""
    try:
        normalized = delete_portrait(image_path)
        return {"message": "Portrait deleted successfully", "path": normalized}
    except MapValidationError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except MapNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e)) from e
    except OSError as e:
        raise HTTPException(status_code=500, detail=str(e)) from e


@router.put("/order")
async def set_map_order_route(
    request: MapOrderRequest,
    _current_user: User = Depends(require_admin_role),
) -> dict[str, str]:
    """Persist display order of maps within a folder (or root)."""
    try:
        set_map_order(request.folder or None, request.filenames)
        return {"message": "Map order saved"}
    except MapValidationError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except MapNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e)) from e


@router.post("/folder")
async def create_folder_route(
    folder_data: dict[str, str | None] = Body(...),
    _current_user: User = Depends(require_admin_role),
) -> dict[str, str]:
    """Create a new folder in the maps directory."""
    try:
        folder_name = create_folder(
            folder_data.get("folder_name") or folder_data.get("name"),
            folder_data.get("parent_folder") or folder_data.get("parent"),
        )
        return {"message": f"Folder '{folder_name}' created successfully"}
    except MapValidationError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except OSError as e:
        raise HTTPException(status_code=500, detail=str(e)) from e


@router.delete("/folder/{folder_path:path}")
async def delete_folder_route(
    folder_path: str,
    _current_user: User = Depends(require_admin_role),
) -> dict[str, str]:
    """Delete a folder and all its contents (full relative path)."""
    try:
        delete_folder(folder_path)
        return {"message": f"Folder '{folder_path}' deleted successfully"}
    except MapValidationError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except MapNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e)) from e
    except OSError as e:
        raise HTTPException(status_code=500, detail=str(e)) from e


@router.put("/folder/{folder_path:path}")
async def rename_folder_route(
    folder_path: str,
    request: FolderRenameRequest,
    _current_user: User = Depends(require_admin_role),
) -> dict[str, str]:
    """Rename a folder and update sidecar/scene folder references."""
    try:
        rename_folder(folder_path, request.new_name)
        return {"message": "Folder renamed successfully"}
    except MapValidationError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except MapNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e)) from e
    except OSError as e:
        raise HTTPException(status_code=500, detail=str(e)) from e


@router.post("/upload")
async def upload_map_route(
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    folder: str | None = Form(None),
    _current_user: User = Depends(require_admin_role),
) -> dict[str, str]:
    """Upload a map file, optionally to a specific folder."""
    try:
        result = upload_map(file.filename, await file.read(), folder)
        _schedule_tile_generation(
            background_tasks, map_rel_path(folder, result["filename"]), force=True
        )
        return result
    except MapValidationError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except OSError as e:
        raise HTTPException(status_code=500, detail=str(e)) from e


@router.post("/replace-file")
async def replace_map_file_route(
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    filename: str = Form(...),
    folder: str | None = Form(None),
    _current_user: User = Depends(require_admin_role),
) -> dict[str, str]:
    """Overwrite an existing library map with uploaded bytes and retile."""
    try:
        result = replace_map_file(filename, await file.read(), folder)
        _schedule_tile_generation(
            background_tasks, map_rel_path(folder, result["filename"]), force=True
        )
        return result
    except MapValidationError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except MapNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e)) from e
    except OSError as e:
        raise HTTPException(status_code=500, detail=str(e)) from e


class GenerateMapRequest(BaseModel):
    prompt: str = Field(min_length=1)
    negative: str | None = None
    width: int = Field(default=1024, ge=512, le=2048)
    height: int = Field(default=1024, ge=512, le=2048)
    seed: int | None = None
    folder: str | None = None
    filename: str | None = None
    # When set, run a full-map edit from this library image (img2img).
    source_name: str | None = Field(default=None, alias="sourceName")
    # Img2img strength for sourceName edits (lower = keep more of the image).
    denoise: float | None = Field(default=None, ge=0.05, le=1.0)

    model_config = ConfigDict(populate_by_name=True)


class AiEditRequest(BaseModel):
    name: str = Field(min_length=1)
    folder: str | None = None
    prompt: str = Field(min_length=1)
    negative: str | None = None
    seed: int | None = None


class AiInpaintPoint(BaseModel):
    x: float
    y: float


class AiInpaintRequest(BaseModel):
    name: str = Field(min_length=1)
    folder: str | None = None
    prompt: str = Field(min_length=1)
    negative: str | None = None
    seed: int | None = None
    points: list[AiInpaintPoint] = Field(min_length=3)


class AiDraftIdRequest(BaseModel):
    draft_id: str = Field(min_length=1, alias="draftId")

    model_config = ConfigDict(populate_by_name=True)


@router.get("/generate/status")
async def generate_status(
    _current_user: User = Depends(require_admin_role),
) -> dict[str, Any]:
    """Whether ComfyUI integration is enabled and reachable."""
    return await run_in_threadpool(comfyui.status)


@router.post("/generate")
async def generate_map_route(
    background_tasks: BackgroundTasks,
    body: GenerateMapRequest,
    _current_user: User = Depends(require_admin_role),
) -> dict[str, str]:
    """Generate a new map via ComfyUI, or edit an existing library map with a prompt."""
    _require_comfyui()
    try:
        result = await run_in_threadpool(
            generate_map,
            prompt=body.prompt,
            negative=body.negative,
            width=body.width,
            height=body.height,
            seed=body.seed,
            folder=body.folder,
            filename=body.filename,
            source_name=body.source_name,
            denoise=body.denoise,
        )
    except MapValidationError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except MapNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e)) from e
    except comfyui.ComfyCancelledError as e:
        raise HTTPException(status_code=409, detail=str(e)) from e
    except Exception as e:
        logger.exception("ComfyUI generate failed")
        raise HTTPException(status_code=502, detail=str(e)) from e

    _schedule_tile_generation(
        background_tasks,
        map_rel_path(result["folder"] or None, result["filename"]),
        force=True,
    )
    return result


@router.post("/ai/edit")
async def ai_edit_map_route(
    body: AiEditRequest,
    _current_user: User = Depends(require_admin_role),
) -> dict[str, Any]:
    """Full-map AI edit → admin-only draft (viewers unchanged until accept)."""
    _require_comfyui()
    try:
        return await run_in_threadpool(
            ai_edit_map,
            name=body.name,
            folder=body.folder,
            prompt=body.prompt,
            negative=body.negative,
            seed=body.seed,
        )
    except MapNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e)) from e
    except comfyui.ComfyCancelledError as e:
        raise HTTPException(status_code=409, detail=str(e)) from e
    except Exception as e:
        logger.exception("ComfyUI edit failed")
        raise HTTPException(status_code=502, detail=str(e)) from e


@router.post("/ai/inpaint")
async def ai_inpaint_map_route(
    body: AiInpaintRequest,
    _current_user: User = Depends(require_admin_role),
) -> dict[str, Any]:
    """Polygon inpaint → admin-only draft."""
    _require_comfyui()
    try:
        return await run_in_threadpool(
            ai_inpaint_map,
            name=body.name,
            folder=body.folder,
            prompt=body.prompt,
            negative=body.negative,
            seed=body.seed,
            points=[{"x": p.x, "y": p.y} for p in body.points],
        )
    except MapValidationError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except MapNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e)) from e
    except comfyui.ComfyCancelledError as e:
        raise HTTPException(status_code=409, detail=str(e)) from e
    except Exception as e:
        logger.exception("ComfyUI inpaint failed")
        raise HTTPException(status_code=502, detail=str(e)) from e


@router.get("/ai/draft/{draft_id}")
async def get_ai_draft(
    draft_id: str,
    _current_user: User = Depends(require_admin_role),
) -> Response:
    """Admin-only draft preview image."""
    path = comfyui.draft_image_path(draft_id)
    if path is None:
        raise HTTPException(status_code=404, detail="Draft not found")
    return FileResponse(path, media_type="image/webp", filename=path.name)


@router.post("/ai/accept")
async def accept_ai_draft_route(
    background_tasks: BackgroundTasks,
    body: AiDraftIdRequest,
    _current_user: User = Depends(require_admin_role),
) -> dict[str, Any]:
    """Save draft as a parented overlay layer (does not overwrite the base map)."""
    try:
        result = accept_ai_draft(body.draft_id)
    except MapNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e)) from e
    except OSError as e:
        raise HTTPException(status_code=500, detail=str(e)) from e
    except Exception as e:
        logger.exception("Failed to accept AI draft")
        raise HTTPException(status_code=500, detail=str(e)) from e

    _schedule_tile_generation(
        background_tasks,
        map_rel_path(result["folder"] or None, result["name"]),
        force=True,
    )
    return result


@router.post("/ai/discard")
async def discard_ai_draft(
    body: AiDraftIdRequest,
    _current_user: User = Depends(require_admin_role),
) -> dict[str, str]:
    """Discard an admin draft without changing the live map."""
    if not comfyui.delete_draft(body.draft_id):
        raise HTTPException(status_code=404, detail="Draft not found")
    return {"message": "Draft discarded"}


@router.post("/ai/cancel")
async def cancel_ai_job(
    _current_user: User = Depends(require_admin_role),
) -> dict[str, Any]:
    """Abort the in-flight ComfyUI generate/inpaint job."""
    _require_comfyui()
    return await run_in_threadpool(comfyui.interrupt)


class AiLayerRelative(BaseModel):
    x: float = 0
    y: float = 0
    scale: float = 1
    rotation: float = 0


class AiLayerPatchRequest(BaseModel):
    name: str = Field(min_length=1)
    folder: str | None = None
    relative: AiLayerRelative


@router.get("/ai/layers/{path:path}")
async def get_ai_layers(
    path: str,
    _current_user: User = Depends(require_admin_role),
) -> dict[str, Any]:
    """Return persisted AI overlay layers for a map (root or any layer in the tree)."""
    cleaned = path.replace("\\", "/").strip("/")
    slash = cleaned.rfind("/")
    if slash > 0:
        folder, name = cleaned[:slash], cleaned[slash + 1 :]
    else:
        folder, name = None, cleaned
    return map_layers.list_layers_for_map(folder, name)


@router.patch("/ai/layers")
async def patch_ai_layer(
    body: AiLayerPatchRequest,
    _current_user: User = Depends(require_admin_role),
) -> dict[str, Any]:
    """Update a layer's relative pose in the sidecar manifest."""
    folder = (body.folder or "").replace("\\", "/").strip("/") or None
    data = map_layers.patch_layer_relative(
        folder,
        body.name,
        {
            "x": body.relative.x,
            "y": body.relative.y,
            "scale": body.relative.scale,
            "rotation": body.relative.rotation,
        },
    )
    if data is None:
        raise HTTPException(status_code=404, detail="AI layer not found in manifest")
    return {
        "message": "Layer updated",
        "rootName": data.get("rootName"),
        "layers": data.get("layers"),
    }


@router.get("/tiles/meta/{path:path}")
async def get_map_tile_meta(
    path: str,
    background_tasks: BackgroundTasks,
) -> JSONResponse:
    """Return tile pyramid metadata; kicks off background tiling when missing."""
    try:
        if not map_tiles.is_tileable(path):
            raise HTTPException(status_code=400, detail="Map format is not tileable")
        source = map_tiles.source_path_for_rel(path)
        if not source.is_file():
            raise HTTPException(status_code=404, detail=f"Map not found: {path}")
        meta, should_generate = map_tiles.get_or_start_tile_meta(path)
        if should_generate:
            _schedule_tile_generation(background_tasks, path)
        cache = "public, max-age=86400" if meta.get("ready") else "public, max-age=5"
        return JSONResponse(content=meta, headers={"Cache-Control": cache})
    except HTTPException:
        raise
    except FileNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e)) from e
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except OSError as e:
        logger.exception(f"OSError in get_map_tile_meta: {e}")
        raise HTTPException(status_code=500, detail=str(e)) from e


@router.get("/tiles/overview/{path:path}")
async def get_map_tile_overview(path: str) -> FileResponse:
    """Low-res overview image used as underlay / thumbnail."""
    try:
        if not map_tiles.is_tileable(path):
            raise HTTPException(status_code=400, detail="Map format is not tileable")
        overview = await run_in_threadpool(map_tiles.get_overview_file, path)
        return FileResponse(
            overview,
            media_type="image/webp",
            headers={"Cache-Control": "public, max-age=86400"},
        )
    except HTTPException:
        raise
    except FileNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e)) from e
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except OSError as e:
        logger.exception(f"OSError in get_map_tile_overview: {e}")
        raise HTTPException(status_code=500, detail=str(e)) from e


@router.get("/tiles/{z}/{x}/{y}/{path:path}")
async def get_map_tile(
    z: int,
    x: int,
    y: int,
    path: str,
    background_tasks: BackgroundTasks,
) -> FileResponse:
    """Serve a single WebP map tile; starts background tiling if not ready."""
    try:
        if z < 0 or x < 0 or y < 0:
            raise HTTPException(status_code=400, detail="Invalid tile coordinates")
        if not map_tiles.is_tileable(path):
            raise HTTPException(status_code=400, detail="Map format is not tileable")
        if not map_tiles.tiles_are_fresh(path):
            _schedule_tile_generation(background_tasks, path)
        tile = map_tiles.get_tile_file(path, z, x, y)
        return FileResponse(
            tile,
            media_type="image/webp",
            headers={"Cache-Control": "public, max-age=31536000, immutable"},
        )
    except HTTPException:
        raise
    except FileNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e)) from e
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except OSError as e:
        logger.exception(f"OSError in get_map_tile: {e}")
        raise HTTPException(status_code=500, detail=str(e)) from e


@router.get("/file/{path:path}")
async def get_map(path: str) -> FileResponse:
    """Get a map file by path (open — viewers need this for the board)."""
    try:
        file_path = resolve_map_file_path(path)
        return FileResponse(
            file_path,
            headers={"Cache-Control": "public, max-age=86400"},
        )
    except MapNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e)) from e
    except OSError as e:
        logger.exception(f"OSError in get_map: {e}")
        raise HTTPException(status_code=500, detail=str(e)) from e


@router.put("/rename/{file_name}")
async def rename_map_route(
    file_name: str,
    rename_data: dict[str, str] = Body(...),
    folder: str | None = Query(None),
    _current_user: User = Depends(require_admin_role),
) -> dict[str, str | int]:
    """Rename a map file and update all scenes that reference it."""
    try:
        # Prefer body folder when present; else query; else legacy name-only lookup
        if "folder" in rename_data:
            folder_filter: str | None | object = (
                rename_data.get("folder") or ""
            ).replace("\\", "/").strip("/") or None
        else:
            folder_filter = normalize_folder_query(folder)
        return rename_map(file_name, rename_data.get("new_name"), folder_filter)
    except MapValidationError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except MapNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e)) from e
    except MapConflictError as e:
        raise HTTPException(status_code=409, detail=str(e)) from e
    except (OSError, ValueError) as e:
        raise HTTPException(status_code=500, detail=str(e)) from e


@router.put("/move/{file_name}")
async def move_map_route(
    file_name: str,
    move_data: dict[str, str] = Body(...),
    folder: str | None = Query(None),
    _current_user: User = Depends(require_admin_role),
) -> dict[str, str]:
    """Move a map file (and sidecar) to a different folder."""
    try:
        target_folder = move_data.get("folder") or None
        if "source_folder" in move_data:
            raw = move_data.get("source_folder") or ""
            source_filter: str | None | object = (
                raw.replace("\\", "/").strip("/") or None
            )
        else:
            source_filter = normalize_folder_query(folder)
        return move_map(file_name, target_folder, source_filter)
    except MapValidationError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except MapNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e)) from e
    except (OSError, ValueError) as e:
        raise HTTPException(status_code=500, detail=str(e)) from e


@router.delete("/file/{file_name}")
async def delete_map_route(
    file_name: str,
    folder: str | None = Query(None),
    _current_user: User = Depends(require_admin_role),
) -> dict[str, Any]:
    """Delete a map file (and cascade AI overlay layers when deleting from the library)."""
    try:
        return delete_map(file_name, normalize_folder_query(folder))
    except MapValidationError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except MapNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e)) from e
    except OSError as e:
        raise HTTPException(status_code=500, detail=str(e)) from e


@router.post("/data")
async def store_map_data_route(
    map_data: MapData,
    _current_user: User = Depends(require_admin_role),
) -> dict[str, str]:
    """Store map data including folder information."""
    try:
        return store_map_data(map_data)
    except MapValidationError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except OSError as e:
        raise HTTPException(status_code=500, detail=str(e)) from e


@router.get("/data/{map_name}")
async def load_map_data_route(
    map_name: str,
    _current_user: User = Depends(require_admin_role),
) -> dict[str, Any]:
    """Load map data for a specified map."""
    try:
        return load_map_data(map_name)
    except MapNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e)) from e
    except (OSError, ValueError) as e:
        raise HTTPException(status_code=500, detail=str(e)) from e
