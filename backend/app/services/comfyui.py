"""ComfyUI client for battlemap generate / inpaint on a LAN host (e.g. DGX Spark)."""

from __future__ import annotations

import copy
import json
import math
import os
import threading
import time
import uuid
from io import BytesIO
from pathlib import Path
from typing import Any

import httpx
from loguru import logger
from PIL import Image, ImageDraw, ImageFilter

from ..core.constants import COMFY_DIR, MAP_DRAFTS_DIR, MAPS_DIR

DEFAULT_NEGATIVE = (
    "people, characters, text, watermark, logo, UI, isometric, perspective, "
    "blurry, low quality, deformed"
)

# Soft pad around the polygon bbox sent to the model (fraction of longer side).
INPAINT_PAD_RATIO = 0.2
INPAINT_PAD_MIN = 64
INPAINT_PAD_MAX = 256
# Cap crop side so Flux stays responsive on large maps.
INPAINT_MAX_SIDE = 1280
# Full-map refine (img2img): keep composition; polygon inpaint stays higher.
REFINE_DENOISE_DEFAULT = 0.35
INPAINT_DENOISE_DEFAULT = 0.85

_cancel_lock = threading.Lock()
_cancel_requested = threading.Event()
_active_prompt_id: str | None = None


def is_configured() -> bool:
    return bool(os.environ.get("COMFYUI_BASE_URL", "").strip())


def base_url() -> str:
    return os.environ.get("COMFYUI_BASE_URL", "").strip().rstrip("/")


def timeout_sec() -> float:
    raw = os.environ.get("COMFYUI_TIMEOUT_SEC", "300").strip()
    try:
        return max(30.0, float(raw))
    except ValueError:
        return 300.0


def _path_from_env(env_key: str, default: Path) -> Path:
    raw = os.environ.get(env_key, "").strip()
    return Path(raw).expanduser() if raw else default


def generate_workflow_path() -> Path:
    return _path_from_env("COMFYUI_GENERATE_WORKFLOW", COMFY_DIR / "generate_api.json")


def generate_fields_path() -> Path:
    return _path_from_env("COMFYUI_GENERATE_FIELDS", COMFY_DIR / "generate_fields.json")


def inpaint_workflow_path() -> Path:
    return _path_from_env("COMFYUI_INPAINT_WORKFLOW", COMFY_DIR / "inpaint_api.json")


def inpaint_fields_path() -> Path:
    return _path_from_env("COMFYUI_INPAINT_FIELDS", COMFY_DIR / "inpaint_fields.json")


def status() -> dict[str, Any]:
    if not is_configured():
        return {"enabled": False, "reachable": False, "base_url": None}
    url = base_url()
    reachable = False
    try:
        with httpx.Client(timeout=5.0) as client:
            r = client.get(f"{url}/system_stats")
            reachable = r.status_code < 500
    except httpx.HTTPError:
        reachable = False
    return {"enabled": True, "reachable": reachable, "base_url": url}


def _load_json(path: Path) -> dict[str, Any]:
    if not path.is_file():
        raise FileNotFoundError(f"Missing ComfyUI config: {path}")
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    if not isinstance(data, dict):
        raise ValueError(f"Expected object JSON in {path}")
    # Strip comment keys
    return {k: v for k, v in data.items() if not str(k).startswith("_")}


def _apply_fields(
    workflow: dict[str, Any],
    fields: dict[str, Any],
    values: dict[str, Any],
) -> dict[str, Any]:
    wf = copy.deepcopy(workflow)
    for key, value in values.items():
        if value is None or key not in fields:
            continue
        specs = fields[key]
        if isinstance(specs, dict):
            specs = [specs]
        if not isinstance(specs, list):
            raise ValueError(f"Invalid field map for {key}")
        for spec in specs:
            node_id = str(spec["node"])
            field = str(spec["field"])
            if node_id not in wf:
                raise KeyError(f"Workflow missing node {node_id} for field {key}")
            inputs = wf[node_id].setdefault("inputs", {})
            inputs[field] = value
    return wf


def _client_id() -> str:
    return f"spelltable-{uuid.uuid4().hex[:12]}"


class ComfyCancelledError(RuntimeError):
    """Raised when the admin aborts an in-flight ComfyUI job."""


def interrupt() -> dict[str, Any]:
    """Ask ComfyUI to stop the current job and clear pending queue items."""
    _cancel_requested.set()
    url = base_url()
    if not url:
        return {"ok": False, "detail": "COMFYUI_BASE_URL is not set"}
    detail: dict[str, Any] = {"ok": True}
    try:
        with httpx.Client(timeout=10.0) as client:
            r = client.post(f"{url}/interrupt")
            detail["interrupt"] = r.status_code
            # Clear waiting queue so a cancelled job does not resume later.
            r2 = client.post(f"{url}/queue", json={"clear": True})
            detail["queue_clear"] = r2.status_code
    except httpx.HTTPError as e:
        logger.warning(f"ComfyUI interrupt failed: {e}")
        detail["ok"] = False
        detail["error"] = str(e)
    return detail


def estimate_inpaint_seconds(width: int, height: int) -> int:
    """Rough ETA for Flux.1 Dev ~20 steps on a Spark-class box."""
    mp = max(0.05, (width * height) / (1024 * 1024))
    return int(round(18 + mp * 42))


def _queue_and_wait(workflow: dict[str, Any]) -> dict[str, Any]:
    global _active_prompt_id

    url = base_url()
    if not url:
        raise RuntimeError("COMFYUI_BASE_URL is not set")

    client_id = _client_id()
    timeout = timeout_sec()
    deadline = time.monotonic() + timeout
    prompt_id: str | None = None

    _cancel_requested.clear()

    try:
        with httpx.Client(timeout=timeout) as client:
            resp = client.post(
                f"{url}/prompt",
                json={"prompt": workflow, "client_id": client_id},
            )
            if resp.status_code >= 400:
                raise RuntimeError(
                    f"ComfyUI /prompt failed: {resp.status_code} {resp.text}"
                )
            payload = resp.json()
            prompt_id = payload.get("prompt_id")
            if not prompt_id:
                raise RuntimeError(f"ComfyUI /prompt missing prompt_id: {payload}")

            with _cancel_lock:
                _active_prompt_id = str(prompt_id)

            if _cancel_requested.is_set():
                raise ComfyCancelledError("Cancelled")

            while time.monotonic() < deadline:
                if _cancel_requested.is_set():
                    raise ComfyCancelledError("Cancelled")
                hist = client.get(f"{url}/history/{prompt_id}")
                hist.raise_for_status()
                data = hist.json()
                entry = data.get(prompt_id)
                if isinstance(entry, dict) and entry.get("outputs"):
                    return entry
                # Interrupted runs may land in history without outputs.
                if (
                    isinstance(entry, dict)
                    and entry.get("status", {}).get("status_str") == "error"
                ):
                    messages = entry.get("status", {}).get("messages") or []
                    raise RuntimeError(f"ComfyUI job failed: {messages}")
                time.sleep(0.75)

        raise TimeoutError(f"ComfyUI prompt {prompt_id} timed out after {timeout}s")
    finally:
        with _cancel_lock:
            if prompt_id is not None and _active_prompt_id == prompt_id:
                _active_prompt_id = None


def _first_image_ref(history_entry: dict[str, Any]) -> dict[str, str]:
    outputs = history_entry.get("outputs") or {}
    for _node_id, node_out in outputs.items():
        images = node_out.get("images") if isinstance(node_out, dict) else None
        if not images:
            continue
        img = images[0]
        return {
            "filename": img["filename"],
            "subfolder": img.get("subfolder") or "",
            "type": img.get("type") or "output",
        }
    raise RuntimeError("ComfyUI history has no output images")


def _download_image(ref: dict[str, str]) -> bytes:
    url = base_url()
    with httpx.Client(timeout=timeout_sec()) as client:
        r = client.get(f"{url}/view", params=ref)
        r.raise_for_status()
        content = r.content
        if not isinstance(content, (bytes, bytearray)):
            raise RuntimeError("ComfyUI /view returned non-bytes body")
        return bytes(content)


def _upload_image(data: bytes, filename: str) -> str:
    """Upload image to ComfyUI input folder; returns filename for LoadImage."""
    url = base_url()
    with httpx.Client(timeout=timeout_sec()) as client:
        r = client.post(
            f"{url}/upload/image",
            files={"image": (filename, data, "image/png")},
            data={"overwrite": "true"},
        )
        r.raise_for_status()
        body = r.json()
        name = body.get("name") or filename
        return str(name)


def generate_image(
    *,
    prompt: str,
    negative: str | None = None,
    width: int = 1024,
    height: int = 1024,
    seed: int | None = None,
) -> bytes:
    workflow = _load_json(generate_workflow_path())
    fields = _load_json(generate_fields_path())
    values: dict[str, Any] = {
        "prompt": prompt,
        "negative": negative if negative is not None else DEFAULT_NEGATIVE,
        "width": int(width),
        "height": int(height),
    }
    if seed is not None:
        values["seed"] = int(seed)
    else:
        values["seed"] = int(uuid.uuid4().int % (2**32))

    wf = _apply_fields(workflow, fields, values)
    # Drop non-node keys that aren't dict nodes
    wf = {k: v for k, v in wf.items() if isinstance(v, dict) and "class_type" in v}
    entry = _queue_and_wait(wf)
    return _download_image(_first_image_ref(entry))


def build_refine_prompt(user_prompt: str) -> str:
    """Anchor short edit prompts so the model keeps the existing map."""
    text = (user_prompt or "").strip()
    if not text:
        return text
    lower = text.lower()
    # User already described a full scene — don't double-wrap.
    if "battlemap" in lower or "top-down" in lower or "top down" in lower:
        if "keep" in lower or "same" in lower or "preserve" in lower:
            return text
    return (
        "top-down fantasy battlemap, preserve the existing layout, terrain, "
        f"colors, and composition; only make this change: {text}"
    )


def inpaint_image(
    *,
    base_png: bytes,
    mask_png: bytes,
    prompt: str,
    negative: str | None = None,
    seed: int | None = None,
    width: int | None = None,
    height: int | None = None,
    denoise: float | None = None,
) -> bytes:
    workflow = _load_json(inpaint_workflow_path())
    fields = _load_json(inpaint_fields_path())

    if width is None or height is None:
        with Image.open(BytesIO(base_png)) as img:
            width = width or img.size[0]
            height = height or img.size[1]

    base_name = _upload_image(base_png, f"st_base_{uuid.uuid4().hex[:10]}.png")
    mask_name = _upload_image(mask_png, f"st_mask_{uuid.uuid4().hex[:10]}.png")

    dn = INPAINT_DENOISE_DEFAULT if denoise is None else float(denoise)
    dn = max(0.05, min(1.0, dn))

    values: dict[str, Any] = {
        "prompt": prompt,
        "negative": negative if negative is not None else DEFAULT_NEGATIVE,
        "image": base_name,
        "mask": mask_name,
        "seed": int(seed) if seed is not None else int(uuid.uuid4().int % (2**32)),
        "width": int(width),
        "height": int(height),
        "denoise": dn,
    }
    wf = _apply_fields(workflow, fields, values)
    wf = {k: v for k, v in wf.items() if isinstance(v, dict) and "class_type" in v}
    entry = _queue_and_wait(wf)
    return _download_image(_first_image_ref(entry))


def _snap8(n: int) -> int:
    return max(8, int(n) // 8 * 8)


def polygon_bbox_padded(
    width: int,
    height: int,
    points: list[dict[str, float]],
) -> tuple[int, int, int, int]:
    """Return inclusive-exclusive crop box (left, top, right, bottom) with padding."""
    xs = [float(p["x"]) for p in points]
    ys = [float(p["y"]) for p in points]
    min_x, max_x = min(xs), max(xs)
    min_y, max_y = min(ys), max(ys)
    bw = max(1.0, max_x - min_x)
    bh = max(1.0, max_y - min_y)
    pad = int(
        max(
            INPAINT_PAD_MIN,
            min(INPAINT_PAD_MAX, max(bw, bh) * INPAINT_PAD_RATIO),
        )
    )
    left = max(0, int(math.floor(min_x - pad)))
    top = max(0, int(math.floor(min_y - pad)))
    right = min(width, int(math.ceil(max_x + pad)))
    bottom = min(height, int(math.ceil(max_y + pad)))

    cw = _snap8(right - left)
    ch = _snap8(bottom - top)
    if left + cw > width:
        left = max(0, width - cw)
        cw = _snap8(width - left)
    if top + ch > height:
        top = max(0, height - ch)
        ch = _snap8(height - top)
    right = left + cw
    bottom = top + ch
    return left, top, right, bottom


def polygon_to_mask_image(
    width: int,
    height: int,
    points: list[dict[str, float]],
) -> Image.Image:
    """White fill on black = region to edit (ComfyUI inpaint convention)."""
    img = Image.new("L", (width, height), 0)
    if len(points) >= 3:
        xy = [(float(p["x"]), float(p["y"])) for p in points]
        draw = ImageDraw.Draw(img)
        draw.polygon(xy, fill=255)
    return img


def polygon_to_mask_png(
    width: int,
    height: int,
    points: list[dict[str, float]],
) -> bytes:
    buf = BytesIO()
    polygon_to_mask_image(width, height, points).save(buf, format="PNG")
    return buf.getvalue()


def mask_has_editable_region(mask_png: bytes) -> bool:
    """True if the mask has any white (editable) pixels."""
    with Image.open(BytesIO(mask_png)) as img:
        gray = img.convert("L")
        extrema = gray.getextrema()
        if not extrema:
            return False
        # Mode "L" returns (min, max); other modes can return per-channel tuples.
        if isinstance(extrema[0], tuple):
            return any(channel[1] > 0 for channel in extrema)  # type: ignore[index]
        return int(extrema[1]) > 0


def prepare_region_inpaint(
    full_rgba: Image.Image,
    points: list[dict[str, float]],
) -> tuple[bytes, bytes, tuple[int, int, int, int], Image.Image, float]:
    """
    Crop the map to the polygon bbox (+ pad) for ComfyUI.

    Returns crop_png, mask_png, box, full_mask_L, scale_used.
    scale_used < 1 means the crop was downscaled for the model.
    """
    width, height = full_rgba.size
    left, top, right, bottom = polygon_bbox_padded(width, height, points)
    cw, ch = right - left, bottom - top

    full_mask = polygon_to_mask_image(width, height, points)
    crop_rgba = full_rgba.crop((left, top, right, bottom))
    crop_mask = full_mask.crop((left, top, right, bottom))

    scale = 1.0
    max_side = max(cw, ch)
    if max_side > INPAINT_MAX_SIDE:
        scale = INPAINT_MAX_SIDE / max_side
        new_w = _snap8(max(8, int(cw * scale)))
        new_h = _snap8(max(8, int(ch * scale)))
        crop_rgba = crop_rgba.resize((new_w, new_h), Image.Resampling.LANCZOS)
        crop_mask = crop_mask.resize((new_w, new_h), Image.Resampling.BILINEAR)

    # Soften mask edges slightly so the model blends better.
    crop_mask = crop_mask.filter(ImageFilter.GaussianBlur(radius=2))

    crop_buf = BytesIO()
    crop_rgba.convert("RGBA").save(crop_buf, format="PNG")
    mask_buf = BytesIO()
    crop_mask.save(mask_buf, format="PNG")
    return (
        crop_buf.getvalue(),
        mask_buf.getvalue(),
        (left, top, right, bottom),
        full_mask,
        scale,
    )


def composite_region_result(
    full_rgba: Image.Image,
    result_bytes: bytes,
    box: tuple[int, int, int, int],
    full_mask: Image.Image,
    _scale: float,
) -> bytes:
    """Paste the inpainted crop back onto the full map using a feathered mask."""
    left, top, right, bottom = box
    cw, ch = right - left, bottom - top

    with Image.open(BytesIO(result_bytes)) as raw:
        patch = raw.convert("RGBA")
    if patch.size != (cw, ch):
        patch = patch.resize((cw, ch), Image.Resampling.LANCZOS)

    region_mask = full_mask.crop((left, top, right, bottom))
    # Feather for seamless edges when pasting back.
    feather = max(4, min(24, int(min(cw, ch) * 0.04)))
    region_mask = region_mask.filter(ImageFilter.GaussianBlur(radius=feather))

    out = full_rgba.copy()
    out.paste(patch, (left, top), region_mask)
    buf = BytesIO()
    out.save(buf, format="PNG")
    return buf.getvalue()


def build_overlay_from_crop(
    result_crop_bytes: bytes,
    crop_mask_png: bytes,
) -> bytes:
    """RGBA patch: RGB from inpaint result, alpha from (feathered) crop mask."""
    with Image.open(BytesIO(result_crop_bytes)) as raw:
        patch = raw.convert("RGBA")
    with Image.open(BytesIO(crop_mask_png)) as m:
        mask = m.convert("L")
    if mask.size != patch.size:
        mask = mask.resize(patch.size, Image.Resampling.BILINEAR)
    feather = max(4, min(24, int(min(patch.size) * 0.04)))
    mask = mask.filter(ImageFilter.GaussianBlur(radius=feather))
    r, g, b, _a = patch.split()
    out = Image.merge("RGBA", (r, g, b, mask))
    buf = BytesIO()
    out.save(buf, format="PNG")
    return buf.getvalue()


def inpaint_polygon_on_map(
    *,
    full_png: bytes,
    points: list[dict[str, float]],
    prompt: str,
    negative: str | None = None,
    seed: int | None = None,
) -> tuple[bytes, bytes, bytes, dict[str, Any]]:
    """
    Inpaint only the padded polygon region.

    Returns full preview PNG, full mask PNG, transparent overlay patch PNG,
    and meta (crop size, ETA hint, box).
    """
    with Image.open(BytesIO(full_png)) as img:
        full_rgba = img.convert("RGBA")

    crop_png, mask_png, box, full_mask, scale = prepare_region_inpaint(
        full_rgba, points
    )
    if not mask_has_editable_region(mask_png):
        raise ValueError(
            "Polygon does not cover any pixels of this map. Draw on the map image itself."
        )

    with Image.open(BytesIO(crop_png)) as crop_img:
        cw, ch = crop_img.size

    result_crop = inpaint_image(
        base_png=crop_png,
        mask_png=mask_png,
        prompt=prompt,
        negative=negative,
        seed=seed,
        width=cw,
        height=ch,
    )
    # Resize result back to box size if model scaled
    left, top, right, bottom = box
    native_w, native_h = right - left, bottom - top
    with Image.open(BytesIO(result_crop)) as raw:
        patch = raw.convert("RGBA")
    if patch.size != (native_w, native_h):
        patch = patch.resize((native_w, native_h), Image.Resampling.LANCZOS)
        buf = BytesIO()
        patch.save(buf, format="PNG")
        result_crop = buf.getvalue()
        with Image.open(BytesIO(mask_png)) as m:
            mask_img = m.convert("L").resize(
                (native_w, native_h), Image.Resampling.BILINEAR
            )
            mbuf = BytesIO()
            mask_img.save(mbuf, format="PNG")
            mask_png = mbuf.getvalue()

    full_result = composite_region_result(full_rgba, result_crop, box, full_mask, scale)
    overlay_png = build_overlay_from_crop(result_crop, mask_png)
    full_mask_buf = BytesIO()
    full_mask.save(full_mask_buf, format="PNG")
    meta = {
        "cropWidth": native_w,
        "cropHeight": native_h,
        "box": {"left": box[0], "top": box[1], "right": box[2], "bottom": box[3]},
        "scale": scale,
        "estimatedSeconds": estimate_inpaint_seconds(cw, ch),
    }
    return full_result, full_mask_buf.getvalue(), overlay_png, meta


def draft_dir(map_key: str) -> Path:
    safe = map_key.replace("\\", "/").strip("/")
    # Flatten path separators for a single directory name
    safe = safe.replace("/", "__")
    path = Path(MAP_DRAFTS_DIR) / safe
    path.mkdir(parents=True, exist_ok=True)
    return path


def save_draft(
    *,
    map_key: str,
    image_bytes: bytes,
    prompt: str,
    negative: str | None,
    seed: int | None,
    kind: str,
    mask_bytes: bytes | None = None,
    overlay_bytes: bytes | None = None,
    box: dict[str, int] | None = None,
    region: dict[str, Any] | None = None,
) -> dict[str, Any]:
    draft_id = uuid.uuid4().hex
    ddir = draft_dir(map_key)
    image_path = ddir / f"{draft_id}.webp"
    meta_path = ddir / f"{draft_id}.meta.json"

    img = Image.open(BytesIO(image_bytes)).convert("RGBA")
    img.save(image_path, format="WEBP", quality=90)

    if mask_bytes:
        (ddir / f"{draft_id}.mask.png").write_bytes(mask_bytes)

    overlay_name = None
    if overlay_bytes:
        overlay_name = f"{draft_id}.overlay.png"
        (ddir / overlay_name).write_bytes(overlay_bytes)

    meta: dict[str, Any] = {
        "draftId": draft_id,
        "mapKey": map_key,
        "prompt": prompt,
        "negative": negative,
        "seed": seed,
        "kind": kind,
        "image": image_path.name,
    }
    if overlay_name:
        meta["overlay"] = overlay_name
    if box:
        meta["box"] = box
    if region:
        meta["region"] = region
    meta_path.write_text(json.dumps(meta, indent=2), encoding="utf-8")
    return meta


def load_draft_meta(draft_id: str) -> dict[str, Any] | None:
    root = Path(MAP_DRAFTS_DIR)
    if not root.is_dir():
        return None
    for meta_path in root.rglob(f"{draft_id}.meta.json"):
        try:
            data = json.loads(meta_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return None
        if isinstance(data, dict):
            return data
        return None
    return None


def draft_overlay_path(draft_id: str) -> Path | None:
    meta = load_draft_meta(draft_id)
    if not meta:
        return None
    map_key = meta.get("mapKey") or ""
    name = meta.get("overlay") or f"{draft_id}.overlay.png"
    path = draft_dir(map_key) / name
    return path if path.is_file() else None


def draft_image_path(draft_id: str) -> Path | None:
    meta = load_draft_meta(draft_id)
    if not meta:
        return None
    map_key = meta.get("mapKey") or ""
    name = meta.get("image") or f"{draft_id}.webp"
    path = draft_dir(map_key) / name
    return path if path.is_file() else None


def delete_draft(draft_id: str) -> bool:
    meta = load_draft_meta(draft_id)
    if not meta:
        return False
    map_key = meta.get("mapKey") or ""
    ddir = draft_dir(map_key)
    for pattern in (
        f"{draft_id}.webp",
        f"{draft_id}.meta.json",
        f"{draft_id}.mask.png",
        f"{draft_id}.overlay.png",
        f"{draft_id}.png",
    ):
        p = ddir / pattern
        if p.is_file():
            try:
                p.unlink()
            except OSError as e:
                logger.warning(f"Failed to delete draft file {p}: {e}")
    return True


def resolve_map_source(folder: str | None, name: str) -> Path:
    if folder:
        return Path(MAPS_DIR) / folder.replace("\\", "/") / name
    return Path(MAPS_DIR) / name
