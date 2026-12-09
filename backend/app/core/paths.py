"""
Path containment helpers for filesystem-backed routes.

Every route that turns user input into a filesystem path must go through
these helpers so that ``..`` segments, absolute paths, and symlink tricks
cannot escape the intended storage root.
"""

from __future__ import annotations

import os
from pathlib import Path


def safe_resolve(root: str | Path, relative: str) -> Path:
    """Resolve ``relative`` under ``root``, rejecting traversal escapes.

    Separators are normalized, leading slashes are stripped, and the result
    is fully resolved (including symlinks and ``..``). Raises ``ValueError``
    if the resolved path is not inside ``root``.
    """
    root_path = Path(root).resolve()
    normalized = relative.replace("\\", os.sep).replace("/", os.sep).lstrip(os.sep)
    candidate = (root_path / normalized).resolve()
    if not candidate.is_relative_to(root_path):
        raise ValueError(f"Path escapes its root directory: {relative!r}")
    return candidate


def safe_basename(filename: str) -> str:
    """Return the basename of a supplied/uploaded filename.

    Strips any directory components (``..\\..\\etc\\passwd`` → ``passwd``).
    Raises ``ValueError`` for empty or dot-only names.
    """
    name = os.path.basename(filename.replace("\\", "/").strip())
    if not name or name in {".", ".."}:
        raise ValueError("Invalid filename")
    return name
