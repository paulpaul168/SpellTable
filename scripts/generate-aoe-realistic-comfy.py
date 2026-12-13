#!/usr/bin/env python3
"""
Generate realistic AoE VFX masters via ComfyUI Wan 2.1 T2V.

Usage:
  python3 scripts/generate-aoe-realistic-comfy.py --effect fireball
  python3 scripts/generate-aoe-realistic-comfy.py --all
  python3 scripts/generate-aoe-realistic-comfy.py --effect fireball --unet 14B

Requires COMFYUI_BASE_URL (default http://192.168.1.153:8188).
"""
from __future__ import annotations

import argparse
import json
import os
import random
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
COMFY_DIR = ROOT / "backend" / "comfy"
SOURCES = ROOT / "scripts" / "aoe-realistic-sources"
PROMPTS_PATH = ROOT / "scripts" / "aoe-realistic-prompts.json"
WORKFLOW_PATH = COMFY_DIR / "wan_t2v_api.json"
FIELDS_PATH = COMFY_DIR / "wan_t2v_fields.json"

DEFAULT_BASE = "http://192.168.1.153:8188"
UNET_ALIASES = {
    "1.3B": "wan2.1_t2v_1.3B_fp16.safetensors",
    "1.3b": "wan2.1_t2v_1.3B_fp16.safetensors",
    "14B": "wan2.1_t2v_14B_bf16.safetensors",
    "14b": "wan2.1_t2v_14B_bf16.safetensors",
}


def base_url() -> str:
    return os.environ.get("COMFYUI_BASE_URL", DEFAULT_BASE).strip().rstrip("/")


def timeout_sec() -> float:
    raw = os.environ.get("COMFYUI_TIMEOUT_SEC", "1800").strip()
    try:
        return max(60.0, float(raw))
    except ValueError:
        return 1800.0


def load_json(path: Path) -> dict[str, Any]:
    return json.loads(path.read_text())


def apply_fields(workflow: dict[str, Any], fields: dict[str, Any], values: dict[str, Any]) -> None:
    for key, value in values.items():
        if key not in fields or value is None:
            continue
        targets = fields[key]
        if isinstance(targets, dict):
            targets = [targets]
        for t in targets:
            node_id = str(t["node"])
            field = t["field"]
            node = workflow.get(node_id)
            if not isinstance(node, dict):
                raise KeyError(f"Missing workflow node {node_id} for field {key}")
            node.setdefault("inputs", {})[field] = value


def prompt_workflow(workflow: dict[str, Any]) -> dict[str, Any]:
    return {
        k: v
        for k, v in workflow.items()
        if isinstance(v, dict) and "class_type" in v
    }


def http_json(method: str, url: str, body: dict | None = None) -> Any:
    data = None
    headers = {}
    if body is not None:
        data = json.dumps(body).encode()
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=timeout_sec()) as resp:
        raw = resp.read()
        if not raw:
            return None
        return json.loads(raw)


def http_bytes(url: str, params: dict[str, str]) -> bytes:
    qs = urllib.parse.urlencode(params)
    with urllib.request.urlopen(f"{url}?{qs}", timeout=timeout_sec()) as resp:
        return resp.read()


def queue_and_wait(workflow: dict[str, Any]) -> dict[str, Any]:
    url = base_url()
    client_id = str(uuid.uuid4())
    payload = http_json(
        "POST",
        f"{url}/prompt",
        {"prompt": prompt_workflow(workflow), "client_id": client_id},
    )
    prompt_id = payload.get("prompt_id") if isinstance(payload, dict) else None
    if not prompt_id:
        raise RuntimeError(f"ComfyUI /prompt missing prompt_id: {payload}")
    node_errors = payload.get("node_errors") if isinstance(payload, dict) else None
    if node_errors:
        raise RuntimeError(f"ComfyUI node_errors: {node_errors}")

    print(f"queued prompt_id={prompt_id}")
    deadline = time.monotonic() + timeout_sec()
    while time.monotonic() < deadline:
        hist = http_json("GET", f"{url}/history/{prompt_id}")
        entry = hist.get(prompt_id) if isinstance(hist, dict) else None
        if isinstance(entry, dict) and entry.get("outputs"):
            return entry
        if isinstance(entry, dict):
            status = entry.get("status") or {}
            if status.get("status_str") == "error":
                raise RuntimeError(f"ComfyUI job failed: {status.get('messages')}")
            # Interrupted without outputs
            msgs = status.get("messages") or []
            if any(m[0] == "execution_interrupted" for m in msgs if isinstance(m, list)):
                raise RuntimeError("ComfyUI job was interrupted")
        time.sleep(1.0)
    raise TimeoutError(f"ComfyUI prompt {prompt_id} timed out after {timeout_sec()}s")


def first_media_ref(history_entry: dict[str, Any]) -> dict[str, str]:
    outputs = history_entry.get("outputs") or {}
    for key in ("videos", "gifs", "images"):
        for _nid, node_out in outputs.items():
            if not isinstance(node_out, dict):
                continue
            items = node_out.get(key)
            if not items:
                continue
            item = items[0]
            return {
                "filename": item["filename"],
                "subfolder": item.get("subfolder") or "",
                "type": item.get("type") or "output",
            }
    raise RuntimeError(f"ComfyUI history has no video/image outputs: {list(outputs.keys())}")


def download_media(ref: dict[str, str]) -> bytes:
    return http_bytes(f"{base_url()}/view", ref)


def resolve_unet(name: str) -> str:
    return UNET_ALIASES.get(name, name)


def effect_ids(pack: dict[str, Any]) -> list[str]:
    return sorted(pack["effects"].keys())


def generate_one(
    effect_id: str,
    *,
    pack: dict[str, Any],
    unet: str,
    length: int,
    fps: float,
    seed: int | None,
    steps: int,
    cfg: float,
) -> Path:
    effect = pack["effects"][effect_id]
    workflow = load_json(WORKFLOW_PATH)
    fields = load_json(FIELDS_PATH)
    use_seed = seed if seed is not None else random.randint(0, 2**31 - 1)
    unet_name = resolve_unet(unet)

    values = {
        "prompt": effect["prompt"],
        "negative": pack["negative"],
        "seed": use_seed,
        "width": int(effect.get("width", 720)),
        "height": int(effect.get("height", 720)),
        "length": int(length),
        "unet_name": unet_name,
        "fps": float(fps),
        "steps": int(steps),
        "cfg": float(cfg),
    }
    apply_fields(workflow, fields, values)

    print(
        f"[{effect_id}] Wan T2V {values['width']}x{values['height']} "
        f"len={length} fps={fps} seed={use_seed} unet={unet_name}"
    )
    entry = queue_and_wait(workflow)
    ref = first_media_ref(entry)
    data = download_media(ref)
    print(f"[{effect_id}] downloaded {ref['filename']} ({len(data)} bytes)")

    dest_dir = SOURCES / effect_id
    dest_dir.mkdir(parents=True, exist_ok=True)
    suffix = Path(ref["filename"]).suffix.lower() or ".mp4"
    if suffix not in {".mp4", ".webm", ".mov", ".mkv"}:
        suffix = ".mp4"
    master = dest_dir / f"master{suffix}"
    # Prefer stable master.mp4 name for the build script default.
    if suffix == ".mp4":
        master = dest_dir / "master.mp4"
    else:
        # Convert-friendly: still write as master with original suffix; build accepts --input.
        master = dest_dir / f"master{suffix}"
    master.write_bytes(data)
    # Always also keep master.mp4 path when source is already mp4.
    if master.name != "master.mp4" and suffix == ".mp4":
        (dest_dir / "master.mp4").write_bytes(data)

    meta = {
        "sourceUrl": "comfyui-wan-2.1",
        "sourceTitle": f"AI-generated Wan 2.1 T2V ({unet_name})",
        "license": "AI-generated (Wan 2.1)",
        "prompt": effect["prompt"],
        "negative": pack["negative"],
        "seed": use_seed,
        "model": unet_name,
        "width": values["width"],
        "height": values["height"],
        "length": length,
        "fps": fps,
        "fit": effect.get("fit", "ball"),
        "blendMode": effect.get("blendMode", "screen"),
        "loop": True,
    }
    if "zoom" in effect:
        meta["zoom"] = effect["zoom"]
    if "scale" in effect:
        meta["scale"] = effect["scale"]
    (dest_dir / "meta.json").write_text(json.dumps(meta, indent=2) + "\n")
    print(f"[{effect_id}] wrote {master}")
    return master


def main() -> None:
    pack = load_json(PROMPTS_PATH)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--effect", help="single effect id")
    parser.add_argument("--all", action="store_true", help="generate all effects in prompt pack")
    parser.add_argument("--unet", default="1.3B", help="1.3B, 14B, or full unet filename")
    parser.add_argument("--length", type=int, default=49, help="frame length (Wan step 4)")
    parser.add_argument("--fps", type=float, default=16.0)
    parser.add_argument("--seed", type=int, default=None)
    parser.add_argument("--steps", type=int, default=20)
    parser.add_argument("--cfg", type=float, default=5.0)
    parser.add_argument(
        "--skip-existing",
        action="store_true",
        help="skip effects that already have master.mp4",
    )
    args = parser.parse_args()

    if not args.effect and not args.all:
        parser.error("provide --effect ID or --all")

    ids = effect_ids(pack) if args.all else [args.effect]
    for eid in ids:
        if eid not in pack["effects"]:
            print(f"Unknown effect: {eid}", file=sys.stderr)
            sys.exit(1)

    try:
        http_json("GET", f"{base_url()}/system_stats")
    except Exception as e:
        print(f"ComfyUI unreachable at {base_url()}: {e}", file=sys.stderr)
        sys.exit(1)

    for eid in ids:
        master = SOURCES / eid / "master.mp4"
        if args.skip_existing and master.is_file() and master.stat().st_size > 0:
            print(f"[{eid}] skip existing {master}")
            continue
        try:
            generate_one(
                eid,
                pack=pack,
                unet=args.unet,
                length=args.length,
                fps=args.fps,
                seed=args.seed,
                steps=args.steps,
                cfg=args.cfg,
            )
        except (urllib.error.URLError, TimeoutError, RuntimeError) as e:
            print(f"[{eid}] FAILED: {e}", file=sys.stderr)
            sys.exit(1)


if __name__ == "__main__":
    main()
