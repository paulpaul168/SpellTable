"""
Scene library management: scene JSON files, folders, scene images, and the
live scene state (current_scene.json) with table-hub turn order.

Filesystem logic lives here so the HTTP layer in ``app/routes/scenes.py``
stays thin. Domain errors are raised as exceptions; the routes map them to
status codes (``SceneValidationError`` -> 400, ``SceneNotFoundError`` -> 404).
"""

from __future__ import annotations

import asyncio
import copy
import json
import os
import shutil
import uuid
from pathlib import Path
from typing import Any

from loguru import logger

from ..core.constants import SCENES_DIR
from ..core.paths import safe_basename, safe_resolve
from ..models.scenes import SceneData


class SceneValidationError(ValueError):
    """Invalid scene path/name, or an operation the service refuses."""


class SceneNotFoundError(LookupError):
    """A scene, folder, or image does not exist."""


def scene_sort_key(scene: dict[str, Any]) -> tuple[int, str]:
    """Sort key for scenes: by sortOrder, then case-insensitive name."""
    order = scene.get("sortOrder", scene.get("sort_order", 0))
    try:
        order_int = int(order)
    except (TypeError, ValueError):
        order_int = 0
    return (order_int, str(scene.get("name", "")).lower())


def next_sort_order(folder: str | None) -> int:
    """Return max sortOrder in folder (or root) + 1."""
    max_order = -1
    for root, _, files in os.walk(SCENES_DIR):
        for file in files:
            if not file.endswith(".json") or file == "current_scene.json":
                continue
            file_path = os.path.join(root, file)
            try:
                with open(file=file_path, encoding="utf-8") as f:
                    data = json.load(f)
            except (OSError, json.JSONDecodeError):
                continue
            scene_folder = data.get("folder") or None
            if scene_folder != folder:
                continue
            order = data.get("sortOrder", data.get("sort_order", 0))
            try:
                max_order = max(max_order, int(order))
            except (TypeError, ValueError):
                continue
    return max_order + 1


def find_scene_file(scene_id: str) -> str | None:
    """Locate the JSON file storing the scene with the given id."""
    # Scene files are named ``{id}.json`` (see create_scene); prefer that
    # direct hit and only parse every file as a fallback.
    for root, _, files in os.walk(SCENES_DIR):
        if f"{scene_id}.json" in files:
            file_path = os.path.join(root, f"{scene_id}.json")
            try:
                with open(file=file_path, encoding="utf-8") as f:
                    data = json.load(f)
            except (OSError, json.JSONDecodeError):
                data = None
            if isinstance(data, dict) and data.get("id") == scene_id:
                return file_path
            break

    for root, _, files in os.walk(SCENES_DIR):
        for file in files:
            if file.endswith(".json") and file != "current_scene.json":
                file_path = os.path.join(root, file)
                try:
                    with open(file=file_path, encoding="utf-8") as f:
                        data = json.load(f)
                except (OSError, json.JSONDecodeError):
                    continue
                if data.get("id") == scene_id:
                    return file_path
    return None


def create_scene(scene: SceneData) -> None:
    """Persist a new scene (Save As): assign a fresh id and sort order."""
    scene.id = str(uuid.uuid4())
    scene.sort_order = next_sort_order(scene.folder)

    try:
        folder_path = safe_resolve(SCENES_DIR, scene.folder or "")
        scene_file = safe_resolve(folder_path, f"{scene.id}.json")
    except ValueError as e:
        raise SceneValidationError("Invalid scene folder") from e
    os.makedirs(folder_path, exist_ok=True)

    with open(file=scene_file, mode="w", encoding="utf-8") as f:
        json.dump(scene.model_dump(by_alias=True), f)


def list_scenes() -> dict[str, Any]:
    """Return ``{"folders": [...], "scenes": [...]}`` for the library UI."""
    scenes: list[dict[str, Any]] = []
    folders: list[dict[str, Any]] = []

    def scan_directory(path: str, parent_path: str = "") -> None:
        for item in os.listdir(path):
            item_path = os.path.join(path, item)
            relative_path = os.path.join(parent_path, item) if parent_path else item

            if os.path.isdir(item_path) and item != "__pycache__":
                folders.append(
                    {
                        "name": item,
                        "type": "folder",
                        "path": relative_path,
                        "parent": parent_path,
                    }
                )
                scan_directory(item_path, relative_path)
            elif item.endswith(".json") and item != "current_scene.json":
                with open(file=item_path, encoding="utf-8") as f:
                    scene_data = json.load(f)
                    scenes.append(scene_data)

    scan_directory(SCENES_DIR)
    scenes.sort(key=scene_sort_key)
    return {"folders": folders, "scenes": scenes}


def create_folder(parent_folder: str | None, folder_name: str) -> None:
    """Create a scene folder, optionally nested under a parent folder."""
    relative = folder_name
    if parent_folder:
        relative = f"{parent_folder}/{folder_name}"
    try:
        folder_path = safe_resolve(SCENES_DIR, relative)
    except ValueError as e:
        raise SceneValidationError("Invalid folder path") from e

    if folder_path.exists():
        raise SceneValidationError("Folder already exists")
    os.makedirs(folder_path)


def delete_folder(folder_path: str) -> None:
    """Recursively delete a scene folder; the scenes root is protected."""
    try:
        full_path = safe_resolve(SCENES_DIR, folder_path)
    except ValueError as e:
        raise SceneValidationError("Invalid folder path") from e
    if full_path == Path(SCENES_DIR).resolve():
        raise SceneValidationError("Refusing to delete the scenes root")
    if not full_path.exists():
        raise SceneNotFoundError("Folder not found")
    shutil.rmtree(full_path)


def load_scene(scene_id: str) -> dict[str, Any] | None:
    """Return the stored scene data, or None when the scene does not exist."""
    scene_file = find_scene_file(scene_id)
    if not scene_file:
        return None

    with open(file=scene_file, encoding="utf-8") as f:
        data: dict[str, Any] = json.load(f)
        return data


def delete_scene(scene_id: str) -> bool:
    """Delete the scene's JSON file; False when the scene does not exist."""
    scene_file = find_scene_file(scene_id)
    if not scene_file:
        return False

    os.remove(scene_file)
    return True


def update_scene(scene_id: str, scene: SceneData) -> None:
    """Overwrite a scene, moving its file when the folder changed."""
    scene_file = find_scene_file(scene_id)
    if not scene_file:
        raise SceneNotFoundError("Scene not found")

    scene.id = scene_id

    # Move file when folder changes (including move to root)
    try:
        new_folder_path = safe_resolve(SCENES_DIR, scene.folder or "")
        new_scene_file = safe_resolve(new_folder_path, f"{scene_id}.json")
    except ValueError as e:
        raise SceneValidationError("Invalid scene folder") from e
    os.makedirs(new_folder_path, exist_ok=True)

    if scene_file != str(new_scene_file):
        shutil.move(scene_file, new_scene_file)
        scene_file = str(new_scene_file)

    with open(file=scene_file, mode="w", encoding="utf-8") as f:
        json.dump(scene.model_dump(by_alias=True), f)


def add_scene_image(
    scene_id: str, filename: str | None, content: bytes
) -> dict[str, str]:
    """Store an uploaded image next to the scene and record it in scene JSON."""
    scene_file = find_scene_file(scene_id)
    if not scene_file:
        raise SceneNotFoundError("Scene not found")

    scene_dir = os.path.dirname(scene_file)
    images_dir = os.path.join(scene_dir, "images")
    os.makedirs(images_dir, exist_ok=True)

    image_id = str(uuid.uuid4())
    try:
        safe_name = safe_basename(filename or "image")
    except ValueError as e:
        raise SceneValidationError("Invalid file name") from e
    image_path = os.path.join(images_dir, f"{image_id}_{safe_name}")
    with open(image_path, "wb") as buffer:
        buffer.write(content)

    relative_path = os.path.relpath(image_path, SCENES_DIR)

    with open(file=scene_file, encoding="utf-8") as buffer:
        scene_data = json.load(buffer)

    if "images" not in scene_data or not isinstance(scene_data["images"], list):
        scene_data["images"] = []

    scene_data["images"].append(
        {
            "id": image_id,
            "name": safe_name,
            "path": relative_path,
        }
    )

    with open(file=scene_file, mode="w", encoding="utf-8") as buffer:
        json.dump(scene_data, buffer)

    return {
        "message": "Image uploaded successfully",
        "image_id": image_id,
        "name": safe_name,
        "path": relative_path,
    }


def resolve_scene_image(image_path: str) -> str:
    """Resolve a path under SCENES_DIR; reject traversal."""
    root = os.path.realpath(SCENES_DIR)
    file_path = os.path.realpath(os.path.join(SCENES_DIR, image_path))
    if file_path != root and not file_path.startswith(root + os.sep):
        raise SceneValidationError("Invalid image path")
    if not os.path.isfile(file_path):
        raise SceneNotFoundError("Image not found")
    return file_path


def resolve_table_handout(image_path: str) -> str:
    """Resolve a public handout file; only paths under table_handouts/ served."""
    # Normalize and force the table_handouts prefix
    normalized = image_path.replace("\\", "/").lstrip("/")
    if normalized.startswith("table_handouts/"):
        relative = normalized
    else:
        relative = f"table_handouts/{normalized}"
    return resolve_scene_image(relative)


def upload_table_handout(filename: str | None, content: bytes) -> dict[str, str]:
    """Store an image for the player table hub (letters / props)."""
    handouts_dir = os.path.join(SCENES_DIR, "table_handouts")
    os.makedirs(handouts_dir, exist_ok=True)
    image_id = str(uuid.uuid4())
    try:
        safe_name = safe_basename(filename or "handout")
    except ValueError as e:
        raise SceneValidationError("Invalid file name") from e
    dest = os.path.join(handouts_dir, f"{image_id}_{safe_name}")
    with open(dest, "wb") as buffer:
        buffer.write(content)
    relative_path = os.path.relpath(dest, SCENES_DIR)
    return {
        "message": "Handout uploaded successfully",
        "name": safe_name,
        "path": relative_path,
    }


def delete_scene_image(scene_id: str, image_id: str) -> None:
    """Remove an image from the scene JSON and delete the file when safe."""
    scene_file = find_scene_file(scene_id)
    if not scene_file:
        raise SceneNotFoundError("Scene not found")

    with open(file=scene_file, encoding="utf-8") as buffer:
        scene_data = json.load(buffer)

    images = scene_data.get("images") or []
    image_to_delete = next((img for img in images if img.get("id") == image_id), None)
    if not image_to_delete:
        raise SceneNotFoundError("Image not found")

    image_path: Path | None
    try:
        image_path = safe_resolve(SCENES_DIR, image_to_delete["path"])
    except (ValueError, KeyError, TypeError):
        logger.warning(
            f"Scene image path escaped scenes root, skipping file removal: "
            f"{image_to_delete.get('path')!r}"
        )
        image_path = None
    if image_path is not None and image_path.exists():
        os.remove(image_path)

    scene_data["images"] = [img for img in images if img.get("id") != image_id]
    with open(file=scene_file, mode="w", encoding="utf-8") as buffer:
        json.dump(scene_data, buffer)


def rename_folder(folder_path: str, new_name: str) -> None:
    """Rename a folder and update scene references to it or paths under it."""
    try:
        old_path = safe_resolve(SCENES_DIR, folder_path)
    except ValueError as e:
        raise SceneValidationError("Invalid folder path") from e
    if not old_path.exists():
        raise SceneNotFoundError("Folder not found")

    new_name = (new_name or "").strip()
    if not new_name or "/" in new_name or "\\" in new_name or new_name in (".", ".."):
        raise SceneValidationError("Invalid folder name")

    new_path = old_path.parent / new_name

    if os.path.exists(new_path):
        raise SceneValidationError(f"A folder named '{new_name}' already exists")

    os.rename(old_path, new_path)

    # Update scenes that reference this folder or nested paths under it
    for root, _, files in os.walk(SCENES_DIR):
        for file in files:
            if file.endswith(".json") and file != "current_scene.json":
                file_path = os.path.join(root, file)
                try:
                    with open(file=file_path, encoding="utf-8") as buffer:
                        scene_data = json.load(buffer)

                    current_folder = scene_data.get("folder")
                    if not current_folder:
                        continue

                    if current_folder == folder_path:
                        # Sibling rename: parent/new_name
                        parent = os.path.dirname(folder_path)
                        scene_data["folder"] = (
                            os.path.join(parent, new_name) if parent else new_name
                        )
                    elif current_folder.startswith(
                        folder_path + os.sep
                    ) or current_folder.startswith(folder_path + "/"):
                        suffix = current_folder[len(folder_path) :]
                        parent = os.path.dirname(folder_path)
                        new_base = (
                            os.path.join(parent, new_name) if parent else new_name
                        )
                        scene_data["folder"] = new_base + suffix.replace("\\", "/")
                    else:
                        continue

                    scene_data["folder"] = scene_data["folder"].replace("\\", "/")
                    with open(file=file_path, mode="w", encoding="utf-8") as buffer:
                        json.dump(scene_data, buffer)
                except (FileNotFoundError, json.JSONDecodeError, OSError) as e:
                    logger.exception(f"Error updating scene folder ref: {e}")
                    continue


# ---------------------------------------------------------------------------
# Live scene state (current_scene.json) and table-hub turn order
# ---------------------------------------------------------------------------

CURRENT_SCENE_FILENAME = "current_scene.json"

# Debounced scene persistence
_pending_scene_save: dict[str, Any] | None = None
_scene_save_task: asyncio.Task[None] | None = None
SCENE_SAVE_DEBOUNCE_SEC = 1.0


def _current_scene_file() -> str:
    return os.path.join(SCENES_DIR, CURRENT_SCENE_FILENAME)


def save_current_scene(scene_data: dict[str, Any]) -> None:
    """Save live scene data to current_scene.json."""
    try:
        scene_file = _current_scene_file()
        os.makedirs(os.path.dirname(scene_file), exist_ok=True)
        with open(file=scene_file, mode="w", encoding="utf-8") as f:
            json.dump(scene_data, f)
    except (OSError, json.JSONDecodeError) as e:
        logger.exception(f"Error saving scene: {e}")


async def schedule_current_scene_save(scene_data: dict[str, Any]) -> None:
    """Persist scene to disk after a quiet period to avoid write storms during drag."""
    global _pending_scene_save, _scene_save_task
    _pending_scene_save = scene_data
    if _scene_save_task and not _scene_save_task.done():
        _scene_save_task.cancel()
        try:
            await _scene_save_task
        except asyncio.CancelledError:
            pass

    async def _debounced_save() -> None:
        await asyncio.sleep(SCENE_SAVE_DEBOUNCE_SEC)
        if _pending_scene_save is not None:
            save_current_scene(_pending_scene_save)

    _scene_save_task = asyncio.create_task(_debounced_save())


def load_current_scene() -> dict[str, Any] | None:
    """Load the live scene from pending save or current_scene.json."""
    if _pending_scene_save is not None:
        return copy.deepcopy(_pending_scene_save)
    scene_file = _current_scene_file()
    if not os.path.exists(scene_file):
        return None
    try:
        with open(file=scene_file, encoding="utf-8") as f:
            data = json.load(f)
        return data if isinstance(data, dict) else None
    except (OSError, json.JSONDecodeError) as e:
        logger.exception(f"Error loading current scene: {e}")
        return None


def apply_turn_change(
    entries: list[dict[str, Any]], new_current_id: str
) -> list[dict[str, Any]]:
    """Mirror frontend applyTurnChangeToEntries for table hub actions."""
    updated: list[dict[str, Any]] = []
    for entry in entries:
        entry_copy = copy.deepcopy(entry)
        is_killed = bool(entry_copy.get("isKilled"))
        is_current = not is_killed and entry_copy.get("id") == new_current_id
        if is_current:
            entry_copy["isCurrentTurn"] = True
            map_pos = entry_copy.get("mapPosition")
            entry_copy["turnMovementPath"] = (
                [copy.deepcopy(map_pos)] if map_pos else None
            )
        else:
            entry_copy["isCurrentTurn"] = False
            entry_copy["turnMovementPath"] = None
        updated.append(entry_copy)
    return updated


def resolve_turn_target(entries: Any, action: str) -> str | None:
    """Next/prev alive initiative id for a table-hub turn action; None if none."""
    if not isinstance(entries, list) or not entries:
        return None

    alive = [e for e in entries if isinstance(e, dict) and not e.get("isKilled")]
    if not alive:
        return None

    current_index = next((i for i, e in enumerate(alive) if e.get("isCurrentTurn")), -1)
    if action == "next_turn":
        next_index = 0 if current_index == -1 else (current_index + 1) % len(alive)
    else:
        next_index = (
            len(alive) - 1
            if current_index == -1
            else (current_index - 1 + len(alive)) % len(alive)
        )

    target_id = alive[next_index].get("id")
    return str(target_id) if target_id else None
