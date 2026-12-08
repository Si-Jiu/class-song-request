from __future__ import annotations

import functools
import http.server
import socketserver
import subprocess
import threading
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app import config as cfg_module
from app.main import create_app


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, format: str, *args) -> None:  # noqa: A003
        pass


@pytest.fixture()
def isolated_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    data_dir = tmp_path / "data"
    download_dir = tmp_path / "downloads"
    cookies_file = tmp_path / "cookies.txt"
    data_dir.mkdir(parents=True, exist_ok=True)
    download_dir.mkdir(parents=True, exist_ok=True)

    monkeypatch.setenv("DATA_DIR", str(data_dir))
    monkeypatch.setenv("DOWNLOAD_DIR", str(download_dir))
    monkeypatch.setenv("COOKIES_FILE", str(cookies_file))
    monkeypatch.setenv("ADMIN_PASSWORD", "test-secret-pw")
    monkeypatch.setenv("ADMIN_SECRET_KEY", "test-hmac-secret-key-0123456789abcdef")
    monkeypatch.setenv("ALLOW_PRIVATE_URLS", "false")
    monkeypatch.setenv("RATE_LIMIT_PER_10MIN", "50")

    cfg_module.reload_config()
    app = create_app()
    with TestClient(app) as client:
        yield client, data_dir, download_dir


def test_health_and_config(isolated_env) -> None:
    client, _, _ = isolated_env
    res = client.get("/api/health")
    assert res.status_code == 200
    body = res.json()
    assert body["status"] == "ok"
    assert body["yt_dlp_version"]
    assert body["ffmpeg_available"] is True

    cfg_res = client.get("/api/config")
    assert cfg_res.status_code == 200
    cfg_data = cfg_res.json()
    assert cfg_data["is_admin"] is False
    assert cfg_data["settings"]["class_name"] == "班级点歌台"
    assert cfg_data["settings"]["default_format"] == "mp3"


@pytest.mark.parametrize(
    "bad_url",
    [
        "file:///etc/passwd",
        "javascript:alert(1)",
        "http://127.0.0.1:8000/api/health",
        "http://192.168.1.10/song.mp3",
        "http://localhost/secret",
        "not-a-url",
    ],
)
def test_ssrf_and_invalid_urls_rejected(isolated_env, bad_url: str) -> None:
    client, _, _ = isolated_env
    res = client.post(
        "/api/songs",
        json={"url": bad_url, "title": "测试", "requester": "小明"},
    )
    assert res.status_code == 400


def test_submit_duplicate_filter_search_and_reject(isolated_env) -> None:
    client, _, _ = isolated_env

    # Submit song with title so no external network call is needed
    r1 = client.post(
        "/api/songs",
        json={
            "url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            "title": "Never Gonna Give You Up",
            "artist": "Rick Astley",
            "duration": 212,
            "requester": "张同学",
            "message": "周五放学播放！",
        },
    )
    assert r1.status_code == 201
    song = r1.json()["song"]
    assert song["status"] == "pending"
    assert song["platform"] == "YouTube"
    song_id = song["id"]

    # Duplicate normalized URL (with fragment & trailing slash difference)
    r_dup = client.post(
        "/api/songs",
        json={
            "url": "https://youtube.com/watch?v=dQw4w9WgXcQ#t=10",
            "title": "Duplicate",
            "requester": "李同学",
        },
    )
    assert r_dup.status_code == 409

    # List & search
    list_res = client.get("/api/songs", params={"status": "pending", "q": "Rick"})
    assert list_res.status_code == 200
    assert list_res.json()["total"] == 1
    assert list_res.json()["counts"]["pending"] == 1

    # Admin auth required
    unauth = client.post(f"/api/admin/songs/{song_id}/reject", json={"reason": "test"})
    assert unauth.status_code == 401

    wrong_pw = client.post("/api/admin/login", json={"password": "wrong"})
    assert wrong_pw.status_code == 401

    login = client.post("/api/admin/login", json={"password": "test-secret-pw"})
    assert login.status_code == 200
    assert login.json()["authenticated"] is True

    me = client.get("/api/admin/me")
    assert me.json()["authenticated"] is True

    # Reject with reason
    rej = client.post(
        f"/api/admin/songs/{song_id}/reject",
        json={"reason": "曲库已有相同曲目"},
    )
    assert rej.status_code == 200
    assert rej.json()["song"]["status"] == "rejected"
    assert rej.json()["song"]["reject_reason"] == "曲库已有相同曲目"

    # Settings update persistence
    patch_res = client.patch(
        "/api/admin/settings",
        json={"class_name": "高二(3)班点歌台", "public_preview": False},
    )
    assert patch_res.status_code == 200
    assert patch_res.json()["settings"]["class_name"] == "高二(3)班点歌台"
    assert patch_res.json()["settings"]["public_preview"] is False

    # Delete song
    del_res = client.delete(f"/api/admin/songs/{song_id}")
    assert del_res.status_code == 200
    assert client.get(f"/api/songs/{song_id}").status_code == 404

    logout = client.post("/api/admin/logout")
    assert logout.status_code == 200
    assert client.get("/api/admin/me").json()["authenticated"] is False


def test_real_ytdlp_ffmpeg_download_end_to_end(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    data_dir = tmp_path / "data"
    download_dir = tmp_path / "downloads"
    media_dir = tmp_path / "media"
    data_dir.mkdir(parents=True, exist_ok=True)
    download_dir.mkdir(parents=True, exist_ok=True)
    media_dir.mkdir(parents=True, exist_ok=True)

    # Generate a real 2-second MP4 clip with a 440Hz audio sine wave
    sample_mp4 = media_dir / "class_anthem.mp4"
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=2",
            "-f",
            "lavfi",
            "-i",
            "color=c=teal:s=320x240:d=2",
            "-c:v",
            "mpeg4",
            "-c:a",
            "aac",
            "-shortest",
            str(sample_mp4),
        ],
        check=True,
        capture_output=True,
    )

    handler = functools.partial(QuietHandler, directory=str(media_dir))
    httpd = socketserver.TCPServer(("127.0.0.1", 0), handler)
    port = httpd.server_address[1]
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()

    monkeypatch.setenv("DATA_DIR", str(data_dir))
    monkeypatch.setenv("DOWNLOAD_DIR", str(download_dir))
    monkeypatch.setenv("COOKIES_FILE", str(tmp_path / "cookies.txt"))
    monkeypatch.setenv("ADMIN_PASSWORD", "e2e-admin-pass")
    monkeypatch.setenv("ADMIN_SECRET_KEY", "e2e-secret-key-abcdef0123456789")
    monkeypatch.setenv("ALLOW_PRIVATE_URLS", "true")

    cfg_module.reload_config()
    app = create_app()

    try:
        with TestClient(app) as client:
            # Submit local HTTP video URL without preset title so yt-dlp also runs
            media_url = f"http://127.0.0.1:{port}/class_anthem.mp4"
            sub = client.post(
                "/api/songs",
                json={
                    "url": media_url,
                    "title": "班级测试曲目",
                    "requester": "ITHelper",
                    "message": "端到端自动下载测试",
                },
            )
            assert sub.status_code == 201
            song_id = sub.json()["song"]["id"]

            login = client.post("/api/admin/login", json={"password": "e2e-admin-pass"})
            assert login.status_code == 200

            approve = client.post(
                f"/api/admin/songs/{song_id}/approve",
                json={"format": "mp3"},
            )
            assert approve.status_code == 200
            assert approve.json()["song"]["status"] == "queued"

            # Wait up to 20s for background yt-dlp + ffmpeg conversion
            final_song = None
            deadline = time.monotonic() + 20.0
            while time.monotonic() < deadline:
                poll = client.get(f"/api/songs/{song_id}")
                assert poll.status_code == 200
                final_song = poll.json()["song"]
                if final_song["status"] in {"completed", "failed"}:
                    break
                time.sleep(0.25)

            assert final_song is not None
            assert final_song["status"] == "completed", f"Download failed: {final_song}"
            assert final_song["file_name"].endswith(".mp3")
            assert final_song["file_size"] > 0

            disk_file = download_dir / final_song["file_name"]
            assert disk_file.is_file()
            assert disk_file.stat().st_size == final_song["file_size"]

            # Verify streaming and attachment download endpoints
            stream_res = client.get(f"/api/songs/{song_id}/file")
            assert stream_res.status_code == 200
            assert stream_res.headers["content-type"].startswith("audio/mpeg")
            assert len(stream_res.content) == final_song["file_size"]

            dl_res = client.get(f"/api/songs/{song_id}/file", params={"download": "1"})
            assert dl_res.status_code == 200
            assert "attachment" in dl_res.headers.get("content-disposition", "")

            # Delete with file cleanup
            del_res = client.delete(f"/api/admin/songs/{song_id}", params={"delete_file": "true"})
            assert del_res.status_code == 200
            assert not disk_file.exists()
    finally:
        httpd.shutdown()
        httpd.server_close()
