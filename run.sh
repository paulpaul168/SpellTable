#!/bin/bash

ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"

# BYO Aurora spell catalog for local demo (gitignored; copy from Character Builder)
export AURORA_ELEMENTS_ROOT="${AURORA_ELEMENTS_ROOT:-$ROOT_DIR/storage/data/aurora-elements}"
if [ ! -d "$AURORA_ELEMENTS_ROOT" ]; then
  echo "Warning: AURORA_ELEMENTS_ROOT not found at $AURORA_ELEMENTS_ROOT (spell catalog disabled)"
fi

# BYO Fight Club 5e XML bestiary (gitignored; personal download under storage/data/fc5)
export FC5_ROOT="${FC5_ROOT:-$ROOT_DIR/storage/data/fc5}"
if [ ! -d "$FC5_ROOT" ]; then
  echo "Warning: FC5_ROOT not found at $FC5_ROOT (FC5 monster catalog disabled)"
fi

# ComfyUI on LAN (DGX Spark) for AI map generate / inpaint
export COMFYUI_BASE_URL="${COMFYUI_BASE_URL:-http://192.168.1.153:8188}"

# JWT signing key: backend refuses to start without it. Prefer an existing
# env var, else reuse SECRET_KEY from gitignored .env, else generate one and
# persist it so local restarts do not invalidate login tokens.
ENV_FILE="$ROOT_DIR/.env"
if [ -z "$SECRET_KEY" ] && [ -f "$ENV_FILE" ]; then
  SECRET_KEY="$(grep -E '^SECRET_KEY=' "$ENV_FILE" | head -n1 | cut -d= -f2- | tr -d '\r' | sed 's/^["'\'']//;s/["'\'']$//')"
  export SECRET_KEY
fi
if [ -z "$SECRET_KEY" ]; then
  SECRET_KEY="$(openssl rand -hex 32 2>/dev/null || python3 -c 'import secrets; print(secrets.token_hex(32))')"
  export SECRET_KEY
  if [ -f "$ENV_FILE" ] && grep -qE '^SECRET_KEY=' "$ENV_FILE"; then
    tmp="$(mktemp)"
    sed "s|^SECRET_KEY=.*|SECRET_KEY=$SECRET_KEY|" "$ENV_FILE" > "$tmp" && mv "$tmp" "$ENV_FILE"
  elif [ -f "$ENV_FILE" ]; then
    printf '\nSECRET_KEY=%s\n' "$SECRET_KEY" >> "$ENV_FILE"
  else
    printf 'SECRET_KEY=%s\n' "$SECRET_KEY" > "$ENV_FILE"
  fi
  echo "Wrote SECRET_KEY to $ENV_FILE (gitignored; stable across restarts)"
fi

# Start the backend server
cd "$ROOT_DIR/backend"
uv sync --no-dev
uv run uvicorn main:app --reload --host 0.0.0.0 --port 8010 &
BACKEND_PID=$!

# Start the frontend server
cd "$ROOT_DIR/frontend"
pnpm install
pnpm exec next dev -H 0.0.0.0 &
FRONTEND_PID=$!

# Handle cleanup
trap "kill $BACKEND_PID $FRONTEND_PID; exit" INT TERM
wait 