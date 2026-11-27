"""
BYO D&D Beyond monster art fetch helpers.

Used by the offline CLI and admin on-demand preview/apply routes.
Personal use only — same spirit as Aurora/FC5.
"""

from __future__ import annotations

import re
import urllib.error
import urllib.request
import uuid
from pathlib import Path

from ..core.constants import MONSTER_IMAGES_DIR

USER_AGENT = (
    "SpellTable-ddb-art-fetch/1.0 (+personal offline BYO; not a product scraper)"
)

_SLUG_RE = re.compile(r"[^a-z0-9]+")
_MONSTER_IMAGE_RE = re.compile(
    r'<img[^>]+src=["\'](https://www\.dndbeyond\.com/avatars/[^"\']+)["\'][^>]*'
    r'class=["\'][^"\']*monster-image[^"\']*["\']'
    r"|<img[^>]+class=[\"'][^\"']*monster-image[^\"']*[\"'][^>]*"
    r'src=["\'](https://www\.dndbeyond\.com/avatars/[^"\']+)["\']',
    re.IGNORECASE,
)
_LARGE_THUMB_RE = re.compile(
    r'https://www\.dndbeyond\.com/avatars/thumbnails/\d+/\d+/1000/1000/'
    r'[^"\'\s>&]+\.(?:jpg|jpeg|png|webp)',
    re.IGNORECASE,
)
_AVATAR_RE = re.compile(
    r'https://www\.dndbeyond\.com/avatars/(?!.*(?:/55/55/|/30/30/))'
    r'[^"\'\s>&]+\.(?:jpg|jpeg|png|webp)',
    re.IGNORECASE,
)


def slugify(name: str) -> str:
    return _SLUG_RE.sub("-", name.strip().lower()).strip("-")


def http_get(url: str, cookie: str = "") -> tuple[int, bytes, str]:
    headers = {"User-Agent": USER_AGENT, "Accept": "*/*"}
    if cookie:
        headers["Cookie"] = cookie
    req = urllib.request.Request(url, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            content_type = resp.headers.get("Content-Type", "")
            return resp.status, resp.read(), content_type
    except urllib.error.HTTPError as e:
        body = e.read() if e.fp else b""
        return e.code, body, e.headers.get("Content-Type", "") if e.headers else ""


def _clean_url(url: str) -> str:
    return (
        url.strip()
        .replace("&#x27;", "")
        .replace("&amp;", "&")
        .split("?", 1)[0]
    )


def find_art_url(html: str, monster_name: str = "") -> str | None:
    """Prefer the page's monster portrait — never sitewide og:image marketing art."""
    for match in _MONSTER_IMAGE_RE.finditer(html):
        url = _clean_url(match.group(1) or match.group(2) or "")
        if url:
            return url

    if monster_name.strip():
        needle = re.escape(monster_name.strip())
        alt_match = re.search(
            rf'src=["\'](https://www\.dndbeyond\.com/avatars/[^"\']+)["\'][^>]*'
            rf'alt=["\'][^"\']*{needle}[^"\']*["\']'
            rf'|alt=["\'][^"\']*{needle}[^"\']*["\'][^>]*'
            rf'src=["\'](https://www\.dndbeyond\.com/avatars/[^"\']+)["\']',
            html,
            re.IGNORECASE,
        )
        if alt_match:
            url = _clean_url(alt_match.group(1) or alt_match.group(2) or "")
            if url and "/55/55/" not in url:
                return url

    large = [_clean_url(u) for u in _LARGE_THUMB_RE.findall(html)]
    large = [u for u in dict.fromkeys(large) if u]
    if large:
        return large[0]

    matches = [_clean_url(u) for u in _AVATAR_RE.findall(html)]
    matches = [u for u in dict.fromkeys(matches) if u and "/skins/" not in u]
    if not matches:
        return None
    matches.sort(
        key=lambda u: (
            "/thumbnails/" in u,
            "/1000/1000/" in u,
            len(u),
        ),
        reverse=True,
    )
    return matches[0]


def extension_for(url: str, content_type: str) -> str:
    path = url.split("?", 1)[0].lower()
    for ext in (".jpg", ".jpeg", ".png", ".webp", ".gif"):
        if path.endswith(ext):
            return ".jpg" if ext == ".jpeg" else ext
    if "png" in content_type:
        return ".png"
    if "webp" in content_type:
        return ".webp"
    if "gif" in content_type:
        return ".gif"
    return ".jpg"


class DdbArtError(Exception):
    """Raised when DDB art cannot be fetched."""

    def __init__(self, message: str, status_code: int = 400):
        super().__init__(message)
        self.status_code = status_code


def fetch_monster_art_bytes(
    name: str, cookie: str = ""
) -> tuple[bytes, str, str]:
    """
    Scrape DDB for monster art.

    Returns (image_bytes, art_url, extension).
    """
    clean_name = name.strip()
    if not clean_name:
        raise DdbArtError("Monster name is required")

    slug = slugify(clean_name)
    page_url = f"https://www.dndbeyond.com/monsters/{slug}"
    status, body, _ = http_get(page_url, cookie)
    if status == 404:
        raise DdbArtError(f"D&D Beyond has no monster '{clean_name}'", 404)
    if status != 200:
        raise DdbArtError(f"D&D Beyond HTTP {status} for '{clean_name}'", 502)

    html = body.decode("utf-8", errors="replace")
    art_url = find_art_url(html, monster_name=clean_name)
    if not art_url:
        raise DdbArtError(f"No art found on D&D Beyond for '{clean_name}'", 404)

    img_status, img_body, img_ct = http_get(art_url, cookie)
    if img_status != 200 or not img_body:
        raise DdbArtError(
            f"Art download failed (HTTP {img_status}) for '{clean_name}'", 502
        )

    ext = extension_for(art_url, img_ct)
    return img_body, art_url, ext


def images_dir() -> Path:
    path = Path(MONSTER_IMAGES_DIR)
    path.mkdir(parents=True, exist_ok=True)
    return path


def preview_dir() -> Path:
    path = images_dir() / ".preview"
    path.mkdir(parents=True, exist_ok=True)
    return path


def save_preview(name: str, cookie: str = "") -> dict[str, str]:
    """Download art to images/.preview/ and return paths for the API."""
    img_body, _art_url, ext = fetch_monster_art_bytes(name, cookie)
    slug = slugify(name)
    filename = f"{slug}_{uuid.uuid4().hex[:8]}{ext}"
    dest = preview_dir() / filename
    dest.write_bytes(img_body)
    # Relative to MONSTER_IMAGES_DIR for GET /monsters/image/...
    preview_path = f".preview/{filename}"
    return {
        "name": name.strip(),
        "previewPath": preview_path,
        "preview_path": preview_path,
    }


def apply_art(
    name: str,
    preview_path: str | None = None,
    cookie: str = "",
) -> dict[str, str]:
    """
    Promote a preview (or re-fetch) to a stable images/{slug}.ext path.
    """
    slug = slugify(name)
    img_root = images_dir()

    if preview_path:
        # Only allow paths under .preview/
        normalized = preview_path.replace("\\", "/").lstrip("/")
        if not normalized.startswith(".preview/"):
            raise DdbArtError("Invalid preview path")
        src = (img_root / normalized).resolve()
        preview_root = preview_dir().resolve()
        if not str(src).startswith(str(preview_root) + "/") and src != preview_root:
            raise DdbArtError("Invalid preview path")
        if not src.is_file():
            raise DdbArtError("Preview file not found", 404)
        ext = src.suffix.lower() or ".png"
        img_body = src.read_bytes()
    else:
        img_body, _art_url, ext = fetch_monster_art_bytes(name, cookie)

    filename = f"{slug}{ext}"
    dest = img_root / filename
    dest.write_bytes(img_body)

    if preview_path:
        try:
            normalized = preview_path.replace("\\", "/").lstrip("/")
            preview_file = img_root / normalized
            if preview_file.is_file():
                preview_file.unlink()
        except OSError:
            pass

    return {"image_path": filename, "imagePath": filename, "name": name.strip()}
