"""Campaign CRUD, access control, notes, and image uploads."""

from uuid import uuid4


def _campaign(client, headers, **extra) -> dict:
    response = client.post(
        "/campaigns/",
        json={"name": f"Campaign {uuid4().hex[:8]}", "description": "d", **extra},
        headers=headers,
    )
    assert response.status_code == 200, response.text
    return response.json()


def test_campaign_crud(client, admin_headers):
    campaign = _campaign(client, admin_headers)
    campaign_id = campaign["id"]
    assert campaign["user_count"] == 1  # creator is auto-assigned

    duplicate = client.post(
        "/campaigns/", json={"name": campaign["name"]}, headers=admin_headers
    )
    assert duplicate.status_code == 400

    response = client.get(f"/campaigns/{campaign_id}", headers=admin_headers)
    assert response.status_code == 200

    response = client.get(f"/campaigns/{campaign_id}/users", headers=admin_headers)
    assert response.status_code == 200
    assert len(response.json()) == 1

    response = client.put(
        f"/campaigns/{campaign_id}",
        json={"description": "updated"},
        headers=admin_headers,
    )
    assert response.status_code == 200
    assert response.json()["description"] == "updated"

    response = client.delete(f"/campaigns/{campaign_id}", headers=admin_headers)
    assert response.status_code == 200

    response = client.get(f"/campaigns/{campaign_id}", headers=admin_headers)
    assert response.status_code == 404


def test_campaign_access_denied_for_non_member(client, admin_headers, user_headers):
    campaign = _campaign(client, admin_headers)
    _payload, headers = user_headers

    response = client.get(f"/campaigns/{campaign['id']}", headers=headers)
    assert response.status_code == 403


def test_notes_crud(client, admin_headers, admin_user):
    campaign = _campaign(client, admin_headers)
    campaign_id = campaign["id"]

    response = client.post(
        f"/campaigns/{campaign_id}/notes",
        json={"title": "Session 1", "content": "Recap"},
        headers=admin_headers,
    )
    assert response.status_code == 200
    note = response.json()
    assert note["author_name"] == admin_user.username
    note_id = note["id"]

    response = client.get(f"/campaigns/{campaign_id}/notes", headers=admin_headers)
    assert response.status_code == 200
    assert len(response.json()) == 1

    response = client.get(
        f"/campaigns/{campaign_id}/notes/{note_id}", headers=admin_headers
    )
    assert response.status_code == 200

    response = client.put(
        f"/campaigns/{campaign_id}/notes/{note_id}",
        json={"title": "Session 1 (edited)"},
        headers=admin_headers,
    )
    assert response.status_code == 200
    assert response.json()["title"] == "Session 1 (edited)"

    response = client.delete(
        f"/campaigns/{campaign_id}/notes/{note_id}", headers=admin_headers
    )
    assert response.status_code == 200

    response = client.get(
        f"/campaigns/{campaign_id}/notes/{note_id}", headers=admin_headers
    )
    assert response.status_code == 404


def test_note_folder_and_tags(client, admin_headers):
    campaign = _campaign(client, admin_headers)
    campaign_id = campaign["id"]

    response = client.post(
        f"/campaigns/{campaign_id}/notes",
        json={
            "title": "Session 2",
            "content": "Recap",
            "folder": " Sessions ",
            "tags": [" recap ", "npcs", ""],
        },
        headers=admin_headers,
    )
    assert response.status_code == 200
    note = response.json()
    assert note["folder"] == "Sessions"
    assert note["tags"] == ["recap", "npcs"]
    note_id = note["id"]

    response = client.post(
        f"/campaigns/{campaign_id}/notes",
        json={"title": "Uncategorized", "content": "Notes"},
        headers=admin_headers,
    )
    plain = response.json()
    assert plain["folder"] is None
    assert plain["tags"] == []

    response = client.put(
        f"/campaigns/{campaign_id}/notes/{note_id}",
        json={"folder": "Lore", "tags": ["session-2"]},
        headers=admin_headers,
    )
    assert response.status_code == 200
    updated = response.json()
    assert updated["folder"] == "Lore"
    assert updated["tags"] == ["session-2"]

    response = client.put(
        f"/campaigns/{campaign_id}/notes/{note_id}",
        json={"folder": "", "tags": []},
        headers=admin_headers,
    )
    cleared = response.json()
    assert cleared["folder"] is None
    assert cleared["tags"] == []


def test_note_permission(client, admin_headers, user_headers):
    payload, headers = user_headers
    campaign = _campaign(client, admin_headers, user_ids=[payload["id"]])
    campaign_id = campaign["id"]

    response = client.post(
        f"/campaigns/{campaign_id}/notes",
        json={"title": "Admin note", "content": "Secret"},
        headers=admin_headers,
    )
    note_id = response.json()["id"]

    # a member can read the note...
    response = client.get(f"/campaigns/{campaign_id}/notes/{note_id}", headers=headers)
    assert response.status_code == 200

    # ...but may not delete someone else's note
    response = client.delete(
        f"/campaigns/{campaign_id}/notes/{note_id}", headers=headers
    )
    assert response.status_code == 403


def test_images_flow(client, admin_headers):
    campaign = _campaign(client, admin_headers)
    campaign_id = campaign["id"]
    payload = b"\x89PNG\r\n\x1a\n" + b"e" * 128

    response = client.post(
        f"/campaigns/{campaign_id}/images",
        files={"file": ("art.png", payload, "image/png")},
        data={"description": "battle map"},
        headers=admin_headers,
    )
    assert response.status_code == 200, response.text
    image = response.json()
    image_id = image["id"]
    assert image["uploader_name"]
    assert image["url"] == f"/campaigns/{campaign_id}/images/{image_id}/file"

    response = client.get(f"/campaigns/{campaign_id}/images", headers=admin_headers)
    assert response.status_code == 200
    assert len(response.json()) == 1

    response = client.get(
        f"/campaigns/{campaign_id}/images/{image_id}/file", headers=admin_headers
    )
    assert response.status_code == 200
    assert response.content == payload

    bad_type = client.post(
        f"/campaigns/{campaign_id}/images",
        files={"file": ("payload.exe", b"MZ", "application/x-msdownload")},
        headers=admin_headers,
    )
    assert bad_type.status_code == 400

    response = client.delete(
        f"/campaigns/{campaign_id}/images/{image_id}", headers=admin_headers
    )
    assert response.status_code == 200

    response = client.get(
        f"/campaigns/{campaign_id}/images/{image_id}/file", headers=admin_headers
    )
    assert response.status_code == 404
