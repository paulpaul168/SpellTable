"""Persistent AI overlay layers parented to map files (.ai_layers.json sidecars)."""

from __future__ import annotations

import json
import re
import uuid
from collections.abc import Callable
from pathlib import Path
from typing import Any

from loguru import logger
from PIL import Image, ImageFilter

from ..core.constants import MAPS_DIR

AI_LAYER_NAME_RE = re.compile(r"^(.+)_ai_[0-9a-f]{6,}\.png$", re.IGNORECASE)
MANIFEST_SUFFIX = ".ai_layers.json"


def is_ai_layer_filename(name: str) -> bool:
    return bool(AI_LAYER_NAME_RE.match(name))


def is_manifest_filename(name: str) -> bool:
    return name.endswith(MANIFEST_SUFFIX)


def _folder_dir(folder: str | None) -> Path:
    if folder:
        return Path(MAPS_DIR) / folder.replace("\\", "/")
    return Path(MAPS_DIR)


def _map_key(folder: str | None, name: str) -> str:
    cleaned = (folder or "").replace("\\", "/").strip("/")
    return f"{cleaned}/{name}" if cleaned else name


def manifest_path_for_root(folder: str | None, root_name: str) -> Path:
    stem = Path(root_name).stem
    return _folder_dir(folder) / f"{stem}{MANIFEST_SUFFIX}"


def load_manifest(path: Path) -> dict[str, Any]:
    if not path.is_file():
        return {"rootName": None, "layers": []}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as e:
        logger.warning(f"Failed to read AI layers manifest {path}: {e}")
        return {"rootName": None, "layers": []}
    if not isinstance(data, dict):
        return {"rootName": None, "layers": []}
    layers = data.get("layers")
    if not isinstance(layers, list):
        layers = []
    return {
        "rootName": data.get("rootName"),
        "layers": [L for L in layers if isinstance(L, dict) and L.get("name")],
    }


def save_manifest(path: Path, data: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2), encoding="utf-8")


def find_manifest_for_map(
    folder: str | None, name: str
) -> tuple[Path | None, dict[str, Any] | None]:
    """Find the root manifest that owns this map name (as root or a layer)."""
    directory = _folder_dir(folder)
    if not directory.is_dir():
        return None, None

    # Direct: this file is the root
    direct = manifest_path_for_root(folder, name)
    if direct.is_file():
        data = load_manifest(direct)
        if data.get("rootName") in (None, name) or Path(direct).name.startswith(
            Path(name).stem
        ):
            if not data.get("rootName"):
                data["rootName"] = name
            return direct, data

    for path in directory.glob(f"*{MANIFEST_SUFFIX}"):
        data = load_manifest(path)
        root = data.get("rootName")
        if root == name:
            return path, data
        for layer in data.get("layers") or []:
            if layer.get("name") == name or layer.get("parentName") == name:
                return path, data
    return None, None


def resolve_root_name(folder: str | None, name: str) -> str:
    path, data = find_manifest_for_map(folder, name)
    if data and data.get("rootName"):
        return str(data["rootName"])
    if path and not is_ai_layer_filename(name):
        return name
    if not is_ai_layer_filename(name):
        return name
    # Fallback: strip trailing _ai_<hex> segments
    current = name
    while True:
        m = AI_LAYER_NAME_RE.match(current)
        if not m:
            break
        # Can't recover original extension of root; keep walking parents in manifests only
        break
    return name


def list_layers_for_map(folder: str | None, name: str) -> dict[str, Any]:
    """Return root + layers tree for a map (empty if none)."""
    path, data = find_manifest_for_map(folder, name)
    if not data:
        if is_ai_layer_filename(name):
            return {"rootName": None, "folder": folder or "", "layers": []}
        return {
            "rootName": name,
            "folder": folder or "",
            "layers": [],
        }
    root = data.get("rootName") or name
    return {
        "rootName": root,
        "folder": folder or "",
        "layers": data.get("layers") or [],
    }


def upsert_layer(
    folder: str | None,
    *,
    root_name: str,
    layer_name: str,
    parent_name: str,
    relative: dict[str, float],
) -> dict[str, Any]:
    path = manifest_path_for_root(folder, root_name)
    data = load_manifest(path)
    data["rootName"] = root_name
    layers: list[dict[str, Any]] = list(data.get("layers") or [])
    entry = {
        "name": layer_name,
        "parentName": parent_name,
        "relative": {
            "x": float(relative.get("x", 0)),
            "y": float(relative.get("y", 0)),
            "scale": float(relative.get("scale", 1)),
            "rotation": float(relative.get("rotation", 0)),
        },
    }
    replaced = False
    for i, existing in enumerate(layers):
        if existing.get("name") == layer_name:
            layers[i] = entry
            replaced = True
            break
    if not replaced:
        layers.append(entry)
    data["layers"] = layers
    save_manifest(path, data)
    return data


def patch_layer_relative(
    folder: str | None,
    layer_name: str,
    relative: dict[str, float],
) -> dict[str, Any] | None:
    path, data = find_manifest_for_map(folder, layer_name)
    if not path or not data:
        return None
    layers = list(data.get("layers") or [])
    found = False
    for i, layer in enumerate(layers):
        if layer.get("name") == layer_name:
            layers[i] = {
                **layer,
                "relative": {
                    "x": float(relative.get("x", 0)),
                    "y": float(relative.get("y", 0)),
                    "scale": float(relative.get("scale", 1)),
                    "rotation": float(relative.get("rotation", 0)),
                },
            }
            found = True
            break
    if not found:
        return None
    data["layers"] = layers
    save_manifest(path, data)
    return data


def _descendant_names(layers: list[dict[str, Any]], root_layer_name: str) -> set[str]:
    """Names of root_layer_name and all descendants via parentName links."""
    children: dict[str, list[str]] = {}
    for layer in layers:
        parent = str(layer.get("parentName") or "")
        children.setdefault(parent, []).append(str(layer["name"]))
    out: set[str] = set()
    stack = [root_layer_name]
    while stack:
        cur = stack.pop()
        if cur in out:
            continue
        out.add(cur)
        stack.extend(children.get(cur, []))
    return out


def delete_layer_files_and_manifest(
    folder: str | None,
    name: str,
    *,
    delete_tiles: Callable[[str], None],
) -> list[str]:
    """
    Permanently delete a map file's AI assets.

    - If `name` is a root map: delete all layer PNGs, tiles, and the manifest.
    - If `name` is an AI layer: delete that layer + descendants, update manifest.

    Returns list of deleted image filenames (not including the root map itself).
    """
    directory = _folder_dir(folder)
    deleted: list[str] = []

    path, data = find_manifest_for_map(folder, name)
    if not data or not path:
        # No manifest: still delete lone AI layer file if requested elsewhere
        return deleted

    layers = list(data.get("layers") or [])
    root_name = str(data.get("rootName") or "")

    if name == root_name or (
        not is_ai_layer_filename(name) and Path(path).stem == Path(name).stem
    ):
        # Deleting the base map: wipe all overlays + manifest
        for layer in layers:
            layer_name = str(layer["name"])
            file_path = directory / layer_name
            if file_path.is_file():
                try:
                    file_path.unlink()
                    deleted.append(layer_name)
                except OSError as e:
                    logger.warning(f"Failed to delete AI layer {file_path}: {e}")
            rel = _map_key(folder, layer_name)
            try:
                delete_tiles(rel)
            except Exception as e:  # noqa: BLE001
                logger.warning(f"Failed to delete tiles for {rel}: {e}")
        try:
            path.unlink(missing_ok=True)
        except OSError as e:
            logger.warning(f"Failed to delete manifest {path}: {e}")
        return deleted

    # Deleting one layer (+ descendants)
    to_remove = _descendant_names(layers, name)
    remaining = [L for L in layers if L.get("name") not in to_remove]
    for layer_name in to_remove:
        file_path = directory / layer_name
        if file_path.is_file():
            try:
                file_path.unlink()
                deleted.append(layer_name)
            except OSError as e:
                logger.warning(f"Failed to delete AI layer {file_path}: {e}")
        rel = _map_key(folder, layer_name)
        try:
            delete_tiles(rel)
        except Exception as e:  # noqa: BLE001
            logger.warning(f"Failed to delete tiles for {rel}: {e}")

    if remaining:
        data["layers"] = remaining
        save_manifest(path, data)
    else:
        try:
            path.unlink(missing_ok=True)
        except OSError as e:
            logger.warning(f"Failed to delete empty manifest {path}: {e}")

    return deleted


def build_transparent_overlay(
    image_bytes: bytes,
    mask_bytes: bytes | None,
    *,
    box: dict[str, int] | None = None,
) -> tuple[bytes, dict[str, float]]:
    """
    Build an RGBA overlay PNG.

    If box is set, crop image+mask to that region (full-map composite + full mask).
    If mask is None, use full opacity.
    Returns (png_bytes, relative {x,y,scale,rotation}).
    """
    from io import BytesIO

    with Image.open(BytesIO(image_bytes)) as img:
        rgba = img.convert("RGBA")

    if mask_bytes:
        with Image.open(BytesIO(mask_bytes)) as m:
            mask = m.convert("L")
    else:
        mask = Image.new("L", rgba.size, 255)

    if box:
        left = int(box["left"])
        top = int(box["top"])
        right = int(box["right"])
        bottom = int(box["bottom"])
        rgba = rgba.crop((left, top, right, bottom))
        mask = mask.crop((left, top, right, bottom))
        relative = {"x": float(left), "y": float(top), "scale": 1.0, "rotation": 0.0}
    else:
        relative = {"x": 0.0, "y": 0.0, "scale": 1.0, "rotation": 0.0}

    if mask.size != rgba.size:
        mask = mask.resize(rgba.size, Image.Resampling.BILINEAR)

    feather = max(4, min(24, int(min(rgba.size) * 0.04)))
    mask = mask.filter(ImageFilter.GaussianBlur(radius=feather))

    r, g, b, _a = rgba.split()
    out = Image.merge("RGBA", (r, g, b, mask))
    buf = BytesIO()
    out.save(buf, format="PNG")
    return buf.getvalue(), relative


def new_layer_filename(parent_name: str) -> str:
    stem = Path(parent_name).stem
    return f"{stem}_ai_{uuid.uuid4().hex[:10]}.png"


def write_layer_png(folder: str | None, filename: str, png_bytes: bytes) -> Path:
    path = _folder_dir(folder) / filename
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(png_bytes)
    return path


def inject_layer_into_current_scene(
    *,
    folder: str | None,
    layer_name: str,
    parent_name: str,
    relative: dict[str, float],
) -> bool:
    """
    Persist the new layer onto current_scene.json so viewer reconnect / HMR
    cannot drop it before the next websocket scene save lands.
    """
    from ..core.constants import SCENES_DIR

    scene_path = Path(SCENES_DIR) / "current_scene.json"
    if not scene_path.is_file():
        return False
    try:
        scene = json.loads(scene_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as e:
        logger.warning(f"Could not read current scene for AI layer inject: {e}")
        return False

    maps = scene.get("maps")
    if not isinstance(maps, list):
        return False

    parent_key = _map_key(folder, parent_name)
    layer_key = _map_key(folder, layer_name)
    already = False
    parent_idx = -1
    for i, m in enumerate(maps):
        if not isinstance(m, dict):
            continue
        m_folder = m.get("folder") or None
        m_name = m.get("name") or ""
        key = _map_key(m_folder, m_name)
        if key == layer_key:
            already = True
        if key == parent_key:
            parent_idx = i

    if already:
        return True
    if parent_idx < 0:
        # Parent not on the table — manifest still has the layer for next add.
        return False

    layer_entry = {
        "name": layer_name,
        "folder": folder,
        "parentMapKey": parent_key,
        "data": {
            "position": {
                "x": float(relative.get("x", 0)),
                "y": float(relative.get("y", 0)),
            },
            "useGridCoordinates": False,
            "useGridScaling": False,
            "scale": float(relative.get("scale", 1)),
            "rotation": float(relative.get("rotation", 0)),
            "isHidden": False,
        },
    }
    maps.insert(parent_idx, layer_entry)
    scene["maps"] = maps
    try:
        scene_path.write_text(json.dumps(scene), encoding="utf-8")
    except OSError as e:
        logger.warning(f"Could not write current scene after AI layer inject: {e}")
        return False
    return True
