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
from app import main as main_module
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


def test_probe_opts_enable_js_runtimes_and_tolerate_no_formats(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cookies_file = tmp_path / "cookies.txt"
    cookies_file.write_text("# Netscape HTTP Cookie File\n", encoding="utf-8")
    monkeypatch.setenv("COOKIES_FILE", str(cookies_file))
    cfg_module.reload_config()

    captured_opts: dict = {}

    class FakeYoutubeDL:
        def __init__(self, opts: dict) -> None:
            captured_opts.update(opts)

        def __enter__(self) -> "FakeYoutubeDL":
            return self

        def __exit__(self, *args) -> None:
            pass

        def extract_info(self, url: str, download: bool = True) -> dict:
            return {"title": "Test Video", "duration": 177, "webpage_url": url}

    monkeypatch.setattr(downloader_module.yt_dlp, "YoutubeDL", FakeYoutubeDL)

    meta = downloader_module._extract_metadata_sync(
        "https://www.youtube.com/watch?v=dHXC_ahjtEE"
    )

    assert meta["title"] == "Test Video"
    assert meta["duration"] == 177
    assert "deno" in captured_opts["js_runtimes"]
    assert "node" in captured_opts["js_runtimes"]
    assert captured_opts["ignore_no_formats_error"] is True


def test_sliding_window_rate_limiter_prunes_expired_and_caps_keys(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    now = [100.0]
    monkeypatch.setattr(main_module.time, "monotonic", lambda: now[0])
    limiter = main_module._SlidingWindowRateLimiter(max_requests=2, window_sec=10.0, max_keys=2)

    assert limiter.consume("a") is True
    assert limiter.consume("a") is True
    assert limiter.consume("a") is False
    assert limiter.consume("b") is True
    now[0] = 105.0
    assert limiter.consume("c") is True
    assert len(limiter._hits) <= 2

    now[0] = 116.0
    assert limiter.consume("a") is True
    assert len(limiter._hits) <= 2


def test_spoofed_forwarded_for_cannot_bypass_rate_limit(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    data_dir = tmp_path / "data"
    download_dir = tmp_path / "downloads"
    data_dir.mkdir(parents=True, exist_ok=True)
    download_dir.mkdir(parents=True, exist_ok=True)

    monkeypatch.setenv("DATA_DIR", str(data_dir))
    monkeypatch.setenv("DOWNLOAD_DIR", str(download_dir))
    monkeypatch.setenv("COOKIES_FILE", str(tmp_path / "cookies.txt"))
    monkeypatch.setenv("ADMIN_PASSWORD", "rate-limit-pw")
    monkeypatch.setenv("ADMIN_SECRET_KEY", "rate-limit-secret-key-0123456789abcdef")
    monkeypatch.setenv("ALLOW_PRIVATE_URLS", "false")
    monkeypatch.setenv("RATE_LIMIT_PER_10MIN", "2")

    cfg_module.reload_config()
    app = create_app()
    with TestClient(app) as client:
        for i in range(2):
            res = client.post(
                "/api/songs",
                json={
                    "url": f"https://www.youtube.com/watch?v=rateLimit{i:02d}",
                    "title": f"Song {i}",
                    "requester": "小明",
                },
                headers={"X-Forwarded-For": f"198.51.100.{i}, 203.0.113.7"},
            )
            assert res.status_code == 201

        # Varying the client-controlled leading XFF entry must not reset the bucket;
        # the rightmost entry (appended by the proxy) is the real client address.
        blocked = client.post(
            "/api/songs",
            json={
                "url": "https://www.youtube.com/watch?v=rateLimit99",
                "title": "Blocked",
                "requester": "小明",
            },
            headers={"X-Forwarded-For": "198.51.100.99, 203.0.113.7"},
        )
        assert blocked.status_code == 429

        # X-Real-IP (overwritten by Nginx) takes precedence over X-Forwarded-For.
        other = client.post(
            "/api/songs",
            json={
                "url": "https://www.youtube.com/watch?v=rateLimit88",
                "title": "Other IP",
                "requester": "小明",
            },
            headers={
                "X-Real-IP": "203.0.113.8",
                "X-Forwarded-For": "198.51.100.1, 203.0.113.7",
            },
        )
        assert other.status_code == 201


def test_admin_login_failures_rate_limited_and_reset_on_success(isolated_env) -> None:
    client, _, _ = isolated_env

    for _ in range(9):
        assert client.post("/api/admin/login", json={"password": "wrong"}).status_code == 401

    # Successful login resets the failure counter for this IP.
    ok = client.post("/api/admin/login", json={"password": "test-secret-pw"})
    assert ok.status_code == 200

    for _ in range(10):
        assert client.post("/api/admin/login", json={"password": "wrong"}).status_code == 401

    blocked = client.post("/api/admin/login", json={"password": "test-secret-pw"})
    assert blocked.status_code == 429


def test_database_transition_song_status_is_atomic_under_concurrency(tmp_path: Path) -> None:
    from app.database import Database

    db = Database(tmp_path / "atomic.db")
    db.init_db()
    try:
        song = db.create_song(
            url="https://www.youtube.com/watch?v=atomicTest",
            normalized_url="https://youtube.com/watch?v=atomicTest",
            title="Atomic",
            requester="Tester",
        )
        results: list[dict | None] = []
        barrier = threading.Barrier(2)

        def worker() -> None:
            barrier.wait()
            results.append(
                db.transition_song_status(song["id"], {"pending"}, status="queued")
            )

        threads = [threading.Thread(target=worker) for _ in range(2)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()

        assert sum(1 for r in results if r is not None) == 1
        current = db.get_song(song["id"])
        assert current is not None and current["status"] == "queued"
    finally:
        db.close()


def test_delete_song_blocks_downloading_status_atomically(isolated_env) -> None:
    client, _, _ = isolated_env
    db = client.app.state.db

    song = db.create_song(
        url="https://www.youtube.com/watch?v=deleteRace",
        normalized_url="https://youtube.com/watch?v=deleteRace",
        title="Racing Delete",
        requester="Tester",
    )
    db.update_song(song["id"], status="downloading")

    assert db.delete_song(song["id"], disallowed_statuses=("downloading",)) is None
    assert db.get_song(song["id"]) is not None

    login = client.post("/api/admin/login", json={"password": "test-secret-pw"})
    assert login.status_code == 200
    res = client.delete(f"/api/admin/songs/{song['id']}")
    assert res.status_code == 409
    assert client.get(f"/api/songs/{song['id']}").status_code == 200


def test_concurrent_approve_only_one_succeeds(isolated_env, monkeypatch: pytest.MonkeyPatch) -> None:
    client, _, _ = isolated_env

    async def _noop_enqueue(song_id: int) -> None:
        return None

    monkeypatch.setattr(client.app.state.downloader, "enqueue", _noop_enqueue)

    create = client.post(
        "/api/songs",
        json={
            "url": "https://www.youtube.com/watch?v=approveRace",
            "title": "Approve Race",
            "requester": "Tester",
        },
    )
    assert create.status_code == 201
    song_id = create.json()["song"]["id"]
    assert client.post("/api/admin/login", json={"password": "test-secret-pw"}).status_code == 200

    statuses: list[int] = []
    barrier = threading.Barrier(2)

    def worker() -> None:
        barrier.wait()
        res = client.post(f"/api/admin/songs/{song_id}/approve", json={"format": "mp3"})
        statuses.append(res.status_code)

    threads = [threading.Thread(target=worker) for _ in range(2)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()

    assert sorted(statuses) == [200, 409]


def test_validate_media_url_async_runs_in_worker_thread(monkeypatch: pytest.MonkeyPatch) -> None:
    import asyncio

    from app import url_validator

    main_thread = threading.get_ident()
    seen_threads: list[int] = []

    def fake_validate(raw_url: str, allow_private: bool = False):
        seen_threads.append(threading.get_ident())
        return (raw_url, raw_url, "Test")

    monkeypatch.setattr(url_validator, "validate_media_url", fake_validate)

    result = asyncio.run(
        url_validator.validate_media_url_async("https://example.com/song", True)
    )

    assert result == ("https://example.com/song", "https://example.com/song", "Test")
    assert seen_threads and seen_threads[0] != main_thread


def test_submit_rejects_duration_over_max_duration_sec(isolated_env) -> None:
    client, _, _ = isolated_env
    assert client.post("/api/admin/login", json={"password": "test-secret-pw"}).status_code == 200
    patch = client.patch("/api/admin/settings", json={"max_duration_sec": 100})
    assert patch.status_code == 200

    too_long = client.post(
        "/api/songs",
        json={
            "url": "https://www.youtube.com/watch?v=durationTooLong",
            "title": "Too Long",
            "duration": 150,
            "requester": "小明",
        },
    )
    assert too_long.status_code == 422
    assert "时长" in too_long.json()["detail"]

    ok = client.post(
        "/api/songs",
        json={
            "url": "https://www.youtube.com/watch?v=durationOk",
            "title": "Just Right",
            "duration": 90,
            "requester": "小明",
        },
    )
    assert ok.status_code == 201

    # 0 disables the limit entirely
    assert client.patch("/api/admin/settings", json={"max_duration_sec": 0}).status_code == 200
    unlimited = client.post(
        "/api/songs",
        json={
            "url": "https://www.youtube.com/watch?v=durationUnlimited",
            "title": "Unlimited",
            "duration": 5000,
            "requester": "小明",
        },
    )
    assert unlimited.status_code == 201


def test_extract_metadata_reports_format_availability(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cookies_file = tmp_path / "cookies.txt"
    cookies_file.write_text("# Netscape HTTP Cookie File\n", encoding="utf-8")
    monkeypatch.setenv("COOKIES_FILE", str(cookies_file))
    cfg_module.reload_config()

    info_to_return: dict = {}

    class FakeYoutubeDL:
        def __init__(self, opts: dict) -> None:
            pass

        def __enter__(self) -> "FakeYoutubeDL":
            return self

        def __exit__(self, *args) -> None:
            pass

        def extract_info(self, url: str, download: bool = True) -> dict:
            return dict(info_to_return, webpage_url=url)

    monkeypatch.setattr(downloader_module.yt_dlp, "YoutubeDL", FakeYoutubeDL)

    info_to_return = {"title": "Empty", "duration": 10, "formats": []}
    empty_meta = downloader_module._extract_metadata_sync(
        "https://www.youtube.com/watch?v=noFormats"
    )
    assert empty_meta["has_formats"] is False
    assert empty_meta["format_count"] == 0

    info_to_return = {"title": "Has", "duration": 10, "formats": [{"format_id": "1"}]}
    present_meta = downloader_module._extract_metadata_sync(
        "https://www.youtube.com/watch?v=hasFormats"
    )
    assert present_meta["has_formats"] is True
    assert present_meta["format_count"] == 1

    info_to_return = {"title": "Unknown", "duration": 10}
    unknown_meta = downloader_module._extract_metadata_sync(
        "https://www.youtube.com/watch?v=unknownFormats"
    )
    assert unknown_meta["has_formats"] is None


def test_diagnostics_reports_js_runtime(isolated_env, monkeypatch: pytest.MonkeyPatch) -> None:
    client, _, _ = isolated_env
    assert client.post("/api/admin/login", json={"password": "test-secret-pw"}).status_code == 200

    def fake_which(name: str):
        if name == "deno":
            return "/usr/local/bin/deno"
        if name == "ffmpeg":
            return "/usr/bin/ffmpeg"
        return None

    monkeypatch.setattr(main_module.shutil, "which", fake_which)
    diag = client.get("/api/admin/settings").json()["diagnostics"]
    assert diag["deno_available"] is True
    assert diag["nodejs_available"] is False
    assert diag["js_runtime"] == "deno"

    def node_only_which(name: str):
        if name == "node":
            return "/usr/bin/node"
        if name == "ffmpeg":
            return "/usr/bin/ffmpeg"
        return None

    monkeypatch.setattr(main_module.shutil, "which", node_only_which)
    diag_node = client.get("/api/admin/settings").json()["diagnostics"]
    assert diag_node["deno_available"] is False
    assert diag_node["js_runtime"] == "node"

    def none_which(name: str):
        return "/usr/bin/ffmpeg" if name == "ffmpeg" else None

    monkeypatch.setattr(main_module.shutil, "which", none_which)
    diag_none = client.get("/api/admin/settings").json()["diagnostics"]
    assert diag_none["js_runtime"] == "none"


def test_url_normalization_dedupes_youtube_and_strips_tracking_params() -> None:
    from app.url_validator import validate_media_url

    _, norm_short, platform = validate_media_url(
        "https://youtu.be/dQw4w9WgXcQ?t=30&si=abc", allow_private=True
    )
    _, norm_watch, _ = validate_media_url(
        "https://www.youtube.com/watch?v=dQw4w9WgXcQ&utm_source=share&feature=shared",
        allow_private=True,
    )
    _, norm_music, _ = validate_media_url(
        "https://music.youtube.com/watch?v=dQw4w9WgXcQ&list=RD", allow_private=True
    )
    assert platform == "YouTube"
    assert norm_short == norm_watch == norm_music == "https://youtube.com/watch?v=dQw4w9WgXcQ"

    _, norm_p1, _ = validate_media_url(
        "https://www.bilibili.com/video/BV1xx?p=1&spm_id_from=333.999", allow_private=True
    )
    _, norm_p2, _ = validate_media_url(
        "https://www.bilibili.com/video/BV1xx?p=2&vd_source=xyz", allow_private=True
    )
    assert norm_p1 != norm_p2
    assert "p=1" in norm_p1 and "spm_id_from" not in norm_p1
    assert "p=2" in norm_p2 and "vd_source" not in norm_p2

    _, norm_sorted, _ = validate_media_url(
        "https://example.com/x?b=2&a=1&utm_medium=z", allow_private=True
    )
    assert norm_sorted.endswith("/x?a=1&b=2")


def test_youtube_short_link_dedupes_with_watch_url(isolated_env) -> None:
    client, _, _ = isolated_env
    first = client.post(
        "/api/songs",
        json={"url": "https://youtu.be/dQw4w9WgXcQ", "title": "Dedupe", "requester": "A"},
    )
    assert first.status_code == 201
    dup = client.post(
        "/api/songs",
        json={
            "url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ&si=tracking",
            "title": "Dedupe",
            "requester": "B",
        },
    )
    assert dup.status_code == 409


def test_database_read_connection_is_query_only_and_sees_writes(tmp_path: Path) -> None:
    import sqlite3

    from app.database import Database

    db = Database(tmp_path / "rw.db")
    db.init_db()
    try:
        song = db.create_song(
            url="https://example.com/1",
            normalized_url="https://example.com/1",
            title="Original",
            requester="Tester",
        )
        read_conn = db._get_read_conn()
        assert read_conn is not db._get_conn()
        with pytest.raises(sqlite3.OperationalError):
            read_conn.execute(
                "UPDATE song_requests SET status = 'failed' WHERE id = ?",
                (song["id"],),
            )
        # A fresh read connection must observe committed writes (WAL).
        db.update_song(song["id"], title="Updated")
        assert db.get_song(song["id"])["title"] == "Updated"
        assert db.list_songs(q="Updated")["total"] == 1
        assert db.list_songs(status="pending")["total"] == 1
    finally:
        db.close()
    assert db._read_conns == []


def test_event_bus_publish_defers_worker_thread_publish_to_loop() -> None:
    import asyncio

    from app.events import EventBus

    async def scenario() -> str:
        bus = EventBus()
        stream = bus.subscribe()
        first = await stream.__anext__()
        assert first.startswith("event: connected")

        loop = asyncio.get_running_loop()
        scheduled: list[tuple] = []
        original = loop.call_soon_threadsafe

        def spy(callback, *args, **kwargs):
            scheduled.append((callback, args))
            return original(callback, *args, **kwargs)

        loop.call_soon_threadsafe = spy
        await asyncio.to_thread(bus.publish, "song_lyrics_updated", {"song_id": 7})
        assert scheduled, "publish from a worker thread must hop to the loop thread"
        event = await asyncio.wait_for(stream.__anext__(), timeout=2.0)
        await stream.aclose()
        return event

    event = asyncio.run(scenario())
    assert "event: song_lyrics_updated" in event
    assert '"song_id":7' in event


def test_youtube_path_variants_normalize_to_same_watch_url() -> None:
    from app.url_validator import validate_media_url

    expected = "https://youtube.com/watch?v=dQw4w9WgXcQ"
    for url in (
        "https://www.youtube.com/shorts/dQw4w9WgXcQ",
        "https://www.youtube.com/embed/dQw4w9WgXcQ?si=abc",
        "https://www.youtube.com/live/dQw4w9WgXcQ?feature=share",
        "https://www.youtube.com/v/dQw4w9WgXcQ",
        "https://m.youtube.com/shorts/dQw4w9WgXcQ",
        "https://music.youtube.com/shorts/dQw4w9WgXcQ",
    ):
        _, normalized, platform = validate_media_url(url, allow_private=True)
        assert normalized == expected, url
        assert platform == "YouTube"
