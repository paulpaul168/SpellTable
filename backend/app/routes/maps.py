"""
This module contains the maps routes for the FastAPI app.
"""

import json
import os
import shutil
from pathlib import Path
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
from fastapi.responses import FileResponse, JSONResponse, Response
from loguru import logger
from pydantic import BaseModel, ConfigDict, Field

from ..core.auth import require_admin_role
from ..core.constants import MAPS_DIR, SCENES_DIR
from ..core.paths import safe_basename, safe_resolve
from ..models.map import FolderItem, FolderRenameRequest, MapData, MapOrderRequest
from ..models.user import User
from ..services import comfyui, map_layers, map_tiles

router = APIRouter()

IMAGE_EXTENSIONS = (".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".svg")
PORTRAIT_IMAGE_EXTENSIONS = (".png", ".jpg", ".jpeg", ".webp", ".gif")
ORDER_FILENAME = ".order.json"
PORTRAITS_DIRNAME = "portraits"


def _is_portraits_path(relative: str) -> bool:
    """True if relative path is or is under a portraits/ directory."""
    parts = relative.replace("\\", "/").strip("/").split("/")
    return any(p.lower() == PORTRAITS_DIRNAME for p in parts if p)


def ensure_folder_exists(folder_path: str) -> None:
    """Ensure the folder exists, creating it if necessary."""
    os.makedirs(folder_path, exist_ok=True)


def _dir_for_folder(folder: str | None) -> str:
    if folder:
        try:
            return str(safe_resolve(MAPS_DIR, folder))
        except ValueError as e:
            raise HTTPException(status_code=400, detail="Invalid folder path") from e
    return MAPS_DIR


def _order_file_path(folder: str | None) -> str:
    return os.path.join(_dir_for_folder(folder), ORDER_FILENAME)


def _read_order(folder: str | None) -> list[str]:
    path = _order_file_path(folder)
    if not os.path.exists(path):
        return []
    try:
        with open(file=path, encoding="utf-8") as f:
            data = json.load(f)
        if isinstance(data, list):
            return [str(x) for x in data]
        if isinstance(data, dict) and isinstance(data.get("filenames"), list):
            return [str(x) for x in data["filenames"]]
    except (OSError, json.JSONDecodeError) as e:
        logger.warning(f"Failed to read map order file {path}: {e}")
    return []


def _write_order(folder: str | None, filenames: list[str]) -> None:
    target_dir = _dir_for_folder(folder)
    ensure_folder_exists(target_dir)
    path = _order_file_path(folder)
    with open(file=path, mode="w", encoding="utf-8") as f:
        json.dump(filenames, f, indent=2)


def _sort_maps(maps: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Sort maps by per-folder .order.json, then by name."""
    by_folder: dict[str | None, list[dict[str, Any]]] = {}
    for m in maps:
        key = m.get("folder") or None
        by_folder.setdefault(key, []).append(m)

    sorted_maps: list[dict[str, Any]] = []
    for folder, group in by_folder.items():
        order = _read_order(folder)
        index = {name: i for i, name in enumerate(order)}

        def sort_key(
            item: dict[str, Any],
            _index: dict[str, int] = index,
            _order: list[str] = order,
        ) -> tuple[int, str]:
            name = item["name"]
            return (_index.get(name, len(_order)), name.lower())

        group.sort(key=sort_key)
        sorted_maps.extend(group)
    return sorted_maps


def get_folder_structure() -> list[FolderItem]:
    """Scan the maps directory and return the folder structure."""
    folders: list[FolderItem] = []

    for root, _, _ in os.walk(MAPS_DIR):
        rel_path = os.path.relpath(root, MAPS_DIR) if root != MAPS_DIR else ""
        if rel_path == "" or rel_path == ".":
            continue
        rel_path = rel_path.replace("\\", "/")
        if _is_portraits_path(rel_path):
            continue
        parent_raw = os.path.dirname(rel_path)
        parent = parent_raw.replace("\\", "/") if parent_raw else None
        folder_name = os.path.basename(rel_path)
        folders.append(FolderItem(name=folder_name, path=rel_path, parent=parent))

    return folders


def get_maps_in_structure() -> list[dict[str, Any]]:
    """Return all maps with their folder structure."""
    maps: list[dict[str, Any]] = []

    for root, _, files in os.walk(MAPS_DIR):
        for file in files:
            if file == ORDER_FILENAME:
                continue
            if map_layers.is_manifest_filename(file):
                continue
            if file.lower().endswith(IMAGE_EXTENSIONS):
                # AI overlay layers are attached via .ai_layers.json when the
                # base map is added to a scene — hide them from the library picker.
                if map_layers.is_ai_layer_filename(file):
                    continue
                rel_path = os.path.relpath(root, MAPS_DIR) if root != MAPS_DIR else ""
                folder = None if rel_path in ("", ".") else rel_path.replace("\\", "/")
                if folder and _is_portraits_path(folder):
                    continue
                maps.append({"name": file, "folder": folder})

    return _sort_maps(maps)


def _walk_scene_json_files() -> list[str]:
    paths: list[str] = []
    if not os.path.exists(SCENES_DIR):
        return paths
    for root, _, files in os.walk(SCENES_DIR):
        for file in files:
            if file.endswith(".json") and file != "current_scene.json":
                paths.append(os.path.join(root, file))
    return paths


def _update_scene_map_folders(
    old_folder: str, new_folder: str | None, map_name: str | None = None
) -> int:
    """Update folder field on scene map refs. If map_name is set, only that name."""
    updated = 0
    for scene_path in _walk_scene_json_files():
        try:
            with open(file=scene_path, encoding="utf-8") as f:
                scene_data = json.load(f)
        except (OSError, json.JSONDecodeError):
            continue

        changed = False
        maps = scene_data.get("maps")
        if isinstance(maps, list):
            for map_ref in maps:
                if not isinstance(map_ref, dict):
                    continue
                if map_name and map_ref.get("name") != map_name:
                    continue
                current = map_ref.get("folder") or None
                if current == old_folder:
                    if new_folder:
                        map_ref["folder"] = new_folder
                    else:
                        map_ref.pop("folder", None)
                    changed = True
                elif current and (
                    current.startswith(old_folder + "/")
                    or current.startswith(old_folder + os.sep)
                ):
                    suffix = current[len(old_folder) :]
                    map_ref["folder"] = (
                        ((new_folder or "") + suffix).replace("\\", "/").lstrip("/")
                    )
                    if not map_ref["folder"]:
                        map_ref.pop("folder", None)
                    changed = True

        if changed:
            with open(file=scene_path, mode="w", encoding="utf-8") as f:
                json.dump(scene_data, f, indent=2)
            updated += 1
    return updated


@router.get("/list")
async def list_maps(
    _current_user: User = Depends(require_admin_role),
) -> dict[str, list[dict[str, Any]]]:
    """List all available maps with their folder structure."""
    maps = get_maps_in_structure()
    return {"maps": maps}


@router.get("/folders")
async def list_folders(
    _current_user: User = Depends(require_admin_role),
) -> dict[str, list[FolderItem]]:
    """List all folders in the maps directory."""
    folders = get_folder_structure()
    return {"folders": folders}


@router.get("/portraits")
async def list_portraits(
    folder: str | None = Query(
        default=None,
        description="Map folder whose portraits/ dir to list (all if omitted)",
    ),
    _current_user: User = Depends(require_admin_role),
) -> dict[str, list[dict[str, str]]]:
    """List player portrait images under maps/*/portraits/."""
    portraits: list[dict[str, str]] = []

    if folder:
        folder_norm = folder.replace("\\", "/").strip("/")
        if _is_portraits_path(folder_norm):
            raise HTTPException(status_code=400, detail="Invalid folder")
        search_roots = [os.path.join(MAPS_DIR, folder_norm, PORTRAITS_DIRNAME)]
    else:
        search_roots = []
        for root, dirs, _files in os.walk(MAPS_DIR):
            # Only scan portraits dirs; don't descend into them for nested walks
            if PORTRAITS_DIRNAME in dirs:
                search_roots.append(os.path.join(root, PORTRAITS_DIRNAME))
            dirs[:] = [d for d in dirs if d.lower() != PORTRAITS_DIRNAME]

    for portraits_dir in search_roots:
        if not os.path.isdir(portraits_dir):
            continue
        parent = os.path.relpath(os.path.dirname(portraits_dir), MAPS_DIR)
        parent_folder = "" if parent in ("", ".") else parent.replace("\\", "/")
        for file in sorted(os.listdir(portraits_dir)):
            if not file.lower().endswith(PORTRAIT_IMAGE_EXTENSIONS):
                continue
            if parent_folder:
                rel = f"{parent_folder}/{PORTRAITS_DIRNAME}/{file}"
            else:
                rel = f"{PORTRAITS_DIRNAME}/{file}"
            portraits.append(
                {
                    "folder": parent_folder,
                    "name": file,
                    "path": rel.replace("\\", "/"),
                }
            )

    return {"portraits": portraits}


@router.post("/portraits/{folder_path:path}")
async def upload_portrait(
    folder_path: str,
    file: UploadFile = File(...),
    character_name: str | None = Form(
        default=None,
        description="Rename file to this character (keeps extension)",
    ),
    _current_user: User = Depends(require_admin_role),
) -> dict[str, str]:
    """Upload a player portrait into maps/<folder>/portraits/."""
    folder_norm = folder_path.replace("\\", "/").strip("/")
    if (
        not folder_norm
        or _is_portraits_path(folder_norm)
        or ".." in folder_norm.split("/")
    ):
        raise HTTPException(status_code=400, detail="Invalid folder")

    original = file.filename or "portrait.png"
    ext = os.path.splitext(original)[1].lower()
    if ext not in PORTRAIT_IMAGE_EXTENSIONS:
        raise HTTPException(status_code=400, detail="Unsupported image type")

    # Prefer character name so auto-match works (e.g. Lyndon.png)
    base_source = (character_name or "").strip() or os.path.splitext(original)[0]
    safe_base = (
        "".join(c if c.isalnum() or c in "._- " else "_" for c in base_source).strip(
            " ._"
        )
        or "portrait"
    )
    safe_name = f"{safe_base}{ext}"

    portraits_dir = os.path.join(MAPS_DIR, folder_norm, PORTRAITS_DIRNAME)
    ensure_folder_exists(portraits_dir)
    dest = os.path.join(portraits_dir, safe_name)
    content = await file.read()
    with open(dest, "wb") as buffer:
        buffer.write(content)

    relative = f"{folder_norm}/{PORTRAITS_DIRNAME}/{safe_name}".replace("\\", "/")
    return {
        "message": "Portrait uploaded successfully",
        "path": relative,
        "name": safe_name,
        "folder": folder_norm,
    }


@router.delete("/portraits/file/{image_path:path}")
async def delete_portrait(
    image_path: str,
    _current_user: User = Depends(require_admin_role),
) -> dict[str, str]:
    """Delete a player portrait file (must be under a portraits/ directory)."""
    normalized = image_path.replace("\\", "/").lstrip("/")
    if (
        not normalized
        or ".." in normalized.split("/")
        or not _is_portraits_path(normalized)
    ):
        raise HTTPException(status_code=400, detail="Invalid portrait path")

    root = os.path.realpath(MAPS_DIR)
    file_path = os.path.realpath(os.path.join(MAPS_DIR, normalized))
    if file_path != root and not file_path.startswith(root + os.sep):
        raise HTTPException(status_code=400, detail="Invalid portrait path")
    if not os.path.isfile(file_path):
        raise HTTPException(status_code=404, detail="Portrait not found")

    try:
        os.remove(file_path)
    except OSError as e:
        raise HTTPException(status_code=500, detail=str(e)) from e

    return {"message": "Portrait deleted successfully", "path": normalized}


@router.put("/order")
async def set_map_order(
    request: MapOrderRequest,
    _current_user: User = Depends(require_admin_role),
) -> dict[str, str]:
    """Persist display order of maps within a folder (or root)."""
    folder = request.folder or None
    target = _dir_for_folder(folder)
    if not os.path.isdir(target):
        raise HTTPException(status_code=404, detail="Folder not found")
    _write_order(folder, request.filenames)
    return {"message": "Map order saved"}


@router.post("/folder")
async def create_folder(
    folder_data: dict[str, str | None] = Body(...),
    _current_user: User = Depends(require_admin_role),
) -> dict[str, str]:
    """Create a new folder in the maps directory."""
    folder_name = (
        folder_data.get("folder_name") or folder_data.get("name") or ""
    ).strip()
    parent_folder = folder_data.get("parent_folder") or folder_data.get("parent")

    if not folder_name:
        raise HTTPException(status_code=400, detail="Folder name is required")
    if "/" in folder_name or "\\" in folder_name or folder_name in (".", ".."):
        raise HTTPException(status_code=400, detail="Invalid folder name")

    relative = folder_name
    if parent_folder:
        relative = f"{parent_folder}/{folder_name}"

    try:
        folder_path = safe_resolve(MAPS_DIR, relative)
    except ValueError as e:
        raise HTTPException(status_code=400, detail="Invalid folder path") from e

    try:
        os.makedirs(folder_path, exist_ok=True)
        return {"message": f"Folder '{folder_name}' created successfully"}
    except OSError as e:
        raise HTTPException(status_code=500, detail=str(e)) from e


@router.delete("/folder/{folder_path:path}")
async def delete_folder(
    folder_path: str,
    _current_user: User = Depends(require_admin_role),
) -> dict[str, str]:
    """Delete a folder and all its contents (full relative path)."""
    try:
        full_path = safe_resolve(MAPS_DIR, folder_path)
    except ValueError as e:
        raise HTTPException(status_code=400, detail="Invalid folder path") from e

    if full_path == Path(MAPS_DIR).resolve():
        raise HTTPException(status_code=400, detail="Refusing to delete the maps root")

    if not os.path.exists(full_path):
        raise HTTPException(status_code=404, detail=f"Folder '{folder_path}' not found")

    try:
        shutil.rmtree(full_path)
        map_tiles.delete_tiles_under_folder(folder_path)
        return {"message": f"Folder '{folder_path}' deleted successfully"}
    except (OSError, shutil.Error) as e:
        raise HTTPException(status_code=500, detail=str(e)) from e


@router.put("/folder/{folder_path:path}")
async def rename_folder(
    folder_path: str,
    request: FolderRenameRequest,
    _current_user: User = Depends(require_admin_role),
) -> dict[str, str]:
    """Rename a folder and update sidecar/scene folder references."""
    try:
        old_path = safe_resolve(MAPS_DIR, folder_path)
    except ValueError as e:
        raise HTTPException(status_code=400, detail="Invalid folder path") from e
    if not old_path.exists():
        raise HTTPException(status_code=404, detail="Folder not found")

    new_name = (request.new_name or "").strip()
    if not new_name or "/" in new_name or "\\" in new_name or new_name in (".", ".."):
        raise HTTPException(status_code=400, detail="Invalid folder name")

    new_path = old_path.parent / new_name
    if new_path.exists():
        raise HTTPException(
            status_code=400,
            detail=f"A folder named '{request.new_name}' already exists",
        )

    os.rename(old_path, new_path)

    parent = os.path.dirname(folder_path).replace("\\", "/")
    new_folder = (
        f"{parent}/{request.new_name}" if parent and parent != "." else request.new_name
    )
    new_folder = new_folder.replace("\\", "/")

    # Update sidecars under the renamed tree
    for root, _, files in os.walk(new_path):
        for file in files:
            if not file.endswith(".json") or file == ORDER_FILENAME:
                continue
            if file.lower().endswith(IMAGE_EXTENSIONS):
                continue
            # sidecar is {image}.json — skip if not paired; still try update folder field
            file_path = os.path.join(root, file)
            try:
                with open(file=file_path, encoding="utf-8") as f:
                    data = json.load(f)
                if not isinstance(data, dict):
                    continue
                current = data.get("folder")
                if current == folder_path:
                    data["folder"] = new_folder
                elif isinstance(current, str) and (
                    current.startswith(folder_path + "/")
                    or current.startswith(folder_path + os.sep)
                ):
                    data["folder"] = (new_folder + current[len(folder_path) :]).replace(
                        "\\", "/"
                    )
                else:
                    continue
                with open(file=file_path, mode="w", encoding="utf-8") as f:
                    json.dump(data, f, indent=2)
            except (OSError, json.JSONDecodeError):
                continue

    _update_scene_map_folders(folder_path, new_folder)
    map_tiles.rename_tiles_under_folder(folder_path, new_folder)
    return {"message": "Folder renamed successfully"}


_FOLDER_UNSPECIFIED = object()


def _map_key(folder: str | None, name: str) -> str:
    """Stable folder+name identity matching the frontend mapKey helper."""
    cleaned = (folder or "").replace("\\", "/").strip("/")
    return f"{cleaned}/{name}" if cleaned else name


def _normalize_folder_query(folder: str | None) -> str | None | object:
    """
    Interpret optional folder query.

    Returns a sentinel when the query was omitted (legacy name-only lookup).
    Empty string means root (folder is None).
    """
    if folder is None:
        return _FOLDER_UNSPECIFIED
    cleaned = folder.replace("\\", "/").strip("/")
    return cleaned or None


def _folders_equal(a: str | None, b: str | None) -> bool:
    na = (a or "").replace("\\", "/").strip("/") or None
    nb = (b or "").replace("\\", "/").strip("/") or None
    return na == nb


def _map_rel_path(folder: str | None, filename: str) -> str:
    if folder:
        return f"{folder.replace(chr(92), '/').strip('/')}/{filename}"
    return filename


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


@router.post("/upload")
async def upload_map(
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    folder: str | None = Form(None),
    _current_user: User = Depends(require_admin_role),
) -> dict[str, str]:
    """Upload a map file, optionally to a specific folder."""
    try:
        target_dir = _dir_for_folder(folder)
        ensure_folder_exists(target_dir)

        if file.filename is None:
            raise HTTPException(status_code=400, detail="File name is required")

        try:
            name = safe_basename(file.filename)
            file_path = safe_resolve(target_dir, name)
        except ValueError as e:
            raise HTTPException(status_code=400, detail="Invalid file name") from e

        with open(file_path, "wb") as f:
            content = await file.read()
            f.write(content)

        # Append to order file so new uploads appear at end
        order = _read_order(folder or None)
        if name not in order:
            order.append(name)
            _write_order(folder or None, order)

        rel_path = _map_rel_path(folder, name)
        _schedule_tile_generation(background_tasks, rel_path, force=True)

        return {
            "filename": name,
            "folder": "" if folder is None else folder,
        }
    except OSError as e:
        raise HTTPException(status_code=500, detail=str(e)) from e


@router.post("/replace-file")
async def replace_map_file(
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    filename: str = Form(...),
    folder: str | None = Form(None),
    _current_user: User = Depends(require_admin_role),
) -> dict[str, str]:
    """Overwrite an existing library map with uploaded bytes and retile."""
    clean_folder = (folder or "").replace("\\", "/").strip("/") or None
    name = os.path.basename((filename or "").strip())
    if not name:
        raise HTTPException(status_code=400, detail="filename is required")
    if not name.lower().endswith(IMAGE_EXTENSIONS):
        raise HTTPException(status_code=400, detail="Unsupported image type")

    target_dir = _dir_for_folder(clean_folder)
    ensure_folder_exists(target_dir)
    file_path = os.path.join(target_dir, name)
    if not os.path.isfile(file_path):
        raise HTTPException(status_code=404, detail="Map file not found")

    try:
        content = await file.read()
        if not content:
            raise HTTPException(status_code=400, detail="Empty file")
        with open(file_path, "wb") as f:
            f.write(content)
    except HTTPException:
        raise
    except OSError as e:
        raise HTTPException(status_code=500, detail=str(e)) from e

    rel_path = _map_rel_path(clean_folder, name)
    map_tiles.delete_tiles_for_map(rel_path)
    _schedule_tile_generation(background_tasks, rel_path, force=True)
    return {"filename": name, "folder": clean_folder or ""}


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


def _require_comfyui() -> None:
    if not comfyui.is_configured():
        raise HTTPException(
            status_code=503,
            detail="ComfyUI is not configured (set COMFYUI_BASE_URL)",
        )


def _sanitize_generated_filename(prompt: str, explicit: str | None) -> str:
    if explicit:
        name = explicit.strip()
        if not name.lower().endswith((".png", ".webp", ".jpg", ".jpeg")):
            name = f"{name}.png"
        return os.path.basename(name)
    slug = "".join(c if c.isalnum() or c in "-_ " else "" for c in prompt[:40]).strip()
    slug = slug.replace(" ", "_") or "generated_map"
    return f"{slug}_{os.urandom(3).hex()}.png"


@router.get("/generate/status")
async def generate_status(
    _current_user: User = Depends(require_admin_role),
) -> dict[str, Any]:
    """Whether ComfyUI integration is enabled and reachable."""
    return comfyui.status()


@router.post("/generate")
async def generate_map(
    background_tasks: BackgroundTasks,
    body: GenerateMapRequest,
    _current_user: User = Depends(require_admin_role),
) -> dict[str, str]:
    """Generate a new map via ComfyUI, or edit an existing library map with a prompt."""
    _require_comfyui()
    folder = (body.folder or "").replace("\\", "/").strip("/") or None
    source_name = (body.source_name or "").strip() or None

    try:
        if source_name:
            from io import BytesIO

            from PIL import Image

            source = comfyui.resolve_map_source(folder, source_name)
            if not source.is_file():
                raise HTTPException(status_code=404, detail="Source map not found")
            with Image.open(source) as img:
                width, height = img.size
                buf = BytesIO()
                img.convert("RGBA").save(buf, format="PNG")
                base_png = buf.getvalue()
            mask_png = comfyui.polygon_to_mask_png(
                width,
                height,
                [
                    {"x": 0, "y": 0},
                    {"x": width, "y": 0},
                    {"x": width, "y": height},
                    {"x": 0, "y": height},
                ],
            )
            refine_prompt = comfyui.build_refine_prompt(body.prompt)
            denoise = (
                body.denoise
                if body.denoise is not None
                else comfyui.REFINE_DENOISE_DEFAULT
            )
            image_bytes = comfyui.inpaint_image(
                base_png=base_png,
                mask_png=mask_png,
                prompt=refine_prompt,
                negative=body.negative,
                seed=body.seed,
                width=width,
                height=height,
                denoise=denoise,
            )
            # Keep the existing library name unless an explicit filename is passed.
            filename = _sanitize_generated_filename(
                body.prompt, body.filename or source_name
            )
        else:
            image_bytes = comfyui.generate_image(
                prompt=body.prompt,
                negative=body.negative,
                width=body.width,
                height=body.height,
                seed=body.seed,
            )
            filename = _sanitize_generated_filename(body.prompt, body.filename)
    except HTTPException:
        raise
    except comfyui.ComfyCancelledError as e:
        raise HTTPException(status_code=409, detail=str(e)) from e
    except Exception as e:
        logger.exception("ComfyUI generate failed")
        raise HTTPException(status_code=502, detail=str(e)) from e

    target_dir = _dir_for_folder(folder)
    ensure_folder_exists(target_dir)
    file_path = os.path.join(target_dir, filename)
    with open(file_path, "wb") as f:
        f.write(image_bytes)

    order = _read_order(folder)
    if filename not in order:
        order.append(filename)
        _write_order(folder, order)

    rel_path = _map_rel_path(folder, filename)
    map_tiles.delete_tiles_for_map(rel_path)
    _schedule_tile_generation(background_tasks, rel_path, force=True)
    return {"filename": filename, "folder": folder or ""}


@router.post("/ai/edit")
async def ai_edit_map(
    body: AiEditRequest,
    _current_user: User = Depends(require_admin_role),
) -> dict[str, Any]:
    """Full-map AI edit → admin-only draft (viewers unchanged until accept)."""
    _require_comfyui()
    folder = (body.folder or "").replace("\\", "/").strip("/") or None
    source = comfyui.resolve_map_source(folder, body.name)
    if not source.is_file():
        raise HTTPException(status_code=404, detail="Map file not found")

    from io import BytesIO

    from PIL import Image

    try:
        with Image.open(source) as img:
            width, height = img.size
            buf = BytesIO()
            img.convert("RGBA").save(buf, format="PNG")
            base_png = buf.getvalue()
        # Full-white mask = edit entire image
        mask_png = comfyui.polygon_to_mask_png(
            width,
            height,
            [
                {"x": 0, "y": 0},
                {"x": width, "y": 0},
                {"x": width, "y": height},
                {"x": 0, "y": height},
            ],
        )
        result = comfyui.inpaint_image(
            base_png=base_png,
            mask_png=mask_png,
            prompt=body.prompt,
            negative=body.negative,
            seed=body.seed,
            width=width,
            height=height,
        )
    except comfyui.ComfyCancelledError as e:
        raise HTTPException(status_code=409, detail=str(e)) from e
    except Exception as e:
        logger.exception("ComfyUI edit failed")
        raise HTTPException(status_code=502, detail=str(e)) from e

    map_key = _map_key(folder, body.name)
    # Full-map edit → full-size opaque overlay (removable layer on accept).
    overlay_png, _rel = map_layers.build_transparent_overlay(result, mask_png, box=None)
    meta = comfyui.save_draft(
        map_key=map_key,
        image_bytes=result,
        prompt=body.prompt,
        negative=body.negative,
        seed=body.seed,
        kind="edit",
        mask_bytes=mask_png,
        overlay_bytes=overlay_png,
        box={"left": 0, "top": 0, "right": width, "bottom": height},
    )
    return {
        "draftId": meta["draftId"],
        "mapKey": map_key,
        "previewUrl": f"/maps/ai/draft/{meta['draftId']}",
    }


@router.post("/ai/inpaint")
async def ai_inpaint_map(
    body: AiInpaintRequest,
    _current_user: User = Depends(require_admin_role),
) -> dict[str, Any]:
    """Polygon inpaint → admin-only draft."""
    _require_comfyui()
    folder = (body.folder or "").replace("\\", "/").strip("/") or None
    source = comfyui.resolve_map_source(folder, body.name)
    if not source.is_file():
        raise HTTPException(status_code=404, detail="Map file not found")

    from io import BytesIO

    from PIL import Image

    with Image.open(source) as img:
        buf = BytesIO()
        img.convert("RGBA").save(buf, format="PNG")
        base_png = buf.getvalue()
    points = [{"x": p.x, "y": p.y} for p in body.points]
    try:
        result, mask_png, overlay_png, region_meta = comfyui.inpaint_polygon_on_map(
            full_png=base_png,
            points=points,
            prompt=body.prompt,
            negative=body.negative,
            seed=body.seed,
        )
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    except comfyui.ComfyCancelledError as e:
        raise HTTPException(status_code=409, detail=str(e)) from e
    except Exception as e:
        logger.exception("ComfyUI inpaint failed")
        raise HTTPException(status_code=502, detail=str(e)) from e

    map_key = _map_key(folder, body.name)
    box = region_meta.get("box") if isinstance(region_meta.get("box"), dict) else None
    meta = comfyui.save_draft(
        map_key=map_key,
        image_bytes=result,
        prompt=body.prompt,
        negative=body.negative,
        seed=body.seed,
        kind="inpaint",
        mask_bytes=mask_png,
        overlay_bytes=overlay_png,
        box=box,
        region=region_meta,
    )
    return {
        "draftId": meta["draftId"],
        "mapKey": map_key,
        "previewUrl": f"/maps/ai/draft/{meta['draftId']}",
        "region": region_meta,
    }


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
async def accept_ai_draft(
    background_tasks: BackgroundTasks,
    body: AiDraftIdRequest,
    _current_user: User = Depends(require_admin_role),
) -> dict[str, Any]:
    """Save draft as a parented overlay layer (does not overwrite the base map)."""
    meta = comfyui.load_draft_meta(body.draft_id)
    if not meta:
        raise HTTPException(status_code=404, detail="Draft not found")

    map_key = str(meta.get("mapKey") or "")
    slash = map_key.rfind("/")
    if slash > 0:
        folder, parent_name = map_key[:slash], map_key[slash + 1 :]
    else:
        folder, parent_name = None, map_key

    parent = comfyui.resolve_map_source(folder, parent_name)
    if not parent.is_file():
        raise HTTPException(status_code=404, detail="Parent map file not found")

    overlay_path = comfyui.draft_overlay_path(body.draft_id)
    box = meta.get("box") if isinstance(meta.get("box"), dict) else None
    mask_path = None
    ddir = comfyui.draft_dir(map_key)
    candidate_mask = ddir / f"{body.draft_id}.mask.png"
    if candidate_mask.is_file():
        mask_path = candidate_mask

    try:
        if overlay_path is not None:
            overlay_png = overlay_path.read_bytes()
            relative = {
                "x": float(box["left"]) if box and "left" in box else 0.0,
                "y": float(box["top"]) if box and "top" in box else 0.0,
                "scale": 1.0,
                "rotation": 0.0,
            }
        else:
            draft_path = comfyui.draft_image_path(body.draft_id)
            if draft_path is None:
                raise HTTPException(status_code=404, detail="Draft image missing")
            mask_bytes = mask_path.read_bytes() if mask_path else None
            overlay_png, relative = map_layers.build_transparent_overlay(
                draft_path.read_bytes(),
                mask_bytes,
                box=box,
            )
    except HTTPException:
        raise
    except OSError as e:
        raise HTTPException(status_code=500, detail=str(e)) from e

    layer_name = map_layers.new_layer_filename(parent_name)
    map_layers.write_layer_png(folder, layer_name, overlay_png)

    root_name = map_layers.resolve_root_name(folder, parent_name)
    # If parent is a base map with no manifest yet, it is the root.
    if not map_layers.is_ai_layer_filename(parent_name):
        root_name = parent_name
    else:
        listed = map_layers.list_layers_for_map(folder, parent_name)
        if listed.get("rootName"):
            root_name = str(listed["rootName"])

    map_layers.upsert_layer(
        folder,
        root_name=root_name,
        layer_name=layer_name,
        parent_name=parent_name,
        relative=relative,
    )
    map_layers.inject_layer_into_current_scene(
        folder=folder,
        layer_name=layer_name,
        parent_name=parent_name,
        relative=relative,
    )

    # Do not put AI layers in the folder picker order list.
    rel_path = _map_rel_path(folder, layer_name)
    _schedule_tile_generation(background_tasks, rel_path, force=True)
    comfyui.delete_draft(body.draft_id)

    return {
        "message": "Draft accepted as layer",
        "name": layer_name,
        "folder": folder or "",
        "parentMapKey": _map_key(folder, parent_name),
        "rootMapKey": _map_key(folder, root_name),
        "relative": relative,
    }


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
    return comfyui.interrupt()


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
        overview = map_tiles.get_overview_file(path)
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
        try:
            file_path = safe_resolve(MAPS_DIR, path)
        except ValueError as e:
            raise HTTPException(status_code=404, detail=f"Map not found: {path}") from e

        if not os.path.exists(file_path):
            filename = path.split("/")[-1]
            found = False
            for root, _, files in os.walk(MAPS_DIR):
                if filename in files:
                    found = True
                    file_path = os.path.join(root, filename)
                    break
            if not found:
                raise HTTPException(status_code=404, detail=f"Map not found: {path}")

        return FileResponse(
            file_path,
            headers={"Cache-Control": "public, max-age=86400"},
        )
    except HTTPException:
        raise
    except OSError as e:
        logger.exception(f"OSError in get_map: {e}")
        raise HTTPException(status_code=500, detail=str(e)) from e


def find_map_in_structure(
    file_name: str,
    folder: str | None | object = _FOLDER_UNSPECIFIED,
) -> dict[str, Any]:
    """Find a map by name, optionally scoped to a folder (None = root)."""
    maps = get_maps_in_structure()
    if folder is _FOLDER_UNSPECIFIED:
        map_data = next((m for m in maps if m["name"] == file_name), None)
    else:
        folder_val = folder if isinstance(folder, str) else None
        map_data = next(
            (
                m
                for m in maps
                if m["name"] == file_name
                and _folders_equal(m.get("folder"), folder_val)
            ),
            None,
        )

    if not map_data:
        loc = (
            "library"
            if folder is _FOLDER_UNSPECIFIED
            else f"folder '{folder or 'root'}'"
        )
        raise HTTPException(
            status_code=404, detail=f"Map '{file_name}' not found in {loc}"
        )

    return map_data


def get_map_paths(file_name: str, map_data: dict[str, Any]) -> tuple[str, str]:
    """Get the folder path and file path for a map."""
    folder_path = (
        os.path.join(MAPS_DIR, map_data["folder"]) if map_data["folder"] else MAPS_DIR
    )
    file_path = os.path.join(folder_path, file_name)

    if not os.path.exists(file_path):
        raise HTTPException(
            status_code=404, detail=f"Source file '{file_name}' not found"
        )

    return folder_path, file_path


def update_scenes_for_renamed_map(
    file_name: str,
    new_name: str,
    folder: str | None = None,
) -> int:
    """Update scene refs matching name+folder; rewrite activeMapId via map keys."""
    scenes_updated = 0
    old_key = _map_key(folder, file_name)
    new_key = _map_key(folder, new_name)

    for scene_path in _walk_scene_json_files():
        try:
            with open(file=scene_path, encoding="utf-8") as f:
                scene_data = json.load(f)

            map_refs_updated = False

            if "maps" in scene_data and isinstance(scene_data["maps"], list):
                for i, map_ref in enumerate(scene_data["maps"]):
                    if not isinstance(map_ref, dict):
                        continue
                    if map_ref.get("name") != file_name:
                        continue
                    if not _folders_equal(map_ref.get("folder"), folder):
                        continue
                    scene_data["maps"][i]["name"] = new_name
                    map_refs_updated = True

            active = scene_data.get("activeMapId")
            if active == old_key or active == file_name:
                scene_data["activeMapId"] = new_key
                map_refs_updated = True

            if map_refs_updated:
                with open(file=scene_path, mode="w", encoding="utf-8") as f:
                    json.dump(scene_data, f, indent=2)
                scenes_updated += 1
        except (OSError, json.JSONDecodeError) as e:
            logger.error(f"Error updating scene {scene_path}: {str(e)}")

    return scenes_updated


def rename_map_file(old_path: str, new_path: str) -> None:
    """Rename the map file from old path to new path."""
    try:
        os.rename(old_path, new_path)
    except OSError as e:
        raise HTTPException(
            status_code=500, detail=f"Error renaming map file: {str(e)}"
        ) from e


def update_map_data_file(old_data_path: str, new_data_path: str, new_name: str) -> None:
    """Rename and update the map's JSON data file if it exists."""
    if not os.path.exists(old_data_path):
        return

    try:
        os.rename(old_data_path, new_data_path)
        try:
            with open(file=new_data_path, encoding="utf-8") as f:
                data = json.load(f)
            if isinstance(data, dict) and "name" in data:
                data["name"] = new_name
                with open(file=new_data_path, mode="w", encoding="utf-8") as f:
                    json.dump(data, f, indent=2)
        except (OSError, json.JSONDecodeError) as e:
            logger.error(f"Error updating JSON data file: {str(e)}")
    except OSError as e:
        logger.error(f"Error renaming data file: {str(e)}")


@router.put("/rename/{file_name}")
async def rename_map(
    file_name: str,
    rename_data: dict[str, str] = Body(...),
    folder: str | None = Query(None),
    _current_user: User = Depends(require_admin_role),
) -> dict[str, str | int]:
    """Rename a map file and update all scenes that reference it."""
    try:
        new_name = rename_data.get("new_name")
        if not new_name:
            raise HTTPException(status_code=400, detail="New name is required")

        # Prefer body folder when present; else query; else legacy name-only lookup
        body_folder = rename_data.get("folder") if "folder" in rename_data else None
        folder_filter: str | None | object
        if "folder" in rename_data:
            folder_filter = (body_folder or "").replace("\\", "/").strip("/") or None
        else:
            folder_filter = _normalize_folder_query(folder)

        map_data = find_map_in_structure(file_name, folder_filter)
        folder_path, old_path = get_map_paths(file_name, map_data)
        new_path = os.path.join(folder_path, new_name)

        if os.path.exists(new_path):
            raise HTTPException(
                status_code=409, detail=f"A file named '{new_name}' already exists"
            )

        map_folder = map_data.get("folder") or None
        scenes_updated = update_scenes_for_renamed_map(
            file_name, new_name, folder=map_folder
        )
        rename_map_file(old_path, new_path)

        old_data_path = os.path.join(folder_path, f"{file_name}.json")
        new_data_path = os.path.join(folder_path, f"{new_name}.json")
        update_map_data_file(old_data_path, new_data_path, new_name)

        order = _read_order(map_folder)
        order = [new_name if n == file_name else n for n in order]
        if new_name not in order:
            order.append(new_name)
        _write_order(map_folder, order)

        old_rel = _map_rel_path(map_folder, file_name)
        new_rel = _map_rel_path(map_folder, new_name)
        map_tiles.rename_tiles_for_map(old_rel, new_rel)

        return {
            "message": f"Map renamed from '{file_name}' to '{new_name}'",
            "scenes_updated": scenes_updated,
        }
    except HTTPException:
        raise
    except (OSError, json.JSONDecodeError) as e:
        raise HTTPException(status_code=500, detail=str(e)) from e


def _update_active_map_id_on_move(
    file_name: str, source_folder: str | None, target_folder: str | None
) -> None:
    old_key = _map_key(source_folder, file_name)
    new_key = _map_key(target_folder, file_name)
    if old_key == new_key:
        return
    for scene_path in _walk_scene_json_files():
        try:
            with open(file=scene_path, encoding="utf-8") as f:
                scene_data = json.load(f)
            active = scene_data.get("activeMapId")
            if active == old_key or (active == file_name and not source_folder):
                scene_data["activeMapId"] = new_key
                with open(file=scene_path, mode="w", encoding="utf-8") as f:
                    json.dump(scene_data, f, indent=2)
        except (OSError, json.JSONDecodeError):
            continue


@router.put("/move/{file_name}")
async def move_map(
    file_name: str,
    move_data: dict[str, str] = Body(...),
    folder: str | None = Query(None),
    _current_user: User = Depends(require_admin_role),
) -> dict[str, str]:
    """Move a map file (and sidecar) to a different folder."""
    target_folder = move_data.get("folder") or None
    if target_folder == "":
        target_folder = None

    source_filter: str | None | object
    if "source_folder" in move_data:
        raw = move_data.get("source_folder") or ""
        source_filter = raw.replace("\\", "/").strip("/") or None
    else:
        source_filter = _normalize_folder_query(folder)

    map_data = find_map_in_structure(file_name, source_filter)
    source_folder_key = map_data.get("folder") or None
    source_folder = _dir_for_folder(source_folder_key)
    target_folder_path = _dir_for_folder(target_folder)

    source_path = os.path.join(source_folder, file_name)
    target_path = os.path.join(target_folder_path, file_name)

    try:
        ensure_folder_exists(target_folder_path)
        shutil.move(source_path, target_path)

        # Move sidecar JSON if present
        old_sidecar = os.path.join(source_folder, f"{file_name}.json")
        new_sidecar = os.path.join(target_folder_path, f"{file_name}.json")
        if os.path.exists(old_sidecar):
            shutil.move(old_sidecar, new_sidecar)
            try:
                with open(file=new_sidecar, encoding="utf-8") as f:
                    data = json.load(f)
                if isinstance(data, dict):
                    if target_folder:
                        data["folder"] = target_folder
                    else:
                        data.pop("folder", None)
                    with open(file=new_sidecar, mode="w", encoding="utf-8") as f:
                        json.dump(data, f, indent=2)
            except (OSError, json.JSONDecodeError):
                pass

        # Update order files
        source_order = [n for n in _read_order(source_folder_key) if n != file_name]
        _write_order(source_folder_key, source_order)
        target_order = _read_order(target_folder)
        if file_name not in target_order:
            target_order.append(file_name)
        _write_order(target_folder, target_order)

        _update_scene_map_folders(
            source_folder_key or "", target_folder, map_name=file_name
        )
        _update_active_map_id_on_move(file_name, source_folder_key, target_folder)

        old_rel = _map_rel_path(source_folder_key, file_name)
        new_rel = _map_rel_path(target_folder, file_name)
        map_tiles.rename_tiles_for_map(old_rel, new_rel)

        # Also set folder on scene refs that only matched by name when source was root
        if not source_folder_key:
            for scene_path in _walk_scene_json_files():
                try:
                    with open(file=scene_path, encoding="utf-8") as f:
                        scene_data = json.load(f)
                    changed = False
                    for map_ref in scene_data.get("maps") or []:
                        if (
                            isinstance(map_ref, dict)
                            and map_ref.get("name") == file_name
                            and not map_ref.get("folder")
                        ):
                            if target_folder:
                                map_ref["folder"] = target_folder
                            changed = True
                    if changed:
                        with open(file=scene_path, mode="w", encoding="utf-8") as f:
                            json.dump(scene_data, f, indent=2)
                except (OSError, json.JSONDecodeError):
                    continue

        return {"message": f"Map '{file_name}' moved successfully"}
    except (OSError, shutil.Error) as e:
        raise HTTPException(status_code=500, detail=str(e)) from e


def delete_map_file(file_path: str) -> None:
    """Delete the map file."""
    try:
        os.remove(file_path)
    except OSError as e:
        raise HTTPException(
            status_code=500, detail=f"Error removing map file: {str(e)}"
        ) from e


def delete_map_data_file(folder_path: str, file_name: str) -> None:
    """Delete the map's JSON data file if it exists."""
    data_path = os.path.join(folder_path, f"{file_name}.json")
    if os.path.exists(data_path):
        try:
            os.remove(data_path)
        except OSError as e:
            logger.error(f"Error removing map data file: {str(e)}")


@router.delete("/file/{file_name}")
async def delete_map(
    file_name: str,
    folder: str | None = Query(None),
    _current_user: User = Depends(require_admin_role),
) -> dict[str, Any]:
    """Delete a map file (and cascade AI overlay layers when deleting from the library)."""
    try:
        map_folder = _normalize_folder_query(folder)
        # AI layers are hidden from list_maps — resolve path directly.
        if map_layers.is_ai_layer_filename(file_name):
            folder_path = _dir_for_folder(map_folder)
            file_path = os.path.join(folder_path, file_name)
            if not os.path.isfile(file_path):
                raise HTTPException(status_code=404, detail="Map not found")
        else:
            map_data = find_map_in_structure(file_name, map_folder)
            folder_path, file_path = get_map_paths(file_name, map_data)
            map_folder = map_data.get("folder") or None

        deleted_layers = map_layers.delete_layer_files_and_manifest(
            map_folder,
            file_name,
            delete_tiles=map_tiles.delete_tiles_for_map,
        )

        if os.path.isfile(file_path):
            delete_map_file(file_path)
        delete_map_data_file(folder_path, file_name)
        map_tiles.delete_tiles_for_map(_map_rel_path(map_folder, file_name))

        order = [
            n
            for n in _read_order(map_folder)
            if n != file_name and n not in deleted_layers
        ]
        _write_order(map_folder, order)

        return {
            "message": f"Map '{file_name}' deleted successfully",
            "deletedLayers": deleted_layers,
        }
    except HTTPException:
        raise
    except OSError as e:
        raise HTTPException(status_code=500, detail=str(e)) from e


@router.post("/data")
async def store_map_data(
    map_data: MapData,
    _current_user: User = Depends(require_admin_role),
) -> dict[str, str]:
    """Store map data including folder information."""
    try:
        try:
            name = safe_basename(map_data.name)
            target_dir = safe_resolve(MAPS_DIR, map_data.folder or "")
            file_path = safe_resolve(target_dir, f"{name}.json")
        except ValueError as e:
            raise HTTPException(
                status_code=400, detail="Invalid map name or folder"
            ) from e
        ensure_folder_exists(str(target_dir))

        with open(file=file_path, mode="w", encoding="utf-8") as f:
            json.dump(map_data.model_dump(), f)

        return {"message": f"Map '{map_data.name}' stored successfully"}
    except (OSError, json.JSONDecodeError) as e:
        raise HTTPException(status_code=500, detail=str(e)) from e


@router.get("/data/{map_name}")
async def load_map_data(
    map_name: str,
    _current_user: User = Depends(require_admin_role),
) -> dict[str, Any]:
    """Load map data for a specified map."""
    try:
        map_data = find_map_in_structure(map_name)

        file_path = (
            os.path.join(MAPS_DIR, map_data["folder"], f"{map_name}.json")
            if map_data["folder"]
            else os.path.join(MAPS_DIR, f"{map_name}.json")
        )

        if not os.path.exists(file_path):
            return {
                "name": map_name,
                "folder": map_data["folder"],
                "data": {
                    "position": {"x": 9, "y": 16},
                    "useGridCoordinates": True,
                    "useGridScaling": True,
                    "scale": 1,
                    "rotation": 0,
                    "isHidden": True,
                },
            }

        with open(file=file_path, encoding="utf-8") as f:
            data: dict[str, Any] = json.load(f)

        return data
    except HTTPException:
        raise
    except (OSError, json.JSONDecodeError) as e:
        raise HTTPException(status_code=500, detail=str(e)) from e
