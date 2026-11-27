# AI battle maps via ComfyUI

SpellTable can generate and edit battle maps using **ComfyUI on a machine on your LAN** (for example an NVIDIA DGX Spark). ChatGPT Plus cannot be used as an API; local ComfyUI is the supported path.

See [backend/comfy/README.md](../backend/comfy/README.md) for workflow export, field maps, and environment variables.

## Admin features

1. **Generate** — Map Library → Generate map (prompt editor, presets, regenerate). Saves into the map library and builds tiles.
2. **AI edit / inpaint** — On the play area, draw a polygon (or run a full-map edit), enter a prompt (e.g. “add a tree”). Result is an **admin-only draft**.
3. **Accept / Discard** — Players keep seeing the old map until you **Accept (show to players)**. Discard drops the draft.

## Security

- All ComfyUI traffic goes through the SpellTable backend (admin auth).
- Draft preview URLs require an admin token; viewers never receive draft ids.
