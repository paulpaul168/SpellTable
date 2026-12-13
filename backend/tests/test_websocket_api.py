"""WebSocket integration tests (live sync)."""

from app.core.auth import create_access_token
from app.services.scene_service import save_current_scene


def _token(username: str, role: str = "viewer") -> str:
    return create_access_token(data={"sub": username, "role": role})


def test_request_scene_update_resyncs_client(client, admin_user):
    save_current_scene({"id": "scene-1", "name": "Live Scene", "maps": []})

    with client.websocket_connect(
        f"/ws?token={_token(admin_user.username, 'admin')}"
    ) as ws:
        first = ws.receive_json()
        assert first["type"] == "connection_status"
        second = ws.receive_json()
        assert second["type"] == "scene_update"
        assert second["scene"]["name"] == "Live Scene"

        # Initial presence broadcast on connect.
        assert ws.receive_json()["type"] == "presence"

        ws.send_json({"type": "request_scene_update"})
        resync = ws.receive_json()
        assert resync["type"] == "scene_update"
        assert resync["scene"]["id"] == "scene-1"


def test_presence_lists_connected_clients(client, admin_user, register):
    save_current_scene({"id": "scene-1", "name": "Live Scene", "maps": []})
    viewer = register(username="presence-viewer")

    with client.websocket_connect(
        f"/ws?token={_token(admin_user.username, 'admin')}"
    ) as ws_admin:
        assert ws_admin.receive_json()["type"] == "connection_status"
        assert ws_admin.receive_json()["type"] == "scene_update"
        first = ws_admin.receive_json()
        assert first["type"] == "presence"
        assert first["clients"] == [{"username": admin_user.username, "role": "admin"}]

        with client.websocket_connect(
            f"/ws?token={_token(viewer['username'])}"
        ) as ws_viewer:
            assert ws_viewer.receive_json()["type"] == "connection_status"
            assert ws_viewer.receive_json()["type"] == "scene_update"
            second = ws_viewer.receive_json()
            assert second["type"] == "presence"
            assert {c["username"] for c in second["clients"]} == {
                admin_user.username,
                viewer["username"],
            }
            assert {c["role"] for c in second["clients"]} == {"admin", "viewer"}

            updated = ws_admin.receive_json()
            assert updated["type"] == "presence"
            assert len(updated["clients"]) == 2
