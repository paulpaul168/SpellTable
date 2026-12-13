"""WebSocket integration tests (live sync)."""

from app.core.auth import create_access_token
from app.services.scene_service import save_current_scene


def _token(username: str) -> str:
    return create_access_token(data={"sub": username})


def test_request_scene_update_resyncs_client(client, admin_user):
    save_current_scene({"id": "scene-1", "name": "Live Scene", "maps": []})

    with client.websocket_connect(f"/ws?token={_token(admin_user.username)}") as ws:
        first = ws.receive_json()
        assert first["type"] == "connection_status"
        second = ws.receive_json()
        assert second["type"] == "scene_update"
        assert second["scene"]["name"] == "Live Scene"

        ws.send_json({"type": "request_scene_update"})
        resync = ws.receive_json()
        assert resync["type"] == "scene_update"
        assert resync["scene"]["id"] == "scene-1"
