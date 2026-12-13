#!/usr/bin/env python3
"""
Transcode sourced MP4/MOV clips into realistic AoE theme WebM loops.

Usage:
  python3 scripts/build-aoe-effects-realistic.py --effect fireball
  python3 scripts/build-aoe-effects-realistic.py --all
  python3 scripts/build-aoe-effects-realistic.py --effect fireball --input /tmp/fireball.mp4

Expects meta sidecar fields in EFFECT_DEFAULTS or existing meta.json in sources/.
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "frontend" / "public" / "aoe-effects" / "themes" / "realistic"
SOURCES = ROOT / "scripts" / "aoe-realistic-sources"
PROMPTS_PATH = ROOT / "scripts" / "aoe-realistic-prompts.json"

# effect_id -> default meta (merged with per-effect meta.json in source folder if present)
EFFECT_DEFAULTS: dict[str, dict] = {
    "burning-hands": {"fit": "cone", "blendMode": "screen", "scale": 1.4, "loop": True},
    "call-lightning": {"fit": "ball", "blendMode": "screen", "zoom": 2.2, "loop": True},
    "cloudkill": {"fit": "ball", "blendMode": "screen", "zoom": 1.6, "loop": True},
    "cone-of-cold": {"fit": "cone", "blendMode": "screen", "scale": 1.0, "loop": True},
    "darkness": {"fit": "ball", "blendMode": "multiply", "zoom": 1.4, "loop": True},
    "fireball": {"fit": "ball", "blendMode": "screen", "zoom": 2.4, "loop": True},
    "fog-cloud": {"fit": "ball", "blendMode": "screen", "zoom": 1.6, "loop": True},
    "lightning-bolt": {"fit": "line-fill", "blendMode": "screen", "loop": True},
    "meteor-swarm": {"fit": "ball", "blendMode": "screen", "zoom": 1.4, "loop": True},
    "spirit-guardians": {"fit": "ball", "blendMode": "screen", "zoom": 1.8, "loop": True},
    "spirit-guardians-necrotic": {
        "fit": "ball",
        "blendMode": "screen",
        "zoom": 1.8,
        "loop": True,
    },
    "spirit-guardians-radiant": {
        "fit": "ball",
        "blendMode": "screen",
        "zoom": 1.8,
        "loop": True,
    },
    "wall-of-fire": {"fit": "line-fill", "blendMode": "screen", "loop": True},
    "hypnotic-pattern": {"fit": "stretch", "blendMode": "screen", "zoom": 1.2, "loop": True},
    "grease": {"fit": "stretch", "blendMode": "screen", "zoom": 1.2, "loop": True},
    "dawn": {"fit": "ball", "blendMode": "screen", "zoom": 1.5, "loop": True},
    "entangle": {"fit": "stretch", "blendMode": "screen", "zoom": 1.2, "loop": True},
    "black-tentacles": {"fit": "stretch", "blendMode": "screen", "zoom": 1.2, "loop": True},
    "arms-of-hadar": {"fit": "ball", "blendMode": "screen", "zoom": 1.5, "loop": True},
    "destructive-wave": {"fit": "ball", "blendMode": "screen", "zoom": 1.5, "loop": True},
    "fear": {"fit": "cone", "blendMode": "screen", "scale": 1.2, "loop": True},
}


def run(cmd: list[str]) -> None:
    print("+", " ".join(cmd))
    subprocess.run(cmd, check=True)


def probe_has_alpha(path: Path) -> bool:
    """Return True if ffprobe reports an alpha-capable pixel format or alpha_mode tag."""
    try:
        out = subprocess.check_output(
            [
                "ffprobe",
                "-v",
                "error",
                "-show_entries",
                "stream=pix_fmt:stream_tags=alpha_mode:format_tags=ALPHA_MODE",
                "-of",
                "json",
                str(path),
            ],
            text=True,
        )
    except (subprocess.CalledProcessError, FileNotFoundError):
        return False
    data = json.loads(out)
    for stream in data.get("streams") or []:
        pix = (stream.get("pix_fmt") or "").lower()
        if "a" in pix and pix not in {"yuv420p", "yuv422p", "yuv444p", "yuvj420p"}:
            # e.g. yuva420p, rgba, gbrap
            if "yuva" in pix or pix.endswith("a") or "rgba" in pix or "gbra" in pix:
                return True
        tags = stream.get("tags") or {}
        if str(tags.get("alpha_mode", "")).strip() in {"1", "true", "yes"}:
            return True
    fmt_tags = (data.get("format") or {}).get("tags") or {}
    if str(fmt_tags.get("ALPHA_MODE", "")).strip() in {"1", "true", "yes"}:
        return True
    return False


def find_input(effect_id: str, explicit: Path | None) -> Path:
    if explicit is not None:
        return explicit
    base = SOURCES / effect_id
    for name in ("master.mp4", "master.webm", "master.mov", "master.mkv"):
        candidate = base / name
        if candidate.is_file():
            return candidate
    raise FileNotFoundError(f"Missing input under {base}/master.*")


def transcode(
    input_path: Path,
    dest_dir: Path,
    *,
    effect_id: str,
    trim_sec: float,
    max_width: int,
    fps: int,
    crf: int,
) -> None:
    dest_dir.mkdir(parents=True, exist_ok=True)
    webm = dest_dir / "loop.webm"
    tmp = dest_dir / "_tmp.mp4"

    run(
        [
            "ffmpeg",
            "-y",
            "-i",
            str(input_path),
            "-t",
            str(trim_sec),
            "-vf",
            f"scale='min({max_width},iw)':-2,fps={fps}",
            "-an",
            str(tmp),
        ]
    )

    has_alpha = probe_has_alpha(input_path) or probe_has_alpha(tmp)
    if has_alpha:
        vf = "format=yuva420p"
        print("source has alpha — encoding without colorkey")
    elif effect_id == "darkness":
        # Keep mid/dark purple fill opaque; circle clip + multiply handles map darkening.
        # Aggressive black colorkey previously punched the whole disk transparent.
        vf = "format=yuva420p"
        print("darkness — encode opaque (no colorkey)")
    else:
        vf = "colorkey=0x000000:0.35:0.1,format=yuva420p"
        print("no source alpha — applying black colorkey")

    run(
        [
            "ffmpeg",
            "-y",
            "-i",
            str(tmp),
            "-vf",
            vf,
            "-c:v",
            "libvpx-vp9",
            "-b:v",
            "0",
            "-crf",
            str(crf),
            "-row-mt",
            "1",
            "-an",
            "-auto-alt-ref",
            "0",
            str(webm),
        ]
    )
    tmp.unlink(missing_ok=True)


def build_one(
    effect_id: str,
    *,
    input_path: Path | None,
    trim_sec: float,
    max_width: int,
    fps: int,
    crf: int,
) -> None:
    src = find_input(effect_id, input_path)
    dest = OUT / effect_id
    transcode(
        src,
        dest,
        effect_id=effect_id,
        trim_sec=trim_sec,
        max_width=max_width,
        fps=fps,
        crf=crf,
    )

    meta: dict = dict(EFFECT_DEFAULTS.get(effect_id, {"fit": "ball", "loop": True}))
    meta_path = SOURCES / effect_id / "meta.json"
    if meta_path.is_file():
        sourced = json.loads(meta_path.read_text())
        # Drop generation-only keys from public meta
        for key in (
            "prompt",
            "negative",
            "seed",
            "model",
            "width",
            "height",
            "length",
            "fps",
        ):
            sourced.pop(key, None)
        meta.update(sourced)
    meta["media"] = "loop.webm"
    meta.setdefault("loop", True)
    (dest / "meta.json").write_text(json.dumps(meta, indent=2) + "\n")
    print(f"Wrote {dest}")


def known_effects() -> list[str]:
    ids = set(EFFECT_DEFAULTS)
    if PROMPTS_PATH.is_file():
        pack = json.loads(PROMPTS_PATH.read_text())
        ids.update((pack.get("effects") or {}).keys())
    # Also any folder with a master under sources
    if SOURCES.is_dir():
        for p in SOURCES.iterdir():
            if p.is_dir() and any(
                (p / n).is_file()
                for n in ("master.mp4", "master.webm", "master.mov", "master.mkv")
            ):
                ids.add(p.name)
    return sorted(ids)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--effect", help="effect id folder name")
    parser.add_argument("--all", action="store_true", help="build all known effects with masters")
    parser.add_argument("--input", type=Path, help="source video; default sources/<effect>/master.*")
    parser.add_argument("--trim", type=float, default=3.0)
    parser.add_argument("--max-width", type=int, default=1280)
    parser.add_argument("--fps", type=int, default=24)
    parser.add_argument("--crf", type=int, default=28)
    args = parser.parse_args()

    if not args.effect and not args.all:
        parser.error("provide --effect ID or --all")
    if args.input and args.all:
        parser.error("--input cannot be used with --all")

    if args.all:
        effects = []
        for eid in known_effects():
            try:
                find_input(eid, None)
            except FileNotFoundError:
                continue
            effects.append(eid)
        if not effects:
            print("No master videos found under scripts/aoe-realistic-sources/", file=sys.stderr)
            sys.exit(1)
    else:
        effects = [args.effect]

    for eid in effects:
        build_one(
            eid,
            input_path=args.input if not args.all else None,
            trim_sec=args.trim,
            max_width=args.max_width,
            fps=args.fps,
            crf=args.crf,
        )


if __name__ == "__main__":
    main()
