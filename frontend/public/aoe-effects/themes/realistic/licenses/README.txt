Realistic AoE loops ship as loop.webm + meta.json per effect.

Generated with ComfyUI Wan 2.1 text-to-video (LAN host), then encoded to VP9 with alpha
via scripts/build-aoe-effects-realistic.py (black colorkey when the master has no alpha).

Regenerate masters:
  python3 scripts/generate-aoe-realistic-comfy.py --effect <id>
  python3 scripts/build-aoe-effects-realistic.py --effect <id>

Or batch:
  python3 scripts/generate-aoe-realistic-comfy.py --all
  python3 scripts/build-aoe-effects-realistic.py --all

See CREDITS.md, scripts/aoe-realistic-prompts.json, and scripts/aoe-realistic-sources/*/meta.json.
