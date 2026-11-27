#!/usr/bin/env python3
"""Precompute XYZ WebP tile pyramids for all maps under storage/maps."""

from __future__ import annotations

import argparse
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BACKEND = ROOT / "backend"
if str(BACKEND) not in sys.path:
    sys.path.insert(0, str(BACKEND))

from app.services import map_tiles  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Generate display tile pyramids for SpellTable maps."
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="Regenerate tiles even when the cache is newer than the source.",
    )
    parser.add_argument(
        "--prefix",
        default="",
        help="Only process maps whose relative path starts with this prefix "
        "(e.g. 'CoS/Amber Temple').",
    )
    parser.add_argument(
        "--limit",
        type=int,
        default=0,
        help="Stop after N maps (0 = no limit).",
    )
    args = parser.parse_args()

    maps = map_tiles.iter_tileable_maps()
    prefix = args.prefix.replace("\\", "/").lstrip("/")
    if prefix:
        maps = [m for m in maps if m == prefix or m.startswith(prefix.rstrip("/") + "/")]

    if args.limit > 0:
        maps = maps[: args.limit]

    if not maps:
        print("No tileable maps found.")
        return 0

    print(f"Processing {len(maps)} map(s)…")
    ok = 0
    skipped = 0
    failed = 0
    started = time.time()

    for i, rel in enumerate(maps, start=1):
        try:
            if not args.force and map_tiles.tiles_are_fresh(rel):
                skipped += 1
                print(f"[{i}/{len(maps)}] skip (fresh) {rel}")
                continue
            t0 = time.time()
            meta = map_tiles.generate_tiles_for_map(rel, force=args.force)
            dt = time.time() - t0
            ok += 1
            print(
                f"[{i}/{len(maps)}] ok {rel} "
                f"{meta['width']}x{meta['height']} z0..{meta['maxZoom']} "
                f"({dt:.1f}s)"
            )
        except Exception as e:
            failed += 1
            print(f"[{i}/{len(maps)}] FAIL {rel}: {e}", file=sys.stderr)

    elapsed = time.time() - started
    print(
        f"Done in {elapsed:.1f}s — generated={ok} skipped={skipped} failed={failed}"
    )
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
