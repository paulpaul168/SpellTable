"""Auth routes: register, login, admin user CRUD, and admin state."""

from app.core.auth import create_access_token


def test_register_login_flow(client, register):
    user = register()

    response = client.post(
        "/auth/login", json={"username": user["username"], "password": "pw-123"}
    )

    assert response.status_code == 200
    body = response.json()
    assert body["access_token"]
    assert body["token_type"] == "bearer"
    assert body["user"]["username"] == user["username"]


def test_register_rejects_duplicate_username(client, register):
    user = register()

    response = client.post(
        "/auth/register",
        json={
            "username": user["username"],
            "email": f"other-{user['id']}@spelltable.test",
            "password": "pw-123",
        },
    )

    assert response.status_code == 400
    assert "Username already registered" in response.json()["detail"]


def test_register_rejects_duplicate_email(client, register):
    user = register()

    response = client.post(
        "/auth/register",
        json={
            "username": f"fresh-{user['id']}",
            "email": user["email"],
            "password": "pw-123",
        },
    )

    assert response.status_code == 400
    assert "Email already registered" in response.json()["detail"]


def test_login_rejects_bad_password(client, register):
    user = register()

    response = client.post(
        "/auth/login", json={"username": user["username"], "password": "wrong"}
    )

    assert response.status_code == 401
    assert response.headers.get("www-authenticate") == "Bearer"


def test_admin_user_crud(client, admin_headers, register):
    viewer = register()

    response = client.get("/auth/users", headers=admin_headers)
    assert response.status_code == 200
    assert viewer["username"] in [u["username"] for u in response.json()]

    response = client.get("/auth/users/999999", headers=admin_headers)
    assert response.status_code == 404

    response = client.put(
        f"/auth/users/{viewer['id']}",
        json={"email": f"rotated-{viewer['id']}@spelltable.test"},
        headers=admin_headers,
    )
    assert response.status_code == 200
    assert response.json()["email"] == f"rotated-{viewer['id']}@spelltable.test"

    me = client.get("/auth/me", headers=admin_headers).json()
    response = client.delete(f"/auth/users/{me['id']}", headers=admin_headers)
    assert response.status_code == 400
    assert "Cannot delete yourself" in response.json()["detail"]

    response = client.delete(f"/auth/users/{viewer['id']}", headers=admin_headers)
    assert response.status_code == 200


def test_non_admin_blocked(client, user_headers):
    _payload, headers = user_headers

    response = client.get("/auth/users", headers=headers)
    assert response.status_code == 403

    response = client.get("/auth/me/admin-state", headers=headers)
    assert response.status_code == 403


def test_admin_state_roundtrip(client, admin_headers):
    response = client.put(
        "/auth/me/admin-state",
        json={"layout": "compact"},
        headers=admin_headers,
    )
    assert response.status_code == 200

    response = client.get("/auth/me/admin-state", headers=admin_headers)
    assert response.status_code == 200
    assert response.json()["admin_state"] == {"layout": "compact"}


def test_token_auth_required(client):
    response = client.get("/auth/users")
    assert response.status_code in {401, 403}


def test_bearer_token_from_service(client, register):
    payload = register()
    token = create_access_token(data={"sub": payload["username"]})

    response = client.get("/auth/me", headers={"Authorization": f"Bearer {token}"})

    assert response.status_code == 200
    assert response.json()["username"] == payload["username"]
