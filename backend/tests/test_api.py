from __future__ import annotations

import functools
import http.server
import re
import socketserver
import subprocess
import threading
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app import config as cfg_module
from app import downloader as downloader_module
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


def test_bilibili_platform_download_opts() -> None:
    expected_chunk = 10 * 1024 * 1024
    for url in (
        "https://www.bilibili.com/video/BV1faak6AEzm/",
        "https://m.bilibili.com/video/BV1faak6AEzm",
        "https://b23.tv/abc123",
        "https://bili2233.cn/xyz",
    ):
        assert downloader_module._is_bilibili_url(url) is True
        opts = downloader_module._platform_download_opts(url)
        assert opts["http_chunk_size"] == expected_chunk
        assert opts["retries"] >= 5
        assert opts["fragment_retries"] >= 5

    opts_by_platform = downloader_module._platform_download_opts(
        "https://example.com/media.mp4", platform="Bilibili"
    )
    assert opts_by_platform["http_chunk_size"] == expected_chunk

    for non_bili in (
        "https://youtu.be/dQw4w9WgXcQ",
        "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        "https://example.com/song.mp3",
    ):
        assert downloader_module._is_bilibili_url(non_bili) is False
        assert downloader_module._platform_download_opts(non_bili) == {}


def test_bilibili_bounded_range_download_end_to_end(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    data_dir = tmp_path / "data"
    download_dir = tmp_path / "downloads"
    media_dir = tmp_path / "media"
    data_dir.mkdir(parents=True, exist_ok=True)
    download_dir.mkdir(parents=True, exist_ok=True)
    media_dir.mkdir(parents=True, exist_ok=True)

    sample_mp4 = media_dir / "bili_clip.mp4"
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
    payload_bytes = sample_mp4.read_bytes()
    recorded_ranges: list[str] = []

    class BoundedRangeHandler(http.server.BaseHTTPRequestHandler):
        def log_message(self, format: str, *args) -> None:  # noqa: A003
            pass

        def do_GET(self) -> None:  # noqa: N802
            if self.path == "/video":
                html = b'<html><body><video src="/cdn/bili_clip.mp4"></video></body></html>'
                self.send_response(200, "OK")
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(html)))
                self.end_headers()
                self.wfile.write(html)
                return

            if self.path != "/cdn/bili_clip.mp4":
                self.send_response(404, "Not Found")
                self.end_headers()
                return

            range_header = self.headers.get("Range")
            if not range_header:
                self.send_response(567, "Unknown Status")
                self.end_headers()
                self.wfile.write(b"Restricted Access")
                return

            match = re.fullmatch(r"bytes=(\d+)-(\d*)", range_header.strip())
            if not match or not match.group(2):
                self.send_response(403, "Forbidden")
                self.end_headers()
                self.wfile.write(b"Access Denied")
                return

            recorded_ranges.append(range_header.strip())
            start = int(match.group(1))
            req_end = int(match.group(2))
            total = len(payload_bytes)
            end = min(req_end, total - 1)
            if start >= total or start > end:
                self.send_response(416, "Range Not Satisfiable")
                self.send_header("Content-Range", f"bytes */{total}")
                self.end_headers()
                return

            chunk = payload_bytes[start : end + 1]
            self.send_response(206, "Partial Content")
            self.send_header("Content-Type", "video/mp4")
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Content-Range", f"bytes {start}-{end}/{total}")
            self.send_header("Content-Length", str(len(chunk)))
            self.end_headers()
            self.wfile.write(chunk)

    httpd = socketserver.TCPServer(("127.0.0.1", 0), BoundedRangeHandler)
    port = httpd.server_address[1]
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()

    monkeypatch.setenv("DATA_DIR", str(data_dir))
    monkeypatch.setenv("DOWNLOAD_DIR", str(download_dir))
    monkeypatch.setenv("COOKIES_FILE", str(tmp_path / "cookies.txt"))
    monkeypatch.setenv("ADMIN_PASSWORD", "e2e-admin-pass")
    monkeypatch.setenv("ADMIN_SECRET_KEY", "e2e-secret-key-abcdef0123456789")
    monkeypatch.setenv("ALLOW_PRIVATE_URLS", "true")

    orig_is_bili = downloader_module._is_bilibili_url
    monkeypatch.setattr(
        downloader_module,
        "_is_bilibili_url",
        lambda url: url.startswith(f"http://127.0.0.1:{port}/") or orig_is_bili(url),
    )

    cfg_module.reload_config()
    app = create_app()

    try:
        with TestClient(app) as client:
            media_url = f"http://127.0.0.1:{port}/video"
            sub = client.post(
                "/api/songs",
                json={
                    "url": media_url,
                    "title": "B站分段Range测试",
                    "requester": "ITHelper",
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
            assert (download_dir / final_song["file_name"]).is_file()
            assert recorded_ranges
            assert all(re.fullmatch(r"bytes=\d+-\d+", r) for r in recorded_ranges)
    finally:
        httpd.shutdown()
        httpd.server_close()


def test_admin_edit_song_metadata(isolated_env) -> None:
    client, _, _ = isolated_env

    create = client.post(
        "/api/songs",
        json={
            "url": "https://www.bilibili.com/video/BV1editTest01",
            "title": "原标题",
            "requester": "原同学",
            "message": "原祝福语",
        },
    )
    assert create.status_code == 201
    song_id = create.json()["song"]["id"]

    # Requires admin authentication
    unauth = client.patch(
        f"/api/admin/songs/{song_id}",
        json={"title": "未授权修改"},
    )
    assert unauth.status_code == 401

    login = client.post("/api/admin/login", json={"password": "test-secret-pw"})
    assert login.status_code == 200

    # Non-existent song returns 404
    not_found = client.patch(
        "/api/admin/songs/99999",
        json={"title": "不存在"},
    )
    assert not_found.status_code == 404

    # Whitespace-only title or requester is rejected
    bad_title = client.patch(
        f"/api/admin/songs/{song_id}",
        json={"title": "   "},
    )
    assert bad_title.status_code == 422

    bad_req = client.patch(
        f"/api/admin/songs/{song_id}",
        json={"requester": "  "},
    )
    assert bad_req.status_code == 422

    # Valid update persists trimmed title, requester, and message
    res = client.patch(
        f"/api/admin/songs/{song_id}",
        json={
            "title": "  新歌名 - 歌手  ",
            "requester": "  新同学  ",
            "message": "  祝大家天天开心！  ",
        },
    )
    assert res.status_code == 200
    updated = res.json()["song"]
    assert updated["title"] == "新歌名 - 歌手"
    assert updated["requester"] == "新同学"
    assert updated["message"] == "祝大家天天开心！"

    # Clearing message keeps title & requester intact
    clear_msg = client.patch(
        f"/api/admin/songs/{song_id}",
        json={"message": ""},
    )
    assert clear_msg.status_code == 200
    cleared = clear_msg.json()["song"]
    assert cleared["title"] == "新歌名 - 歌手"
    assert cleared["requester"] == "新同学"
    assert cleared["message"] == ""

    fetched = client.get(f"/api/songs/{song_id}").json()["song"]
    assert fetched["title"] == "新歌名 - 歌手"
    assert fetched["requester"] == "新同学"
    assert fetched["message"] == ""


def test_ytdlp_cookie_opt_does_not_modify_or_fail_on_readonly_cookies_file(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import io
    import yt_dlp

    cookies_file = tmp_path / "cookies.txt"
    original_content = (
        "# Netscape HTTP Cookie File\n"
        ".bilibili.com\tTRUE\t/\tFALSE\t2147483647\tSESSDATA\tinitial_secret\n"
    )
    cookies_file.write_text(original_content, encoding="utf-8")
    monkeypatch.setenv("COOKIES_FILE", str(cookies_file))
    cfg_module.reload_config()

    before_mtime_ns = cookies_file.stat().st_mtime_ns
    opt = downloader_module._cookie_opt()
    assert isinstance(opt.get("cookiefile"), io.StringIO)

    with yt_dlp.YoutubeDL({"quiet": True, **opt}) as ydl:
        cookies = list(ydl.cookiejar)
        assert len(cookies) == 1
        assert cookies[0].name == "SESSDATA"
        assert cookies[0].value == "initial_secret"
        ydl.cookiejar.clear()

    assert cookies_file.read_text(encoding="utf-8") == original_content
    assert cookies_file.stat().st_mtime_ns == before_mtime_ns

    # Also verify read-only permissions (0444) do not fail during YoutubeDL.close()
    cookies_file.chmod(0o444)
    try:
        with yt_dlp.YoutubeDL({"quiet": True, **downloader_module._cookie_opt()}) as ydl:
            assert len(list(ydl.cookiejar)) == 1
    finally:
        cookies_file.chmod(0o644)


def test_ytdlp_cookie_opt_normalizes_crlf_missing_header_and_flags(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import yt_dlp

    cookies_file = tmp_path / "cookies.txt"
    # BOM, missing Netscape header, CRLF, mismatched domain flag, #HttpOnly_, lowercase booleans, float expiry
    raw_bytes = (
        "\ufeff"
        "#HttpOnly_.youtube.com\tfalse\t/\ttrue\t2147483647.5\tLOGIN_INFO\tyt_token\r\n"
        ".bilibili.com\tFALSE\t/\tfalse\t2147483647\tSESSDATA\tbili_token\r\n"
    ).encode("utf-8")
    cookies_file.write_bytes(raw_bytes)
    monkeypatch.setenv("COOKIES_FILE", str(cookies_file))
    cfg_module.reload_config()

    diag = downloader_module.inspect_cookies_file()
    assert diag["exists"] is True
    assert diag["valid"] is True
    assert diag["count"] == 2
    assert diag["youtube_auth"] is True
    assert diag["bilibili_auth"] is True
    assert diag["error"] is None

    opt = downloader_module._cookie_opt()
    with yt_dlp.YoutubeDL({"quiet": True, **opt}) as ydl:
        names = {cookie.name: cookie.value for cookie in ydl.cookiejar}
        assert names["LOGIN_INFO"] == "yt_token"
        assert names["SESSDATA"] == "bili_token"

    assert cookies_file.read_bytes() == raw_bytes


def test_ytdlp_cookie_opt_rejects_json_and_expired_cookies(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    json_cookies = tmp_path / "json_cookies.txt"
    json_cookies.write_text('[{"name": "LOGIN_INFO", "value": "abc"}]', encoding="utf-8")
    monkeypatch.setenv("COOKIES_FILE", str(json_cookies))
    cfg_module.reload_config()

    assert downloader_module._cookie_opt() == {}
    json_diag = downloader_module.inspect_cookies_file()
    assert json_diag["exists"] is True
    assert json_diag["valid"] is False
    assert json_diag["count"] == 0
    assert json_diag["error"] and "JSON" in json_diag["error"]

    expired_cookies = tmp_path / "expired_cookies.txt"
    expired_cookies.write_text(
        "# Netscape HTTP Cookie File\n"
        ".youtube.com\tTRUE\t/\tTRUE\t1\tLOGIN_INFO\told_token\n",
        encoding="utf-8",
    )
    monkeypatch.setenv("COOKIES_FILE", str(expired_cookies))
    cfg_module.reload_config()

    exp_diag = downloader_module.inspect_cookies_file()
    assert exp_diag["exists"] is True
    assert exp_diag["valid"] is False
    assert exp_diag["count"] == 0
    assert exp_diag["error"] == "All cookies are expired"


def test_common_ytdlp_opts_and_local_cookies_fallback(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    opts = downloader_module._common_ytdlp_opts()
    assert opts["js_runtimes"] == {"deno": {}, "node": {}}
    assert opts["remote_components"] == ["ejs:github"]
    assert opts["quiet"] is True
    assert "no_warnings" not in opts

    data_dir = tmp_path / "data"
    local_cookies_dir = tmp_path / "cookies"
    local_cookies_dir.mkdir(parents=True)
    local_cookies = local_cookies_dir / "cookies.txt"
    local_cookies.write_text(
        "# Netscape HTTP Cookie File\n"
        ".youtube.com\tTRUE\t/\tTRUE\t2147483647\tSAPISID\tlocal_sid\n",
        encoding="utf-8",
    )
    monkeypatch.setenv("DATA_DIR", str(data_dir))
    monkeypatch.delenv("COOKIES_FILE", raising=False)
    cfg_module.reload_config()

    assert cfg_module.config.cookies_file == local_cookies
    assert downloader_module.inspect_cookies_file()["youtube_auth"] is True


def test_admin_diagnostics_reports_cookies_and_js_runtime(isolated_env) -> None:
    client, _, _ = isolated_env
    cfg_module.config.cookies_file.write_text(
        "# Netscape HTTP Cookie File\n"
        ".youtube.com\tTRUE\t/\tTRUE\t2147483647\tLOGIN_INFO\tdiag_yt\n",
        encoding="utf-8",
    )

    login = client.post("/api/admin/login", json={"password": "test-secret-pw"})
    assert login.status_code == 200

    res = client.get("/api/admin/settings")
    assert res.status_code == 200
    diag = res.json()["diagnostics"]
    assert diag["cookies_exists"] is True
    assert diag["cookies_valid"] is True
    assert diag["cookies_count"] == 1
    assert diag["cookies_youtube_auth"] is True
    assert diag["cookies_bilibili_auth"] is False
    assert diag["cookies_error"] is None
    assert "js_runtime" in diag
    assert isinstance(diag["js_runtime_supported"], bool)
