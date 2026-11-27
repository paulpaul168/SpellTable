#!/usr/bin/env python3
"""
BYO offline helper: download D&D Beyond monster art into storage/monsters/images/
and patch image_path on matching local library entries.

Personal use only — same spirit as Aurora/FC5.
Admin UI can also fetch on demand via POST /monsters/art/preview|apply.

Examples:
  python scripts/fetch_ddb_monster_art.py --dry-run
  python scripts/fetch_ddb_monster_art.py --names "Goblin,Owlbear"
  python scripts/fetch_ddb_monster_art.py --names-file names.txt --cookie-file cookies.txt
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BACKEND = ROOT / "backend"
if str(BACKEND) not in sys.path:
    sys.path.insert(0, str(BACKEND))

from app.services.ddb_monster_art import (  # noqa: E402
    DdbArtError,
    apply_art,
    find_art_url,
    http_get,
    slugify,
)

DEFAULT_MONSTERS_JSON = ROOT / "storage" / "monsters" / "monsters.json"
DEFAULT_IMAGES_DIR = ROOT / "storage" / "monsters" / "images"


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
        help="Output directory for art files (unused when using app constants)",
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
        return [
            ln.strip()
            for ln in lines
            if ln.strip() and not ln.strip().startswith("#")
        ]
    return [str(m.get("name", "")).strip() for m in library if m.get("name")]


def main() -> int:
    args = parse_args()
    cookie = load_cookie(args)

    if not args.monsters_json.is_file():
        print(
            f"ERROR: monsters library not found: {args.monsters_json}",
            file=sys.stderr,
        )
        return 1

    library: list[dict] = json.loads(args.monsters_json.read_text(encoding="utf-8"))
    if not isinstance(library, list):
        print("ERROR: monsters.json must be a JSON array", file=sys.stderr)
        return 1

    names = collect_names(args, library)
    if not names:
        print("No monster names to process.")
        return 0

    by_name = {
        str(m.get("name", "")).strip().lower(): m for m in library if m.get("name")
    }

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

        if args.dry_run:
            status, body, _ = http_get(page_url, cookie)
            if status != 200:
                failed.append(f"{name}: DDB HTTP {status}")
                time.sleep(max(0.0, args.delay))
                continue
            html = body.decode("utf-8", errors="replace")
            art_url = find_art_url(html, monster_name=name)
            if not art_url:
                failed.append(f"{name}: no art URL on page")
            else:
                print(f"  dry-run art: {art_url}")
                ok += 1
            time.sleep(max(0.0, args.delay))
            continue

        try:
            result = apply_art(name, cookie=cookie)
            monster["image_path"] = result["image_path"]
            print(f"  saved {result['image_path']}")
            ok += 1
        except DdbArtError as e:
            failed.append(f"{name}: {e}")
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
