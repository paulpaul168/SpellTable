"""Audio listing and chunked file streaming."""

from pathlib import Path

from app.core.constants import SOUNDS_DIR

PAYLOAD = b"ID3\x04\x00\x00\x00\x00\x00\x00" + bytes(range(256)) * 512


def test_audio_list_and_stream(client):
    test_dir = Path(SOUNDS_DIR) / "loop" / "Unit Test"
    test_dir.mkdir(parents=True, exist_ok=True)
    tone = test_dir / "tone.mp3"
    tone.write_bytes(PAYLOAD)

    response = client.get("/audio/list")
    assert response.status_code == 200
    paths = [
        file["path"] for files in response.json()["loop"].values() for file in files
    ]
    assert "Unit Test/tone.mp3" in paths

    response = client.get("/audio/file/loop/Unit%20Test/tone.mp3")
    assert response.status_code == 200
    assert response.content == PAYLOAD
    assert response.headers["accept-ranges"] == "bytes"

    response = client.get("/audio/file/loop/Unit%20Test/missing.mp3")
    assert response.status_code == 404

    response = client.get("/audio/file/bogus/tone.mp3")
    assert response.status_code == 400
