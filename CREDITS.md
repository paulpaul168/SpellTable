# Third-party assets

## AoE spell effects

Assets live under `frontend/public/aoe-effects/themes/` (`pixel` and `realistic`). Theme selection is per-scene via `gridSettings.aoeEffectTheme` (`pixel`, `realistic`, or `none` for solid shapes without animations).

### Pixel theme (CC0 / public domain)

Animated AoE sprites under `frontend/public/aoe-effects/themes/pixel/` are derived from:

- **Pixel Art Spells** by DevWizard — [OpenGameArt](https://opengameart.org/content/pixel-art-spells) (CC0)
- **Free Pixel Effects Pack** by CodeManu — [OpenGameArt](https://opengameart.org/content/free-pixel-effects-pack) (public domain)
- **Kenney Smoke Particles** — [kenney.nl](https://kenney.nl/assets/smoke-particles) / [OpenGameArt mirror](https://opengameart.org/content/smoke-particle-assets) (CC0)

Rebuild or refresh assets with:

```bash
# Download sources into .tmp-aoe-downloads/ (see scripts/build-aoe-effects.py), then:
python3 scripts/build-aoe-effects.py
```

Spirit Guardian variants (necrotic / radiant) reuse the phantom orbit effect with CSS tint filters.

Optional **RagnaPixel Particle FX** free demo (CC-BY 4.0, credit Raphael Hatencia) was not bundled automatically; itch.io requires a browser download. CC0 smoke/tint alternatives are used for fog and cloudkill.

### Realistic theme (video loops)

All 13 palette effects ship as WebM VP9 (+ alpha) under `frontend/public/aoe-effects/themes/realistic/`. Masters are generated with **Wan 2.1 T2V** on the LAN ComfyUI host (`backend/comfy/wan_t2v_api.json`), then chromakeyed/encoded by the build script. Each effect’s `meta.json` records provenance.

| Effect | Source | License |
|--------|--------|---------|
| all realistic `effectId`s | ComfyUI Wan 2.1 T2V (`wan2.1_t2v_1.3B_fp16`) | AI-generated (Wan 2.1) |

Prompts: `scripts/aoe-realistic-prompts.json`. Generate / rebuild:

```bash
python3 scripts/generate-aoe-realistic-comfy.py --effect fireball
# or: python3 scripts/generate-aoe-realistic-comfy.py --all
python3 scripts/build-aoe-effects-realistic.py --all
```

See `scripts/aoe-realistic-sources/*/meta.json` and `backend/comfy/README.md`.
