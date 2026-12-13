"""
Map library management: map files, folders, display order, portraits, AI
overlay layers, and the scene references that point at them.

Filesystem logic lives here so the HTTP layer in ``app/routes/maps.py``
stays thin. Domain errors are raised as exceptions; the routes map them to
status codes (``MapValidationError`` -> 400, ``MapNotFoundError`` -> 404,
``MapConflictError`` -> 409).
"""

from __future__ import annotations

import json
import os
import shutil
from io import BytesIO
from pathlib import Path
from typing import Any

from loguru import logger
from PIL import Image

from ..core.constants import MAPS_DIR, SCENES_DIR
from ..core.paths import safe_basename, safe_resolve
from ..models.map import FolderItem, MapData
from . import comfyui, map_layers, map_tiles

IMAGE_EXTENSIONS = (".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".svg")
PORTRAIT_IMAGE_EXTENSIONS = (".png", ".jpg", ".jpeg", ".webp", ".gif")
ORDER_FILENAME = ".order.json"
PORTRAITS_DIRNAME = "portraits"

# Sentinel for "folder query omitted" (legacy name-only lookup); None means root.
FOLDER_UNSPECIFIED = object()


class MapValidationError(ValueError):
    """Invalid map path/name, or an operation the service refuses."""


class MapNotFoundError(LookupError):
    """A map, folder, portrait, or draft does not exist."""


class MapConflictError(RuntimeError):
    """The target of a rename or move already exists."""


def _is_portraits_path(relative: str) -> bool:
    """True if relative path is or is under a portraits/ directory."""
    parts = relative.replace("\\", "/").strip("/").split("/")
    return any(p.lower() == PORTRAITS_DIRNAME for p in parts if p)


def ensure_folder_exists(folder_path: str) -> None:
    """Ensure the folder exists, creating it if necessary."""
    os.makedirs(folder_path, exist_ok=True)


def dir_for_folder(folder: str | None) -> str:
    """Absolute directory for a library folder (root when folder is falsy)."""
    if folder:
        try:
            return str(safe_resolve(MAPS_DIR, folder))
        except ValueError as e:
            raise MapValidationError("Invalid folder path") from e
    return MAPS_DIR


def map_rel_path(folder: str | None, filename: str) -> str:
    """Stable library-relative path used by the tile cache and clients."""
    if folder:
        return f"{folder.replace(chr(92), '/').strip('/')}/{filename}"
    return filename


def normalize_folder_query(folder: str | None) -> str | None | object:
    """
    Interpret optional folder query.

    Returns a sentinel when the query was omitted (legacy name-only lookup).
    Empty string means root (folder is None).
    """
    if folder is None:
        return FOLDER_UNSPECIFIED
    cleaned = folder.replace("\\", "/").strip("/")
    return cleaned or None


def _folders_equal(a: str | None, b: str | None) -> bool:
    na = (a or "").replace("\\", "/").strip("/") or None
    nb = (b or "").replace("\\", "/").strip("/") or None
    return na == nb


def _map_key(folder: str | None, name: str) -> str:
    """Stable folder+name identity matching the frontend mapKey helper."""
    cleaned = (folder or "").replace("\\", "/").strip("/")
    return f"{cleaned}/{name}" if cleaned else name


def _order_file_path(folder: str | None) -> str:
    return os.path.join(dir_for_folder(folder), ORDER_FILENAME)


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
    target_dir = dir_for_folder(folder)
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
                try:
                    mtime = int(os.path.getmtime(os.path.join(root, file)))
                except OSError:
                    mtime = 0
                maps.append({"name": file, "folder": folder, "mtime": mtime})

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


def _find_map_in_structure(
    file_name: str,
    folder: str | None | object = FOLDER_UNSPECIFIED,
) -> dict[str, Any]:
    """Find a map by name, optionally scoped to a folder (None = root)."""
    maps = get_maps_in_structure()
    if folder is FOLDER_UNSPECIFIED:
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
            if folder is FOLDER_UNSPECIFIED
            else f"folder '{folder or 'root'}'"
        )
        raise MapNotFoundError(f"Map '{file_name}' not found in {loc}")

    return map_data


def _get_map_paths(file_name: str, map_data: dict[str, Any]) -> tuple[str, str]:
    """Get the folder path and file path for a map."""
    folder_path = (
        os.path.join(MAPS_DIR, map_data["folder"]) if map_data["folder"] else MAPS_DIR
    )
    file_path = os.path.join(folder_path, file_name)

    if not os.path.exists(file_path):
        raise MapNotFoundError(f"Source file '{file_name}' not found")

    return folder_path, file_path


def _update_scenes_for_renamed_map(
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


def _sanitize_generated_filename(prompt: str, explicit: str | None) -> str:
    if explicit:
        name = explicit.strip()
        if not name.lower().endswith((".png", ".webp", ".jpg", ".jpeg")):
            name = f"{name}.png"
        return os.path.basename(name)
    slug = "".join(c if c.isalnum() or c in "-_ " else "" for c in prompt[:40]).strip()
    slug = slug.replace(" ", "_") or "generated_map"
    return f"{slug}_{os.urandom(3).hex()}.png"


def _update_map_data_file(
    old_data_path: str, new_data_path: str, new_name: str
) -> None:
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


def _delete_map_data_file(folder_path: str, file_name: str) -> None:
    """Delete the map's JSON data file if it exists."""
    data_path = os.path.join(folder_path, f"{file_name}.json")
    if os.path.exists(data_path):
        try:
            os.remove(data_path)
        except OSError as e:
            logger.error(f"Error removing map data file: {str(e)}")


# ---------------------------------------------------------------------------
# Portraits
# ---------------------------------------------------------------------------


def list_portraits(folder: str | None) -> list[dict[str, str]]:
    """List player portrait images under maps/*/portraits/."""
    portraits: list[dict[str, str]] = []

    if folder:
        folder_norm = folder.replace("\\", "/").strip("/")
        if _is_portraits_path(folder_norm):
            raise MapValidationError("Invalid folder")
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

    return portraits


def upload_portrait(
    folder_path: str,
    original_filename: str | None,
    character_name: str | None,
    content: bytes,
) -> dict[str, str]:
    """Upload a player portrait into maps/<folder>/portraits/."""
    folder_norm = folder_path.replace("\\", "/").strip("/")
    if (
        not folder_norm
        or _is_portraits_path(folder_norm)
        or ".." in folder_norm.split("/")
    ):
        raise MapValidationError("Invalid folder")

    original = original_filename or "portrait.png"
    ext = os.path.splitext(original)[1].lower()
    if ext not in PORTRAIT_IMAGE_EXTENSIONS:
        raise MapValidationError("Unsupported image type")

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
    with open(dest, "wb") as buffer:
        buffer.write(content)

    relative = f"{folder_norm}/{PORTRAITS_DIRNAME}/{safe_name}".replace("\\", "/")
    return {
        "message": "Portrait uploaded successfully",
        "path": relative,
        "name": safe_name,
        "folder": folder_norm,
    }


def delete_portrait(image_path: str) -> str:
    """Delete a player portrait file (must be under a portraits/ directory)."""
    normalized = image_path.replace("\\", "/").lstrip("/")
    if (
        not normalized
        or ".." in normalized.split("/")
        or not _is_portraits_path(normalized)
    ):
        raise MapValidationError("Invalid portrait path")

    root = os.path.realpath(MAPS_DIR)
    file_path = os.path.realpath(os.path.join(MAPS_DIR, normalized))
    if file_path != root and not file_path.startswith(root + os.sep):
        raise MapValidationError("Invalid portrait path")
    if not os.path.isfile(file_path):
        raise MapNotFoundError("Portrait not found")

    os.remove(file_path)
    return normalized


# ---------------------------------------------------------------------------
# Folders and display order
# ---------------------------------------------------------------------------


def set_map_order(folder: str | None, filenames: list[str]) -> None:
    """Persist display order of maps within a folder (or root)."""
    target = dir_for_folder(folder)
    if not os.path.isdir(target):
        raise MapNotFoundError("Folder not found")
    _write_order(folder, filenames)


def create_folder(folder_name: str | None, parent_folder: str | None) -> str:
    """Create a new folder in the maps directory; returns the folder name."""
    name = (folder_name or "").strip()
    if not name:
        raise MapValidationError("Folder name is required")
    if "/" in name or "\\" in name or name in (".", ".."):
        raise MapValidationError("Invalid folder name")

    relative = f"{parent_folder}/{name}" if parent_folder else name
    try:
        folder_path = safe_resolve(MAPS_DIR, relative)
    except ValueError as e:
        raise MapValidationError("Invalid folder path") from e

    os.makedirs(folder_path, exist_ok=True)
    return name


def delete_folder(folder_path: str) -> None:
    """Delete a folder and all its contents (full relative path)."""
    try:
        full_path = safe_resolve(MAPS_DIR, folder_path)
    except ValueError as e:
        raise MapValidationError("Invalid folder path") from e

    if full_path == Path(MAPS_DIR).resolve():
        raise MapValidationError("Refusing to delete the maps root")

    if not os.path.exists(full_path):
        raise MapNotFoundError(f"Folder '{folder_path}' not found")

    shutil.rmtree(full_path)
    map_tiles.delete_tiles_under_folder(folder_path)


def rename_folder(folder_path: str, new_name: str | None) -> None:
    """Rename a folder and update sidecar/scene folder references."""
    try:
        old_path = safe_resolve(MAPS_DIR, folder_path)
    except ValueError as e:
        raise MapValidationError("Invalid folder path") from e
    if not old_path.exists():
        raise MapNotFoundError("Folder not found")

    clean_name = (new_name or "").strip()
    if (
        not clean_name
        or "/" in clean_name
        or "\\" in clean_name
        or clean_name in (".", "..")
    ):
        raise MapValidationError("Invalid folder name")

    new_path = old_path.parent / clean_name
    if new_path.exists():
        raise MapValidationError(f"A folder named '{clean_name}' already exists")

    os.rename(old_path, new_path)

    parent = os.path.dirname(folder_path).replace("\\", "/")
    new_folder = f"{parent}/{clean_name}" if parent and parent != "." else clean_name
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


# ---------------------------------------------------------------------------
# Map files
# ---------------------------------------------------------------------------


def upload_map(
    filename: str | None, content: bytes, folder: str | None
) -> dict[str, str]:
    """Upload a map file, optionally to a specific folder."""
    target_dir = dir_for_folder(folder)
    ensure_folder_exists(target_dir)

    if filename is None:
        raise MapValidationError("File name is required")

    try:
        name = safe_basename(filename)
        file_path = safe_resolve(target_dir, name)
    except ValueError as e:
        raise MapValidationError("Invalid file name") from e

    with open(file_path, "wb") as f:
        f.write(content)

    # Append to order file so new uploads appear at end
    order = _read_order(folder or None)
    if name not in order:
        order.append(name)
        _write_order(folder or None, order)

    return {
        "filename": name,
        "folder": "" if folder is None else folder,
    }


def replace_map_file(
    filename: str, content: bytes, folder: str | None
) -> dict[str, str]:
    """Overwrite an existing library map with uploaded bytes; clears stale tiles."""
    clean_folder = (folder or "").replace("\\", "/").strip("/") or None
    name = os.path.basename((filename or "").strip())
    if not name:
        raise MapValidationError("filename is required")
    if not name.lower().endswith(IMAGE_EXTENSIONS):
        raise MapValidationError("Unsupported image type")

    target_dir = dir_for_folder(clean_folder)
    ensure_folder_exists(target_dir)
    file_path = os.path.join(target_dir, name)
    if not os.path.isfile(file_path):
        raise MapNotFoundError("Map file not found")

    if not content:
        raise MapValidationError("Empty file")
    with open(file_path, "wb") as f:
        f.write(content)

    map_tiles.delete_tiles_for_map(map_rel_path(clean_folder, name))
    return {"filename": name, "folder": clean_folder or ""}


def rename_map(
    file_name: str, new_name: str | None, folder_filter: str | None | object
) -> dict[str, Any]:
    """Rename a map file and update all scenes that reference it."""
    if not new_name:
        raise MapValidationError("New name is required")

    map_data = _find_map_in_structure(file_name, folder_filter)
    folder_path, old_path = _get_map_paths(file_name, map_data)
    new_path = os.path.join(folder_path, new_name)

    if os.path.exists(new_path):
        raise MapConflictError(f"A file named '{new_name}' already exists")

    map_folder = map_data.get("folder") or None
    scenes_updated = _update_scenes_for_renamed_map(
        file_name, new_name, folder=map_folder
    )
    os.rename(old_path, new_path)

    old_data_path = os.path.join(folder_path, f"{file_name}.json")
    new_data_path = os.path.join(folder_path, f"{new_name}.json")
    _update_map_data_file(old_data_path, new_data_path, new_name)

    order = _read_order(map_folder)
    order = [new_name if n == file_name else n for n in order]
    if new_name not in order:
        order.append(new_name)
    _write_order(map_folder, order)

    map_tiles.rename_tiles_for_map(
        map_rel_path(map_folder, file_name), map_rel_path(map_folder, new_name)
    )

    return {
        "message": f"Map renamed from '{file_name}' to '{new_name}'",
        "scenes_updated": scenes_updated,
    }


def move_map(
    file_name: str, target_folder: str | None, source_filter: str | None | object
) -> dict[str, str]:
    """Move a map file (and sidecar) to a different folder."""
    map_data = _find_map_in_structure(file_name, source_filter)
    source_folder_key = map_data.get("folder") or None
    source_folder = dir_for_folder(source_folder_key)
    target_folder_path = dir_for_folder(target_folder)

    source_path = os.path.join(source_folder, file_name)
    target_path = os.path.join(target_folder_path, file_name)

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

    map_tiles.rename_tiles_for_map(
        map_rel_path(source_folder_key, file_name),
        map_rel_path(target_folder, file_name),
    )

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


def delete_map(file_name: str, folder_filter: str | None | object) -> dict[str, Any]:
    """Delete a map file (and cascade AI overlay layers when deleting from the library)."""
    map_folder = folder_filter
    # AI layers are hidden from list_maps — resolve path directly.
    if map_layers.is_ai_layer_filename(file_name):
        folder_key = map_folder if isinstance(map_folder, str) else None
        folder_path = dir_for_folder(folder_key)
        file_path = os.path.join(folder_path, file_name)
        if not os.path.isfile(file_path):
            raise MapNotFoundError("Map not found")
    else:
        map_data = _find_map_in_structure(file_name, map_folder)
        folder_path, file_path = _get_map_paths(file_name, map_data)
        map_folder = map_data.get("folder") or None

    deleted_layers = map_layers.delete_layer_files_and_manifest(
        map_folder,
        file_name,
        delete_tiles=map_tiles.delete_tiles_for_map,
    )

    if os.path.isfile(file_path):
        os.remove(file_path)
    _delete_map_data_file(folder_path, file_name)
    map_tiles.delete_tiles_for_map(map_rel_path(map_folder, file_name))

    order = [
        n for n in _read_order(map_folder) if n != file_name and n not in deleted_layers
    ]
    _write_order(map_folder, order)

    return {
        "message": f"Map '{file_name}' deleted successfully",
        "deletedLayers": deleted_layers,
    }


def resolve_map_file_path(path: str) -> str:
    """Resolve a library-relative map path, falling back to a name search."""
    try:
        file_path = str(safe_resolve(MAPS_DIR, path))
    except ValueError as e:
        raise MapNotFoundError(f"Map not found: {path}") from e

    if not os.path.exists(file_path):
        filename = path.split("/")[-1]
        found = False
        for root, _, files in os.walk(MAPS_DIR):
            if filename in files:
                found = True
                file_path = os.path.join(root, filename)
                break
        if not found:
            raise MapNotFoundError(f"Map not found: {path}")

    return file_path


def store_map_data(map_data: MapData) -> dict[str, str]:
    """Store map data including folder information."""
    try:
        name = safe_basename(map_data.name)
        target_dir = safe_resolve(MAPS_DIR, map_data.folder or "")
        file_path = safe_resolve(target_dir, f"{name}.json")
    except ValueError as e:
        raise MapValidationError("Invalid map name or folder") from e
    ensure_folder_exists(str(target_dir))

    with open(file=file_path, mode="w", encoding="utf-8") as f:
        json.dump(map_data.model_dump(), f)

    return {"message": f"Map '{map_data.name}' stored successfully"}


def load_map_data(map_name: str) -> dict[str, Any]:
    """Load map data for a specified map, with board defaults when missing."""
    map_data = _find_map_in_structure(map_name)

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


# ---------------------------------------------------------------------------
# ComfyUI generation and AI overlay drafts
# ---------------------------------------------------------------------------


def _full_polygon(width: int, height: int) -> list[dict[str, int]]:
    return [
        {"x": 0, "y": 0},
        {"x": width, "y": 0},
        {"x": width, "y": height},
        {"x": 0, "y": height},
    ]


def _open_map_png(source: Path) -> tuple[bytes, int, int]:
    """Return (RGBA PNG bytes, width, height) for a library map file."""
    with Image.open(source) as img:
        width, height = img.size
        buf = BytesIO()
        img.convert("RGBA").save(buf, format="PNG")
        return buf.getvalue(), width, height


def generate_map(
    *,
    prompt: str,
    negative: str | None,
    width: int,
    height: int,
    seed: int | None,
    folder: str | None,
    filename: str | None,
    source_name: str | None,
    denoise: float | None,
) -> dict[str, str]:
    """Generate a new map via ComfyUI, or edit an existing library map with a prompt."""
    folder = (folder or "").replace("\\", "/").strip("/") or None
    source = (source_name or "").strip() or None

    if source:
        source_path = comfyui.resolve_map_source(folder, source)
        if not source_path.is_file():
            raise MapNotFoundError("Source map not found")
        base_png, width, height = _open_map_png(source_path)
        mask_png = comfyui.polygon_to_mask_png(
            width, height, _full_polygon(width, height)
        )
        refine_prompt = comfyui.build_refine_prompt(prompt)
        effective_denoise = (
            denoise if denoise is not None else comfyui.REFINE_DENOISE_DEFAULT
        )
        image_bytes = comfyui.inpaint_image(
            base_png=base_png,
            mask_png=mask_png,
            prompt=refine_prompt,
            negative=negative,
            seed=seed,
            width=width,
            height=height,
            denoise=effective_denoise,
        )
        # Keep the existing library name unless an explicit filename is passed.
        out_name = _sanitize_generated_filename(prompt, filename or source)
    else:
        image_bytes = comfyui.generate_image(
            prompt=prompt,
            negative=negative,
            width=width,
            height=height,
            seed=seed,
        )
        out_name = _sanitize_generated_filename(prompt, filename)

    target_dir = dir_for_folder(folder)
    ensure_folder_exists(target_dir)
    file_path = os.path.join(target_dir, out_name)
    with open(file_path, "wb") as f:
        f.write(image_bytes)

    order = _read_order(folder)
    if out_name not in order:
        order.append(out_name)
        _write_order(folder, order)

    map_tiles.delete_tiles_for_map(map_rel_path(folder, out_name))
    return {"filename": out_name, "folder": folder or ""}


def ai_edit_map(
    *,
    name: str,
    folder: str | None,
    prompt: str,
    negative: str | None,
    seed: int | None,
) -> dict[str, Any]:
    """Full-map AI edit → admin-only draft (viewers unchanged until accept)."""
    folder = (folder or "").replace("\\", "/").strip("/") or None
    source = comfyui.resolve_map_source(folder, name)
    if not source.is_file():
        raise MapNotFoundError("Map file not found")

    base_png, width, height = _open_map_png(source)
    # Full-white mask = edit entire image
    mask_png = comfyui.polygon_to_mask_png(width, height, _full_polygon(width, height))
    result = comfyui.inpaint_image(
        base_png=base_png,
        mask_png=mask_png,
        prompt=prompt,
        negative=negative,
        seed=seed,
        width=width,
        height=height,
    )

    map_key = _map_key(folder, name)
    # Full-map edit → full-size opaque overlay (removable layer on accept).
    overlay_png, _rel = map_layers.build_transparent_overlay(result, mask_png, box=None)
    meta = comfyui.save_draft(
        map_key=map_key,
        image_bytes=result,
        prompt=prompt,
        negative=negative,
        seed=seed,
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


def ai_inpaint_map(
    *,
    name: str,
    folder: str | None,
    prompt: str,
    negative: str | None,
    seed: int | None,
    points: list[dict[str, float]],
) -> dict[str, Any]:
    """Polygon inpaint → admin-only draft."""
    folder = (folder or "").replace("\\", "/").strip("/") or None
    source = comfyui.resolve_map_source(folder, name)
    if not source.is_file():
        raise MapNotFoundError("Map file not found")

    base_png, _, _ = _open_map_png(source)
    try:
        result, mask_png, overlay_png, region_meta = comfyui.inpaint_polygon_on_map(
            full_png=base_png,
            points=points,
            prompt=prompt,
            negative=negative,
            seed=seed,
        )
    except ValueError as e:
        raise MapValidationError(str(e)) from e

    map_key = _map_key(folder, name)
    box = region_meta.get("box") if isinstance(region_meta.get("box"), dict) else None
    meta = comfyui.save_draft(
        map_key=map_key,
        image_bytes=result,
        prompt=prompt,
        negative=negative,
        seed=seed,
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


def accept_ai_draft(draft_id: str) -> dict[str, Any]:
    """Save draft as a parented overlay layer (does not overwrite the base map)."""
    meta = comfyui.load_draft_meta(draft_id)
    if not meta:
        raise MapNotFoundError("Draft not found")

    map_key = str(meta.get("mapKey") or "")
    slash = map_key.rfind("/")
    if slash > 0:
        folder, parent_name = map_key[:slash], map_key[slash + 1 :]
    else:
        folder, parent_name = None, map_key

    parent = comfyui.resolve_map_source(folder, parent_name)
    if not parent.is_file():
        raise MapNotFoundError("Parent map file not found")

    overlay_path = comfyui.draft_overlay_path(draft_id)
    box = meta.get("box") if isinstance(meta.get("box"), dict) else None
    mask_path = None
    ddir = comfyui.draft_dir(map_key)
    candidate_mask = ddir / f"{draft_id}.mask.png"
    if candidate_mask.is_file():
        mask_path = candidate_mask

    if overlay_path is not None:
        overlay_png = overlay_path.read_bytes()
        relative = {
            "x": float(box["left"]) if box and "left" in box else 0.0,
            "y": float(box["top"]) if box and "top" in box else 0.0,
            "scale": 1.0,
            "rotation": 0.0,
        }
    else:
        draft_path = comfyui.draft_image_path(draft_id)
        if draft_path is None:
            raise MapNotFoundError("Draft image missing")
        mask_bytes = mask_path.read_bytes() if mask_path else None
        overlay_png, relative = map_layers.build_transparent_overlay(
            draft_path.read_bytes(),
            mask_bytes,
            box=box,
        )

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
    comfyui.delete_draft(draft_id)

    return {
        "message": "Draft accepted as layer",
        "name": layer_name,
        "folder": folder or "",
        "parentMapKey": _map_key(folder, parent_name),
        "rootMapKey": _map_key(folder, root_name),
        "relative": relative,
    }
