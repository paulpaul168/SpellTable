"""XYZ WebP tile pyramids for large battle maps."""

from __future__ import annotations

import json
import math
import shutil
import threading
from pathlib import Path
from typing import Any

from loguru import logger
from PIL import Image

from ..core.constants import MAP_TILES_DIR, MAPS_DIR
from ..core.paths import safe_resolve

TILE_SIZE = 512
OVERVIEW_MAX_EDGE = 1024
WEBP_QUALITY = 80
TILE_FORMAT = "webp"
META_FILENAME = "meta.json"
OVERVIEW_FILENAME = "overview.webp"

# Trusted local admin uploads; originals can exceed Pillow's default bomb limit.
Image.MAX_IMAGE_PIXELS = 500_000_000

TILEABLE_EXTENSIONS = frozenset(
    {".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tif", ".tiff"}
)

_generation_lock = threading.Lock()
_generating: set[str] = set()


def normalize_map_rel_path(rel_path: str) -> str:
    """Normalize a maps-relative path to use forward slashes."""
    return rel_path.replace("\\", "/").lstrip("/")


def source_path_for_rel(rel_path: str) -> Path:
    """Resolve a maps-relative path to an absolute source file.

    Raises ValueError if the path escapes MAPS_DIR.
    """
    return safe_resolve(MAPS_DIR, rel_path)


def tile_cache_dir_for_rel(rel_path: str) -> Path:
    """
    Cache directory for a map file.

    ``CoS/foo/bar.jpg`` → ``storage/map_tiles/CoS/foo/bar/``

    Raises ValueError if the path escapes MAP_TILES_DIR.
    """
    normalized = normalize_map_rel_path(rel_path)
    stem_path = Path(normalized)
    without_ext = stem_path.with_suffix("")
    return safe_resolve(MAP_TILES_DIR, str(without_ext))


def is_tileable(rel_path: str) -> bool:
    return Path(rel_path).suffix.lower() in TILEABLE_EXTENSIONS


def _meta_path(cache_dir: Path) -> Path:
    return cache_dir / META_FILENAME


def _overview_path(cache_dir: Path) -> Path:
    return cache_dir / OVERVIEW_FILENAME


def _tile_path(cache_dir: Path, z: int, x: int, y: int) -> Path:
    return cache_dir / str(z) / str(x) / f"{y}.{TILE_FORMAT}"


_META_CACHE_LIMIT = 64
# Parsed meta.json cache keyed by (path, mtime_ns, size); writes are
# invalidated automatically because the key includes the file stats.
_meta_cache: dict[tuple[str, int, int], dict[str, Any]] = {}


def read_meta(rel_path: str) -> dict[str, Any] | None:
    meta_file = _meta_path(tile_cache_dir_for_rel(rel_path))
    try:
        st = meta_file.stat()
    except OSError:
        return None
    key = (str(meta_file), st.st_mtime_ns, st.st_size)
    cached = _meta_cache.get(key)
    if cached is not None:
        return dict(cached)
    if not meta_file.is_file():
        return None
    try:
        with open(meta_file, encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, json.JSONDecodeError) as e:
        logger.warning(f"Failed to read tile meta for {rel_path}: {e}")
        return None
    if not isinstance(data, dict):
        return None
    if len(_meta_cache) >= _META_CACHE_LIMIT:
        _meta_cache.clear()
    _meta_cache[key] = data
    return data


def tiles_are_fresh(rel_path: str) -> bool:
    """True if a completed pyramid meta exists and is newer than the source."""
    source = source_path_for_rel(rel_path)
    meta = read_meta(rel_path)
    if not source.is_file() or meta is None:
        return False
    if meta.get("ready") is False:
        return False
    meta_file = _meta_path(tile_cache_dir_for_rel(rel_path))
    try:
        return meta_file.stat().st_mtime >= source.stat().st_mtime
    except OSError:
        return False


def is_generating(rel_path: str) -> bool:
    return normalize_map_rel_path(rel_path) in _generating


def max_zoom_for(width: int, height: int, tile_size: int = TILE_SIZE) -> int:
    longest = max(width, height)
    if longest <= tile_size:
        return 0
    return int(math.ceil(math.log2(longest / tile_size)))


def _write_overview(img: Image.Image, dest: Path) -> None:
    w, h = img.size
    longest = max(w, h)
    if longest <= OVERVIEW_MAX_EDGE:
        overview = img
    else:
        scale = OVERVIEW_MAX_EDGE / longest
        overview = img.resize(
            (max(1, int(round(w * scale))), max(1, int(round(h * scale)))),
            Image.Resampling.LANCZOS,
        )
    dest.parent.mkdir(parents=True, exist_ok=True)
    overview.save(dest, format="WEBP", quality=WEBP_QUALITY, method=4)


def _save_level_tiles(level_img: Image.Image, cache_dir: Path, z: int) -> None:
    width, height = level_img.size
    tiles_x = math.ceil(width / TILE_SIZE)
    tiles_y = math.ceil(height / TILE_SIZE)
    for ty in range(tiles_y):
        for tx in range(tiles_x):
            left = tx * TILE_SIZE
            top = ty * TILE_SIZE
            right = min(left + TILE_SIZE, width)
            bottom = min(top + TILE_SIZE, height)
            tile = level_img.crop((left, top, right, bottom))
            out = _tile_path(cache_dir, z, tx, ty)
            out.parent.mkdir(parents=True, exist_ok=True)
            tile.save(out, format="WEBP", quality=WEBP_QUALITY, method=4)


def _image_size(source: Path) -> tuple[int, int]:
    with Image.open(source) as opened:
        return opened.size


def _write_meta(cache_dir: Path, meta: dict[str, Any]) -> None:
    cache_dir.mkdir(parents=True, exist_ok=True)
    with open(_meta_path(cache_dir), mode="w", encoding="utf-8") as f:
        json.dump(meta, f, indent=2)


def _source_mtime(source: Path) -> int:
    return int(source.stat().st_mtime)


def _base_meta(
    normalized: str, source: Path, width: int, height: int
) -> dict[str, Any]:
    return {
        "width": width,
        "height": height,
        "tileSize": TILE_SIZE,
        "maxZoom": max_zoom_for(width, height),
        "format": TILE_FORMAT,
        "overview": OVERVIEW_FILENAME,
        "path": normalized,
        "sourceMtime": _source_mtime(source),
        "ready": False,
    }


def _overview_is_current(overview: Path, source: Path) -> bool:
    """True when overview.webp exists and is not older than the source file."""
    if not overview.is_file():
        return False
    try:
        return overview.stat().st_mtime >= source.stat().st_mtime
    except OSError:
        return False


def ensure_stub_meta(rel_path: str) -> dict[str, Any]:
    """Fast path: write/read stub meta from image headers only (no full decode)."""
    normalized = normalize_map_rel_path(rel_path)
    if not is_tileable(normalized):
        raise ValueError(f"Map format is not tileable: {normalized}")

    source = source_path_for_rel(normalized)
    if not source.is_file():
        raise FileNotFoundError(f"Map source not found: {normalized}")

    if tiles_are_fresh(normalized):
        fresh = read_meta(normalized)
        if fresh is not None:
            return fresh

    # Same-file stub (tiling still running) can be reused. A newer source cannot.
    existing = read_meta(normalized)
    source_mtime = _source_mtime(source)
    if (
        existing is not None
        and existing.get("ready") is False
        and existing.get("sourceMtime") == source_mtime
    ):
        return existing

    width, height = _image_size(source)
    stub = _base_meta(normalized, source, width, height)
    _write_meta(tile_cache_dir_for_rel(normalized), stub)
    return stub


def ensure_overview(rel_path: str) -> dict[str, Any]:
    """
    Ensure a low-res overview (+ stub meta) exists without building the full pyramid.

    Returns meta with ``ready=False`` until ``generate_tiles_for_map`` completes.
    Rebuilds overview.webp when it is missing or older than the source file.
    """
    normalized = normalize_map_rel_path(rel_path)
    meta = ensure_stub_meta(normalized)

    if tiles_are_fresh(normalized):
        return meta

    source = source_path_for_rel(normalized)
    overview = _overview_path(tile_cache_dir_for_rel(normalized))
    if _overview_is_current(overview, source):
        return meta

    with Image.open(source) as opened:
        # Prefer partial decode for JPEG when possible
        try:
            opened.draft(
                "RGB",
                (OVERVIEW_MAX_EDGE, OVERVIEW_MAX_EDGE),
            )
        except Exception:
            pass
        img = (
            opened.convert("RGBA")
            if "A" in opened.getbands()
            else opened.convert("RGB")
        )
        _write_overview(img, overview)
    return meta


def generate_tiles_for_map(rel_path: str, *, force: bool = False) -> dict[str, Any]:
    """
    Build an XYZ WebP pyramid for a map relative to MAPS_DIR.

    Returns the meta dict. Idempotent unless ``force`` is True.
    """
    normalized = normalize_map_rel_path(rel_path)
    if not is_tileable(normalized):
        raise ValueError(f"Map format is not tileable: {normalized}")

    source = source_path_for_rel(normalized)
    if not source.is_file():
        raise FileNotFoundError(f"Map source not found: {normalized}")

    cache_dir = tile_cache_dir_for_rel(normalized)
    if not force and tiles_are_fresh(normalized):
        meta = read_meta(normalized)
        if meta is not None:
            return meta

    with _generation_lock:
        if normalized in _generating:
            # Another worker is building; return stub/current meta.
            return ensure_stub_meta(normalized)
        _generating.add(normalized)

    try:
        logger.info(f"Generating map tiles for {normalized}")
        # Keep overview if present; rebuild tile zoom dirs.
        if cache_dir.exists() and force:
            # Preserve nothing when forcing a full rebuild
            shutil.rmtree(cache_dir)
            cache_dir.mkdir(parents=True, exist_ok=True)
        else:
            cache_dir.mkdir(parents=True, exist_ok=True)
            for child in cache_dir.iterdir():
                if child.is_dir() and child.name.isdigit():
                    shutil.rmtree(child)

        with Image.open(source) as opened:
            img = (
                opened.convert("RGBA")
                if "A" in opened.getbands()
                else opened.convert("RGB")
            )
            width, height = img.size

            _write_overview(img, _overview_path(cache_dir))
            stub = _base_meta(normalized, source, width, height)
            _write_meta(cache_dir, stub)

            current = img
            max_z = int(stub["maxZoom"])
            for z in range(max_z, -1, -1):
                _save_level_tiles(current, cache_dir, z)
                if z > 0:
                    cw, ch = current.size
                    current = current.resize(
                        (max(1, math.ceil(cw / 2)), max(1, math.ceil(ch / 2))),
                        Image.Resampling.LANCZOS,
                    )

        meta = {
            **stub,
            "ready": True,
        }
        _write_meta(cache_dir, meta)

        logger.info(
            f"Finished tiles for {normalized} ({width}x{height}, maxZoom={max_z})"
        )
        return meta
    finally:
        with _generation_lock:
            _generating.discard(normalized)


def ensure_tiles(rel_path: str) -> dict[str, Any]:
    """Return fresh meta, generating tiles if needed (blocking)."""
    normalized = normalize_map_rel_path(rel_path)
    if tiles_are_fresh(normalized):
        meta = read_meta(normalized)
        if meta is not None:
            return meta
    return generate_tiles_for_map(normalized)


def get_or_start_tile_meta(rel_path: str) -> tuple[dict[str, Any], bool]:
    """
    Return ``(meta, should_generate_in_background)``.

    Never blocks on full pyramid generation. Stub meta comes from image headers.
    """
    normalized = normalize_map_rel_path(rel_path)
    if tiles_are_fresh(normalized):
        meta = read_meta(normalized)
        assert meta is not None
        return meta, False

    meta = ensure_stub_meta(normalized)
    should_start = not is_generating(normalized)
    return meta, should_start


def get_tile_file(rel_path: str, z: int, x: int, y: int) -> Path:
    """Return path to a tile file. Raises if the pyramid is not ready yet."""
    normalized = normalize_map_rel_path(rel_path)
    if not tiles_are_fresh(normalized):
        # Allow reading tiles that already exist mid-generation
        tile = _tile_path(tile_cache_dir_for_rel(normalized), z, x, y)
        if tile.is_file():
            return tile
        raise FileNotFoundError(f"Tiles not ready for {normalized} (z={z} x={x} y={y})")
    tile = _tile_path(tile_cache_dir_for_rel(normalized), z, x, y)
    if not tile.is_file():
        raise FileNotFoundError(f"Tile not found: {normalized} z={z} x={x} y={y}")
    return tile


def get_overview_file(rel_path: str) -> Path:
    normalized = normalize_map_rel_path(rel_path)
    ensure_overview(normalized)
    overview = _overview_path(tile_cache_dir_for_rel(normalized))
    if not overview.is_file():
        raise FileNotFoundError(f"Overview not found: {normalized}")
    return overview


def delete_tiles_for_map(rel_path: str) -> None:
    cache_dir = tile_cache_dir_for_rel(rel_path)
    if cache_dir == Path(MAP_TILES_DIR).resolve():
        raise ValueError("Refusing to delete the entire tile cache")
    if cache_dir.exists():
        shutil.rmtree(cache_dir)
        logger.info(f"Deleted tile cache for {normalize_map_rel_path(rel_path)}")


def rename_tiles_for_map(old_rel_path: str, new_rel_path: str) -> None:
    old_dir = tile_cache_dir_for_rel(old_rel_path)
    new_dir = tile_cache_dir_for_rel(new_rel_path)
    if not old_dir.exists():
        return
    new_dir.parent.mkdir(parents=True, exist_ok=True)
    if new_dir.exists():
        shutil.rmtree(new_dir)
    shutil.move(str(old_dir), str(new_dir))
    meta = read_meta(new_rel_path)
    if meta is not None:
        meta["path"] = normalize_map_rel_path(new_rel_path)
        with open(_meta_path(new_dir), mode="w", encoding="utf-8") as f:
            json.dump(meta, f, indent=2)
    logger.info(
        f"Moved tile cache {normalize_map_rel_path(old_rel_path)} → "
        f"{normalize_map_rel_path(new_rel_path)}"
    )


def delete_tiles_under_folder(folder_rel: str) -> None:
    """Delete all tile caches whose source path is under a maps folder."""
    folder = normalize_map_rel_path(folder_rel).rstrip("/")
    if not folder:
        return
    root = safe_resolve(MAP_TILES_DIR, folder)
    if root == Path(MAP_TILES_DIR).resolve():
        raise ValueError("Refusing to delete the entire tile cache")
    if root.exists():
        shutil.rmtree(root)
        logger.info(f"Deleted tile caches under folder {folder}")


def rename_tiles_under_folder(old_folder: str, new_folder: str) -> None:
    old = normalize_map_rel_path(old_folder).rstrip("/")
    new = normalize_map_rel_path(new_folder).rstrip("/")
    if not old or not new:
        return
    cache_root = Path(MAP_TILES_DIR).resolve()
    old_root = safe_resolve(MAP_TILES_DIR, old)
    new_root = safe_resolve(MAP_TILES_DIR, new)
    if old_root == cache_root or new_root == cache_root:
        raise ValueError("Refusing to move the entire tile cache")
    if not old_root.exists():
        return
    new_root.parent.mkdir(parents=True, exist_ok=True)
    if new_root.exists():
        shutil.rmtree(new_root)
    shutil.move(str(old_root), str(new_root))
    # Update meta.path for every map under the renamed tree
    for meta_file in new_root.rglob(META_FILENAME):
        try:
            with open(meta_file, encoding="utf-8") as f:
                data = json.load(f)
            if isinstance(data, dict) and isinstance(data.get("path"), str):
                prev = normalize_map_rel_path(data["path"])
                if prev == old or prev.startswith(old + "/"):
                    data["path"] = new + prev[len(old) :]
                    with open(meta_file, mode="w", encoding="utf-8") as f:
                        json.dump(data, f, indent=2)
        except (OSError, json.JSONDecodeError):
            continue
    logger.info(f"Moved tile caches folder {old} → {new}")


def iter_tileable_maps() -> list[str]:
    """List maps-relative paths for all tileable images under MAPS_DIR."""
    results: list[str] = []
    maps_root = Path(MAPS_DIR)
    for path in maps_root.rglob("*"):
        if not path.is_file():
            continue
        if path.name.startswith("."):
            continue
        if path.suffix.lower() not in TILEABLE_EXTENSIONS:
            continue
        rel = path.relative_to(maps_root).as_posix()
        results.append(rel)
    results.sort()
    return results
