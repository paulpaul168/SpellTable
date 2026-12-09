"""
This module provides services related to monster management in the game.

Library CRUD lives in ``MonsterService``; catalog resolution, display-name
healing, and monster art files live in the module-level helpers so
``app/routes/monsters.py`` stays thin. Domain errors are raised as
exceptions; the routes map them to status codes
(``MonsterValidationError`` -> 400, ``MonsterNotFoundError`` -> 404).
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import threading
import uuid
from pathlib import Path
from typing import Any

from ..core.constants import MONSTER_IMAGES_DIR, MONSTERS_DIR
from ..models.monster import Monster
from .aurora_monster_catalog import AuroraCreatureSummary, AuroraMonsterCatalogService
from .fc5_monster_catalog import Fc5CreatureSummary, Fc5MonsterCatalogService

_SEED_MONSTERS = Path(__file__).resolve().parents[2] / "seed" / "monsters.json"

AURORA_PREFIX = "aurora:"
FC5_PREFIX = "fc5:"

SUPPORTED_IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp", ".gif"}

_SAFE_IMAGE_NAME = re.compile(r"[^a-zA-Z0-9._-]+")


class MonsterValidationError(ValueError):
    """Invalid monster name or image path."""


class MonsterNotFoundError(LookupError):
    """A library monster, catalog creature, or image does not exist."""


class MonsterService:
    _instance = None
    _lock = threading.Lock()

    MONSTER_FILE_PATH: str = f"{MONSTERS_DIR}/monsters.json"

    def __new__(cls):
        """Singleton pattern to ensure only one instance of MonsterService exists."""
        if cls._instance is None:
            with cls._lock:
                # Another thread could have created the instance before we acquired the lock. So check that the
                # instance is still nonexistent.
                if not cls._instance:
                    cls._instance = super().__new__(cls)
        return cls._instance

    def __init__(self):
        if getattr(self, "_initialized", False):
            return
        # When loading the file content (monsters) from the disk a cache mechanism is used to avoid unmarshalling the JSON
        # content every time a monster is requested. The cache is invalidated when the file changes. Despite the binary
        # content of a file being read every time when a monster is requested for hash calculation, this is still more
        # efficient than reading the file content and unmarshalling the JSON every time as JSON unmarshalling is quite
        # expensive in terms of performance and the majority of the time there are no changes to the file.
        self.monster_file_hash: str = ""
        self.monster_cache: list[Monster] | None = None
        self._initialized = True

    def _ensure_library_file(self) -> None:
        """Create storage library from tracked seed on first use."""
        path = Path(self.MONSTER_FILE_PATH)
        if path.is_file():
            return
        path.parent.mkdir(parents=True, exist_ok=True)
        if _SEED_MONSTERS.is_file():
            shutil.copy2(_SEED_MONSTERS, path)
        else:
            path.write_text("[]", encoding="utf-8")

    def load_monsters(self) -> list[Monster]:
        """Load all monsters."""
        return self.__load_monsters_from_file()

    def load_monster(self, monster_name: str) -> Monster | None:
        """Load a monster by name. Returns None if the monster does not exist."""
        monsters = self.__load_monsters_from_file()
        for monster in monsters:
            if monster.name == monster_name:
                return monster
        return None

    def create_monster(self, monster: Monster) -> bool:
        """Create a new monster. Returns True if the monster was created, False if a monster with the same name already exists."""
        monsters = self.__load_monsters_from_file()
        if any(m.name == monster.name for m in monsters):
            return False
        monsters.append(monster)
        self.__save_monsters_to_file(monsters)
        return True

    def update_monster(self, monster_name: str, monster: Monster) -> bool:
        """Update an existing monster. Returns True if the monster was updated, False if the monster does not exist."""
        monsters = self.__load_monsters_from_file()
        for i, m in enumerate(monsters):
            if m.name == monster_name:
                monsters[i] = monster
                self.__save_monsters_to_file(monsters)
                return True
        return False

    def delete_monster(self, monster_name: str) -> bool:
        """Delete a monster by name. Returns True if a monster was deleted, False otherwise."""
        monsters = self.__load_monsters_from_file()
        initial_count = len(monsters)
        monsters = [monster for monster in monsters if monster.name != monster_name]
        self.__save_monsters_to_file(monsters)
        return len(monsters) < initial_count

    def __load_monsters_from_file(self, ignore_cache=False) -> list[Monster]:
        self._ensure_library_file()
        if not ignore_cache:
            current_hash = self.__calculate_file_hash(self.MONSTER_FILE_PATH)
            if (
                self.monster_file_hash == current_hash
                and self.monster_cache is not None
            ):
                return self.monster_cache
            self.monster_file_hash = current_hash

        with open(file=self.MONSTER_FILE_PATH, encoding="utf-8") as file:
            data = json.load(file)

        self.monster_cache = [Monster(**monster_dict) for monster_dict in data]
        return self.monster_cache

    def __save_monsters_to_file(self, monsters: list[Monster]) -> None:
        self._ensure_library_file()
        self.monster_file_hash = ""
        with open(file=self.MONSTER_FILE_PATH, mode="w", encoding="utf-8") as file:
            json.dump([monster.model_dump() for monster in monsters], file, indent=2)

    def __calculate_file_hash(self, file_path: str, algorithm="sha256") -> str:
        hash_function = hashlib.new(algorithm)
        with open(file_path, "rb") as file:
            while chunk := file.read(8192):
                hash_function.update(chunk)
        return hash_function.hexdigest()


# ---------------------------------------------------------------------------
# Catalog resolution, display-name healing, and monster art
# ---------------------------------------------------------------------------


def slugify_filename(name: str) -> str:
    """Filesystem-safe stem for uploaded monster art."""
    base = _SAFE_IMAGE_NAME.sub("-", name.strip().lower()).strip("-")
    return base or "monster"


def resolve_monster_image_path(relative: str) -> Path:
    """Resolve a relative image path under MONSTER_IMAGES_DIR; reject traversal."""
    root = Path(MONSTER_IMAGES_DIR).resolve()
    candidate = (root / relative).resolve()
    if not str(candidate).startswith(str(root) + os.sep) and candidate != root:
        raise MonsterValidationError("Invalid image path")
    return candidate


def resolve_catalog_by_display_name(name: str) -> dict[str, Any] | None:
    """Heal bare display names (e.g. after link stored 'Fire Giant' instead of fc5:…)."""
    needle = name.strip()
    if not needle:
        return None

    fc5 = Fc5MonsterCatalogService()
    if fc5.is_available():
        slug = Fc5MonsterCatalogService._slugify(needle)
        monster = fc5.get_creature_monster(slug)
        if monster is not None:
            return monster
        for entry in fc5.list_creatures(needle, limit=80) or []:
            if entry.name.lower() == needle.lower():
                return fc5.get_creature_monster(entry.id)

    aurora = AuroraMonsterCatalogService()
    if aurora.is_available():
        for entry in aurora.list_creatures(needle) or []:
            if entry.name.lower() == needle.lower():
                return aurora.get_creature_monster(entry.id)

    return None


def serialize_aurora_entry(entry: AuroraCreatureSummary) -> dict[str, Any]:
    """Library-picker shape for an Aurora catalog entry."""
    return {
        "id": entry.id,
        "name": entry.name,
        "source": entry.source,
        "size": entry.size,
        "challenge": entry.challenge,
        "ac": entry.ac,
        "hp_average": entry.hp_average,
        "creature_type": entry.creature_type,
        "monsterName": f"{AURORA_PREFIX}{entry.id}",
    }


def serialize_fc5_entry(entry: Fc5CreatureSummary) -> dict[str, Any]:
    """Library-picker shape for an FC5 catalog entry."""
    return {
        "id": entry.id,
        "name": entry.name,
        "source": entry.source,
        "size": entry.size,
        "challenge": entry.challenge,
        "ac": entry.ac,
        "hp_average": entry.hp_average,
        "creature_type": entry.creature_type,
        "monsterName": f"{FC5_PREFIX}{entry.id}",
    }


def resolve_monster(name: str) -> Monster | dict[str, Any]:
    """Resolve a prefixed catalog id, a library monster, or a healed display name."""
    if name.startswith(AURORA_PREFIX):
        creature_id = name[len(AURORA_PREFIX) :]
        monster = AuroraMonsterCatalogService().get_creature_monster(creature_id)
        if monster is None:
            raise MonsterNotFoundError(f"Aurora creature '{creature_id}' not found")
        return monster

    if name.startswith(FC5_PREFIX):
        creature_id = name[len(FC5_PREFIX) :]
        monster = Fc5MonsterCatalogService().get_creature_monster(creature_id)
        if monster is None:
            raise MonsterNotFoundError(f"FC5 creature '{creature_id}' not found")
        return monster

    service = MonsterService()
    monster = service.load_monster(name)
    if monster is not None:
        return monster

    catalog = resolve_catalog_by_display_name(name)
    if catalog is not None:
        return catalog

    raise MonsterNotFoundError(f"Monster '{name}' not found")


def save_monster_image(
    monster_name: str, original_filename: str | None, content: bytes
) -> dict[str, str]:
    """Upload art for a local library monster and set image_path."""
    service = MonsterService()
    monster = service.load_monster(monster_name)
    if monster is None:
        raise MonsterNotFoundError(f"Monster '{monster_name}' not found")

    original = original_filename or "art.jpg"
    ext = Path(original).suffix.lower() or ".jpg"
    if ext not in SUPPORTED_IMAGE_EXTENSIONS:
        raise MonsterValidationError("Unsupported image type")

    images_dir = Path(MONSTER_IMAGES_DIR)
    images_dir.mkdir(parents=True, exist_ok=True)

    if monster.image_path:
        old = resolve_monster_image_path(monster.image_path)
        if old.is_file():
            old.unlink()

    filename = f"{slugify_filename(monster_name)}_{uuid.uuid4().hex[:8]}{ext}"
    dest = images_dir / filename
    dest.write_bytes(content)

    updated = monster.model_copy(update={"image_path": filename})
    service.update_monster(monster_name, updated)
    return {
        "message": "Image uploaded successfully",
        "image_path": filename,
    }


def remove_monster_image(monster_name: str) -> dict[str, str]:
    """Remove art from a local library monster."""
    service = MonsterService()
    monster = service.load_monster(monster_name)
    if monster is None:
        raise MonsterNotFoundError(f"Monster '{monster_name}' not found")
    if monster.image_path:
        path = resolve_monster_image_path(monster.image_path)
        if path.is_file():
            path.unlink()
    updated = monster.model_copy(update={"image_path": None})
    service.update_monster(monster_name, updated)
    return {"message": "Image deleted successfully"}


def attach_art_to_library(monster_name: str, image_path: str) -> None:
    """Point a library monster's image_path at stable art (used by /art/apply)."""
    name = monster_name.strip()
    service = MonsterService()
    monster = service.load_monster(name)
    if monster is not None:
        updated = monster.model_copy(update={"image_path": image_path})
        service.update_monster(name, updated)
