#!/usr/bin/env python3
"""
BYO offline helper: download D&D Beyond monster art into storage/monsters/images/
and patch image_path on matching local library entries.

Personal use only — same spirit as Aurora/FC5. SpellTable never scrapes DDB at runtime.
Requires network access; optional Cookie header for gated pages.

Examples:
  python scripts/fetch_ddb_monster_art.py --dry-run
  python scripts/fetch_ddb_monster_art.py --names "Goblin,Owlbear"
  python scripts/fetch_ddb_monster_art.py --names-file names.txt --cookie-file cookies.txt
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_MONSTERS_JSON = ROOT / "storage" / "monsters" / "monsters.json"
DEFAULT_IMAGES_DIR = ROOT / "storage" / "monsters" / "images"

USER_AGENT = (
    "SpellTable-ddb-art-fetch/1.0 (+personal offline BYO; not a product scraper)"
)

_SLUG_RE = re.compile(r"[^a-z0-9]+")
# Primary portrait on monster pages: <img ... class="monster-image" />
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


def parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser(
        description="Fetch D&D Beyond monster art into the local SpellTable library."
    )
    p.add_argument(
        "--monsters-json",
        type=Path,
        default=DEFAULT_MONSTERS_JSON,
        help="Path to local monsters.json (default: storage/monsters/monsters.json)",
    )
    p.add_argument(
        "--images-dir",
        type=Path,
        default=DEFAULT_IMAGES_DIR,
        help="Output directory for art files",
    )
    p.add_argument(
        "--names",
        default="",
        help="Comma-separated monster names (overrides library scan when set)",
    )
    p.add_argument(
        "--names-file",
        type=Path,
        help="Text file with one monster name per line",
    )
    p.add_argument(
        "--force",
        action="store_true",
        help="Re-download even when image_path is already set",
    )
    p.add_argument(
        "--dry-run",
        action="store_true",
        help="Resolve and report without writing files or JSON",
    )
    p.add_argument(
        "--delay",
        type=float,
        default=1.0,
        help="Seconds between DDB requests (default 1.0)",
    )
    p.add_argument(
        "--cookie",
        default="",
        help="Cookie header value for authenticated DDB pages",
    )
    p.add_argument(
        "--cookie-file",
        type=Path,
        help="File containing a Cookie header value",
    )
    return p.parse_args()


def load_cookie(args: argparse.Namespace) -> str:
    if args.cookie.strip():
        return args.cookie.strip()
    if args.cookie_file:
        return args.cookie_file.read_text(encoding="utf-8").strip()
    return ""


def collect_names(args: argparse.Namespace, library: list[dict]) -> list[str]:
    if args.names.strip():
        return [n.strip() for n in args.names.split(",") if n.strip()]
    if args.names_file:
        lines = args.names_file.read_text(encoding="utf-8").splitlines()
        return [ln.strip() for ln in lines if ln.strip() and not ln.strip().startswith("#")]
    return [str(m.get("name", "")).strip() for m in library if m.get("name")]


def http_get(url: str, cookie: str) -> tuple[int, bytes, str]:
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
    """
    Prefer the page's monster portrait — never sitewide og:image marketing art.
    """
    for match in _MONSTER_IMAGE_RE.finditer(html):
        url = _clean_url(match.group(1) or match.group(2) or "")
        if url:
            return url

    # Prefer alt-matched large portrait when the monster name is known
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
    # Prefer thumbnail portraits over tiny related-content avatars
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


def main() -> int:
    args = parse_args()
    cookie = load_cookie(args)

    if not args.monsters_json.is_file():
        print(f"ERROR: monsters library not found: {args.monsters_json}", file=sys.stderr)
        return 1

    library: list[dict] = json.loads(args.monsters_json.read_text(encoding="utf-8"))
    if not isinstance(library, list):
        print("ERROR: monsters.json must be a JSON array", file=sys.stderr)
        return 1

    names = collect_names(args, library)
    if not names:
        print("No monster names to process.")
        return 0

    by_name = {str(m.get("name", "")).strip().lower(): m for m in library if m.get("name")}
    args.images_dir.mkdir(parents=True, exist_ok=True)

    ok = 0
    skipped: list[str] = []
    failed: list[str] = []

    for i, name in enumerate(names):
        key = name.lower()
        monster = by_name.get(key)
        if monster is None:
            failed.append(f"{name}: not in local library")
            continue
        if monster.get("image_path") and not args.force:
            skipped.append(f"{name}: already has image_path (use --force)")
            continue

        slug = slugify(name)
        page_url = f"https://www.dndbeyond.com/monsters/{slug}"
        print(f"[{i + 1}/{len(names)}] {name} → {page_url}")

        status, body, _ = http_get(page_url, cookie)
        if status == 404:
            failed.append(f"{name}: DDB 404 ({slug})")
            time.sleep(max(0.0, args.delay))
            continue
        if status != 200:
            failed.append(f"{name}: DDB HTTP {status}")
            time.sleep(max(0.0, args.delay))
            continue

        html = body.decode("utf-8", errors="replace")
        art_url = find_art_url(html, monster_name=name)
        if not art_url:
            failed.append(f"{name}: no art URL on page")
            time.sleep(max(0.0, args.delay))
            continue

        if args.dry_run:
            print(f"  dry-run art: {art_url}")
            ok += 1
            time.sleep(max(0.0, args.delay))
            continue

        img_status, img_body, img_ct = http_get(art_url, cookie)
        if img_status != 200 or not img_body:
            failed.append(f"{name}: art download HTTP {img_status}")
            time.sleep(max(0.0, args.delay))
            continue

        ext = extension_for(art_url, img_ct)
        filename = f"{slug}{ext}"
        dest = args.images_dir / filename
        dest.write_bytes(img_body)
        monster["image_path"] = filename
        print(f"  saved {dest.relative_to(ROOT)} ({len(img_body)} bytes)")
        ok += 1
        time.sleep(max(0.0, args.delay))

    if not args.dry_run and ok:
        args.monsters_json.write_text(
            json.dumps(library, indent=2) + "\n", encoding="utf-8"
        )
        print(f"Updated {args.monsters_json}")

    print(f"\nDone: {ok} ok, {len(skipped)} skipped, {len(failed)} failed")
    if skipped:
        print("Skipped:")
        for line in skipped:
            print(f"  - {line}")
    if failed:
        print("Failed:")
        for line in failed:
            print(f"  - {line}")
    return 0 if not failed else 2


if __name__ == "__main__":
    raise SystemExit(main())
