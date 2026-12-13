"""Map library operations: upload, order, folders, rename, move, delete."""

from pathlib import Path

from app.services.map_service import (
    create_folder,
    delete_folder,
    delete_map,
    get_folder_structure,
    get_maps_in_structure,
    move_map,
    rename_folder,
    rename_map,
    replace_map_file,
    resolve_map_file_path,
    set_map_order,
    upload_map,
)
from app.services.map_tiles import tile_cache_dir_for_rel

PNG = b"\x89PNG\r\n\x1a\n" + b"0" * 64


def _library():
    return [(m["name"], m["folder"]) for m in get_maps_in_structure()]


def test_upload_appears_in_library():
    result = upload_map("test-map.png", PNG, None)

    assert result["filename"] == "test-map.png"
    assert ("test-map.png", None) in _library()


def test_order_file_sorts_maps():
    upload_map("zz-order-b.png", PNG, None)
    upload_map("zz-order-a.png", PNG, None)

    set_map_order(None, ["zz-order-b.png", "zz-order-a.png"])

    names = [
        m["name"] for m in get_maps_in_structure() if m["name"].startswith("zz-order-")
    ]
    assert names == ["zz-order-b.png", "zz-order-a.png"]


def test_folder_lifecycle():
    create_folder("Vault", None)
    assert any(f.path == "Vault" for f in get_folder_structure())

    rename_folder("Vault", "Crypt")
    paths = [f.path for f in get_folder_structure()]
    assert "Crypt" in paths
    assert "Vault" not in paths

    delete_folder("Crypt")
    assert not any(f.path == "Crypt" for f in get_folder_structure())


def test_rename_updates_library():
    upload_map("old-name.png", PNG, None)

    result = rename_map("old-name.png", "new-name.png", None)

    assert result["scenes_updated"] == 0
    assert ("new-name.png", None) in _library()
    assert ("old-name.png", None) not in _library()


def test_move_between_folders():
    create_folder("Moving-Box", None)
    upload_map("mover.png", PNG, None)

    move_map("mover.png", "Moving-Box", None)

    assert ("mover.png", "Moving-Box") in _library()


def test_replace_overwrites_bytes():
    upload_map("replacer.png", PNG, None)

    replace_map_file("replacer.png", b"fresh-bytes", None)

    assert Path(resolve_map_file_path("replacer.png")).read_bytes() == b"fresh-bytes"


def test_delete_removes_map():
    upload_map("doomed.png", PNG, None)

    result = delete_map("doomed.png", None)

    assert result["deletedLayers"] == []
    assert ("doomed.png", None) not in _library()


def test_delete_removes_tile_cache():
    upload_map("doomed-tiles.png", PNG, None)

    cache = tile_cache_dir_for_rel("doomed-tiles.png")
    cache.mkdir(parents=True, exist_ok=True)
    (cache / "overview.webp").write_bytes(b"old-thumb")

    delete_map("doomed-tiles.png", None)

    assert not cache.exists()
