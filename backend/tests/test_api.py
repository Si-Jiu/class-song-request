from __future__ import annotations

import functools
import http.server
import io
import re
import socketserver
import subprocess
import threading
import time
import wave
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


def _make_wav_bytes(seconds: float = 1.0, sample_rate: int = 8000) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(sample_rate)
        w.writeframes(b"\x00\x00" * int(sample_rate * seconds))
    return buf.getvalue()


def _make_mp3_bytes(tmp_path: Path) -> bytes:
    out = tmp_path / "fixture.mp3"
    subprocess.run(
        [
            "ffmpeg",
            "-nostdin",
            "-y",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=1",
            "-c:a",
            "libmp3lame",
            "-b:a",
            "192k",
            str(out),
        ],
        check=True,
        capture_output=True,
    )
    return out.read_bytes()


def test_admin_upload_audio_mixed_pipeline_auth_and_cleanup(
    isolated_env,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _, download_dir = isolated_env
    wav_bytes = _make_wav_bytes(1.0)

    unauth = client.post(
        "/api/admin/songs/upload",
        data={"title": "未登录"},
        files={"file": ("a.wav", wav_bytes, "audio/wav")},
    )
    assert unauth.status_code == 401

    unauth_malformed = client.post(
        "/api/admin/songs/upload",
        content=b"--x\r\nbroken",
        headers={"content-type": "multipart/form-data; boundary=x"},
    )
    assert unauth_malformed.status_code == 401

    assert client.post("/api/admin/login", json={"password": "test-secret-pw"}).status_code == 200

    lyric_calls: list[int] = []

    async def fake_auto_match(song, respect_manual_override=True):
        lyric_calls.append(song["id"])
        return None

    monkeypatch.setattr(client.app.state.lyrics, "auto_match_and_save", fake_auto_match)

    res = client.post(
        "/api/admin/songs/upload",
        data={"title": "本地测试", "artist": "测试歌手", "requester": "管理员", "message": "hi"},
        files={"file": ("测试.WAV", wav_bytes, "audio/wav")},
    )
    assert res.status_code == 201
    song = res.json()["song"]
    assert song["status"] == "completed"
    assert song["format"] == "mp3"
    assert song["platform"] == "本地上传"
    assert song["url"].startswith("local://upload/")
    assert song["file_name"] == f"{song['id']:04d}_本地测试.mp3"
    assert song["duration"] == 1
    file_path = download_dir / song["file_name"]
    assert file_path.is_file()

    file_res = client.get(f"/api/songs/{song['id']}/file")
    assert file_res.status_code == 200
    assert file_res.headers["content-type"].startswith("audio/mpeg")
    assert len(file_res.content) > 0

    for _ in range(40):
        if song["id"] in lyric_calls:
            break
        time.sleep(0.05)
    assert song["id"] in lyric_calls

    mp3_bytes = _make_mp3_bytes(tmp_path)
    res2 = client.post(
        "/api/admin/songs/upload",
        data={"title": "原样保存", "requester": "  "},
        files={"file": ("原始 名称.mp3", mp3_bytes, "audio/mpeg")},
    )
    assert res2.status_code == 201
    song2 = res2.json()["song"]
    assert song2["format"] == "mp3"
    assert song2["requester"] == "管理员"
    assert (download_dir / song2["file_name"]).read_bytes() == mp3_bytes

    res3 = client.post(
        "/api/admin/songs/upload",
        data={"title": "a/b:c"},
        files={"file": ("x.mp3", mp3_bytes, "audio/mpeg")},
    )
    assert res3.status_code == 201
    song3 = res3.json()["song"]
    assert "/" not in song3["file_name"] and ":" not in song3["file_name"]
    assert (download_dir / song3["file_name"]).is_file()

    # 非法扩展名 / 伪装音频 / 空白标题 / 缺失标题
    assert client.post(
        "/api/admin/songs/upload",
        data={"title": "x"},
        files={"file": ("a.txt", b"hello", "text/plain")},
    ).status_code == 400
    assert client.post(
        "/api/admin/songs/upload",
        data={"title": "x"},
        files={"file": ("a.flac", b"not audio data" * 50, "audio/flac")},
    ).status_code == 422
    disguised_mka = tmp_path / "disguised.mka"
    subprocess.run(
        [
            "ffmpeg",
            "-nostdin",
            "-y",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=1",
            "-c:a",
            "flac",
            str(disguised_mka),
        ],
        check=True,
        capture_output=True,
    )
    assert client.post(
        "/api/admin/songs/upload",
        data={"title": "容器伪装"},
        files={"file": ("a.flac", disguised_mka.read_bytes(), "audio/flac")},
    ).status_code == 422
    assert client.post(
        "/api/admin/songs/upload",
        data={"title": "   "},
        files={"file": ("ok.mp3", mp3_bytes, "audio/mpeg")},
    ).status_code == 422
    assert client.post(
        "/api/admin/songs/upload",
        files={"file": ("ok.mp3", mp3_bytes, "audio/mpeg")},
    ).status_code == 422

    count_before = client.get("/api/songs").json()["total"]
    monkeypatch.setattr(cfg_module.config, "max_filesize_mb", 1)
    big = client.post(
        "/api/admin/songs/upload",
        data={"title": "超大文件"},
        files={"file": ("big.mp3", b"0" * (1024 * 1024 + 1), "audio/mpeg")},
    )
    assert big.status_code == 413
    assert client.get("/api/songs").json()["total"] == count_before
    assert not list(download_dir.glob(".upload_*"))

    list_res = client.get("/api/songs", params={"q": "本地测试"})
    assert any(item["id"] == song["id"] for item in list_res.json()["items"])
    assert client.delete(f"/api/admin/songs/{song['id']}").status_code == 200
    assert not file_path.exists()
