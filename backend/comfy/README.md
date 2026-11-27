# ComfyUI workflows for SpellTable (Flux.1 Dev)

These API workflows target the models on the DGX Spark:

| Role | File |
|------|------|
| UNET | `flux1-dev.safetensors` |
| CLIP | `clip_l.safetensors` + `t5xxl_fp16.safetensors` |
| VAE | `ae.safetensors` |

Wan 2.1 models on the box are **video** models — battlemaps use Flux.

## Env

```bash
export COMFYUI_BASE_URL=http://192.168.1.153:8188
```

(`run.sh` already defaults to this.)

## Files

| File | Purpose |
|------|---------|
| [`generate_api.json`](generate_api.json) | Text2img (Map Library → Generate) |
| [`generate_fields.json`](generate_fields.json) | Prompt / negative / seed / size node map |
| [`inpaint_api.json`](inpaint_api.json) | Region / full-map edit |
| [`inpaint_fields.json`](inpaint_fields.json) | Prompt / mask / image node map |

## First-run tip

Flux weights are large — the first generate after ComfyUI start can take a few minutes to load into VRAM. Later runs are much faster. Raise timeout if needed:

```bash
export COMFYUI_TIMEOUT_SEC=600
```

## Optional: battlemap LoRA

If you download a top-down / battlemap LoRA later, add an `LoraLoader` node in ComfyUI, re-export **Save (API Format)**, and update the JSON + field maps.

## Validate from the Spark host

Open `http://192.168.1.153:8188`, load a similar Flux graph once in the UI to confirm models load, then use SpellTable’s Generate / AI inpaint buttons.
