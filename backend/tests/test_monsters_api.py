"""Monster routes: seeded library, catalog availability, image upload/delete."""

from uuid import uuid4

PNG = b"\x89PNG\r\n\x1a\n" + b"m" * 64


def test_seeded_library_available(client):
    response = client.get("/monsters")

    assert response.status_code == 200
    assert "Goblin" in [m["name"] for m in response.json()]


def test_unknown_monster_404(client):
    response = client.get(f"/monsters/NoSuchMonster{uuid4().hex[:6]}")

    assert response.status_code == 404


def test_catalog_unavailable_without_env(client, monkeypatch):
    monkeypatch.delenv("AURORA_ELEMENTS_ROOT", raising=False)
    monkeypatch.delenv("FC5_ROOT", raising=False)

    response = client.get("/monsters/catalog")
    assert response.status_code == 503

    response = client.get("/monsters/fc5")
    assert response.status_code == 503

    response = client.get("/monsters/catalog/status")
    assert response.status_code == 200
    assert response.json() == {"available": False, "count": 0}

    response = client.get("/monsters/fc5/status")
    assert response.status_code == 200
    assert response.json() == {"available": False, "count": 0}


def test_monster_detail(client):
    response = client.get("/monsters/Goblin")

    assert response.status_code == 200
    assert response.json()["name"] == "Goblin"


def test_image_upload_and_delete(client, admin_headers):
    response = client.post(
        "/monsters/Goblin/image",
        files={"file": ("goblin.png", PNG, "image/png")},
        headers=admin_headers,
    )
    assert response.status_code == 200, response.text
    image_path = response.json()["image_path"]
    assert image_path.endswith(".png")

    response = client.get("/monsters/Goblin")
    assert response.json()["image_path"] == image_path

    bad_ext = client.post(
        "/monsters/Goblin/image",
        files={"file": ("goblin.txt", b"x", "text/plain")},
        headers=admin_headers,
    )
    assert bad_ext.status_code == 400

    response = client.delete("/monsters/Goblin/image", headers=admin_headers)
    assert response.status_code == 200

    response = client.get("/monsters/Goblin")
    assert response.json()["image_path"] is None
