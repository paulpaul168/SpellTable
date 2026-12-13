"""Scene library and live-scene persistence (scene_service)."""

import asyncio
import json
from pathlib import Path

import pytest
from pydantic import ValidationError

from app.core.constants import SCENES_DIR
from app.models.scenes import SceneData
from app.services import scene_service
from app.services.scene_service import (
    create_scene,
    find_scene_file,
    list_scenes,
    load_current_scene,
    save_current_scene,
    schedule_current_scene_save,
)


def test_create_scene_assigns_id_and_appears_in_list():
    scene = SceneData(id="placeholder", name="Test Scene")

    create_scene(scene)

    assert scene.id != "placeholder"
    listed = list_scenes()
    assert any(s["name"] == "Test Scene" for s in listed["scenes"])
    scene_path = find_scene_file(scene.id)
    assert scene_path is not None
    assert Path(scene_path).is_file()


def test_current_scene_roundtrip():
    data = {"name": "live", "maps": []}

    save_current_scene(data)

    assert load_current_scene() == data


async def test_schedule_current_scene_save_writes_after_debounce(monkeypatch):
    monkeypatch.setattr(scene_service, "SCENE_SAVE_DEBOUNCE_SEC", 0.01)
    monkeypatch.setattr(scene_service, "_pending_scene_save", None)
    data = {"name": "debounced"}

    await schedule_current_scene_save(data)

    # the pending save wins immediately...
    assert load_current_scene() == data
    # ...and lands on disk once the debounce fires
    await asyncio.sleep(0.05)
    scene_file = Path(SCENES_DIR) / "current_scene.json"
    assert json.loads(scene_file.read_text(encoding="utf-8")) == data


def test_scene_compass_defaults_and_corner_validation():
    scene = SceneData(id="placeholder", name="Compass Scene")

    assert scene.compass is None

    scene.compass = {"visible": True, "corner": "bottom-left", "rotation": 90}
    assert scene.model_dump(by_alias=True)["compass"] == {
        "visible": True,
        "corner": "bottom-left",
        "rotation": 90,
    }

    with pytest.raises(ValidationError):
        SceneData(id="x", name="y", compass={"corner": "middle"})


def test_create_scene_persists_compass():
    scene = SceneData(
        id="placeholder",
        name="Persisted Compass",
        compass={"corner": "top-left", "rotation": 45},
    )

    create_scene(scene)

    scene_path = find_scene_file(scene.id)
    assert scene_path is not None
    stored = json.loads(Path(scene_path).read_text(encoding="utf-8"))
    assert stored["compass"] == {
        "visible": True,
        "corner": "top-left",
        "rotation": 45,
    }
