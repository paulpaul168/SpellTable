"""
Environment-based application settings.

Secrets are read from environment variables only. There are no defaults
for security-critical values: the app refuses to start without them
(set them via your shell, a .env file, or docker-compose).
"""

from __future__ import annotations

import os

# The historic hardcoded key. Kept only so that an explicit, deliberate
# opt-in (ALLOW_INSECURE_SECRET=1) can reuse it for throwaway local runs.
_INSECURE_DEFAULT_SECRET = "your-secret-key-here-change-in-production"

_DEV_DEFAULT_CORS_ORIGINS = [
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    "http://localhost:3001",
    "http://127.0.0.1:3001",
]


def _env(name: str) -> str:
    return os.environ.get(name, "").strip()


def get_secret_key() -> str:
    """JWT signing key from the SECRET_KEY environment variable.

    Raises RuntimeError when unset, unless ALLOW_INSECURE_SECRET=1 is
    explicitly set (local development opt-in to the known default key).
    """
    key = _env("SECRET_KEY")
    if key:
        if key == _INSECURE_DEFAULT_SECRET:
            raise RuntimeError(
                "SECRET_KEY is set to the known insecure default value. "
                'Generate a real key, e.g.: python -c "import secrets; print(secrets.token_hex(32))"'
            )
        return key

    if _env("ALLOW_INSECURE_SECRET").lower() in {"1", "true", "yes"}:
        # Explicit local-development opt-in; anyone can forge tokens with
        # this publicly known key. Never use outside a local machine.
        return _INSECURE_DEFAULT_SECRET

    raise RuntimeError(
        "SECRET_KEY is not set. Generate one with: "
        'python -c "import secrets; print(secrets.token_hex(32))" '
        "and set it in your environment (or in .env / docker-compose). "
        "For throwaway local development you may opt in with ALLOW_INSECURE_SECRET=1."
    )


def get_cors_origins() -> list[str]:
    """Allowed CORS origins from CORS_ORIGINS (comma-separated).

    Defaults to the local frontend dev server. Production is normally
    same-origin behind a reverse proxy, so CORS is not required there.
    """
    raw = _env("CORS_ORIGINS")
    if not raw:
        return list(_DEV_DEFAULT_CORS_ORIGINS)
    origins = [origin.strip() for origin in raw.split(",") if origin.strip()]
    return origins or list(_DEV_DEFAULT_CORS_ORIGINS)


SECRET_KEY = get_secret_key()
