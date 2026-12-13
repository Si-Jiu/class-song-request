from __future__ import annotations

import base64
import json
import zlib
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app import config as cfg_module
from app.lyrics.decrypters import KRC_XOR_KEY
from app.lyrics.parsers import parse_krc, parse_lrc
from app.lyrics.providers.base import LyricCandidate, ProviderLyricsResult
from app.main import create_app


class _MockQQProvider:
    name = "qq"

    def __init__(self) -> None:
        self.search_calls = 0

    async def search(self, client, query: str, *, artist: str = "", duration_ms=None, limit: int = 8):
        self.search_calls += 1
        return [
            LyricCandidate(
                provider="qq",
                candidate_id="0039MnYb0qxYhV:1024",
                title="晴天",
                artist="周杰伦",
                album="叶惠美",
                duration_ms=269000,
                has_syllable_hint=True,
            )
        ]

    async def fetch(self, client, candidate_id: str, extra=None):
        return ProviderLyricsResult(
            provider="qq",
            parsed=parse_krc("[28450,2000]<0,400,0>故<400,500,0>事"),
            raw_lyrics="[28450,2000]<0,400,0>故<400,500,0>事",
            matched_title="晴天",
            matched_artist="周杰伦",
            matched_duration_ms=269000,
        )


class _MockLrclibProvider:
    name = "lrclib"

    async def search(self, client, query: str, *, artist: str = "", duration_ms=None, limit: int = 8):
        return [
            LyricCandidate(
                provider="lrclib",
                candidate_id="99",
                title="晴天",
                artist="周杰伦",
                duration_ms=269000,
                has_syllable_hint=False,
            )
        ]

    async def fetch(self, client, candidate_id: str, extra=None):
        return ProviderLyricsResult(
            provider="lrclib",
            parsed=parse_lrc("[00:10.00]普通LRC第一行\n[00:15.00]普通LRC第二行"),
            raw_lyrics="[00:10.00]普通LRC第一行\n[00:15.00]普通LRC第二行",
            matched_title="晴天",
            matched_artist="周杰伦",
            matched_duration_ms=269000,
        )


@pytest.fixture()
def lyrics_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    data_dir = tmp_path / "data"
    download_dir = tmp_path / "downloads"
    data_dir.mkdir(parents=True, exist_ok=True)
    download_dir.mkdir(parents=True, exist_ok=True)

    monkeypatch.setenv("DATA_DIR", str(data_dir))
    monkeypatch.setenv("DOWNLOAD_DIR", str(download_dir))
    monkeypatch.setenv("COOKIES_FILE", str(tmp_path / "cookies.txt"))
    monkeypatch.setenv("ADMIN_PASSWORD", "lyrics-admin-pw")
    monkeypatch.setenv("ADMIN_SECRET_KEY", "lyrics-secret-key-0123456789abcdef")
    monkeypatch.setenv("ALLOW_PRIVATE_URLS", "false")
    monkeypatch.setenv("RATE_LIMIT_PER_10MIN", "50")

    cfg_module.reload_config()
    app = create_app()
    mock_qq = _MockQQProvider()
    mock_lrclib = _MockLrclibProvider()
    app.state.lyrics.providers = [mock_qq, mock_lrclib]
    app.state.lyrics._provider_map = {"qq": mock_qq, "lrclib": mock_lrclib}

    with TestClient(app) as client:
        yield client, app, mock_qq


def test_readonly_player_route_and_admin_auth_boundaries(lyrics_env) -> None:
    client, _, mock_qq = lyrics_env

    # 404 for unknown song
    assert client.get("/api/songs/99999/lyrics").status_code == 404

    res = client.post(
        "/api/songs",
        json={
            "url": "https://www.bilibili.com/video/BV1testLyrics",
            "title": "【Hi-Res】周杰伦 - 晴天 (官方MV)",
            "duration": 269,
            "requester": "小明",
        },
    )
    assert res.status_code == 201
    song_id = res.json()["song"]["id"]

    # Read-only player endpoint must NOT hit external providers
    ro = client.get(f"/api/songs/{song_id}/lyrics")
    assert ro.status_code == 200
    assert ro.json()["lyrics"]["status"] == "none"
    assert ro.json()["lyrics"]["lines"] == []
    assert mock_qq.search_calls == 0

    # All admin lyrics endpoints require authentication
    assert client.get(f"/api/admin/songs/{song_id}/lyrics/search").status_code == 401
    assert (
        client.get(
            f"/api/admin/songs/{song_id}/lyrics/preview",
            params={"provider": "qq", "candidate_id": "0039MnYb0qxYhV:1024"},
        ).status_code
        == 401
    )
    assert client.post(f"/api/admin/songs/{song_id}/lyrics/auto").status_code == 401
    assert client.put(f"/api/admin/songs/{song_id}/lyrics", json={"raw_text": "hello"}).status_code == 401
    assert client.patch(f"/api/admin/songs/{song_id}/lyrics/offset", json={"offset_ms": 100}).status_code == 401
    assert client.delete(f"/api/admin/songs/{song_id}/lyrics").status_code == 401


def test_admin_search_preview_apply_import_offset_and_delete(lyrics_env) -> None:
    client, _, _ = lyrics_env

    res = client.post(
        "/api/songs",
        json={
            "url": "https://www.bilibili.com/video/BV1testAdminFlow",
            "title": "周杰伦 - 晴天 (Live)",
            "duration": 269,
            "requester": "小红",
        },
    )
    assert res.status_code == 201
    song_id = res.json()["song"]["id"]

    login = client.post("/api/admin/login", json={"password": "lyrics-admin-pw"})
    assert login.status_code == 200

    # Search candidates
    search_res = client.get(f"/api/admin/songs/{song_id}/lyrics/search")
    assert search_res.status_code == 200
    candidates = search_res.json()["candidates"]
    assert len(candidates) == 2
    assert candidates[0]["provider"] == "qq"

    # Preview does not persist
    prev_res = client.get(
        f"/api/admin/songs/{song_id}/lyrics/preview",
        params={"provider": "lrclib", "candidate_id": "99"},
    )
    assert prev_res.status_code == 200
    assert prev_res.json()["preview"]["source"] == "lrclib"
    assert client.get(f"/api/songs/{song_id}/lyrics").json()["lyrics"]["status"] == "none"

    # Auto match saves syllable QQ result
    auto_res = client.post(f"/api/admin/songs/{song_id}/lyrics/auto")
    assert auto_res.status_code == 200
    assert auto_res.json()["lyrics"]["source"] == "qq"
    assert auto_res.json()["lyrics"]["is_syllable"] is True

    # Apply lrclib candidate explicitly
    apply_res = client.put(
        f"/api/admin/songs/{song_id}/lyrics",
        json={"provider": "lrclib", "candidate_id": "99", "offset_ms": 250},
    )
    assert apply_res.status_code == 200
    assert apply_res.json()["lyrics"]["source"] == "lrclib"
    assert apply_res.json()["lyrics"]["offset_ms"] == 250

    # Import TTML and verify persistence
    ttml = (
        '<tt xmlns="http://www.w3.org/ns/ttml">'
        '<body><div><p begin="00:01.000" end="00:03.000">'
        '<span begin="00:01.000" end="00:02.000">Hi</span>'
        '</p></div></body></tt>'
    )
    imp_res = client.put(
        f"/api/admin/songs/{song_id}/lyrics",
        json={"raw_text": ttml, "filename": "song.ttml", "format_hint": "ttml", "offset_ms": -100},
    )
    assert imp_res.status_code == 200
    assert imp_res.json()["lyrics"]["format"] == "ttml"
    assert imp_res.json()["lyrics"]["offset_ms"] == -100

    # Import encrypted binary .krc via Base64
    raw_krc = "[0,1000]<0,500,0>手<500,500,0>动"
    compressed = zlib.compress(raw_krc.encode("utf-8"))
    encrypted = b"krc1" + bytes(compressed[i] ^ KRC_XOR_KEY[i % len(KRC_XOR_KEY)] for i in range(len(compressed)))
    krc_res = client.put(
        f"/api/admin/songs/{song_id}/lyrics",
        json={
            "raw_base64": base64.b64encode(encrypted).decode("ascii"),
            "filename": "track.krc",
        },
    )
    assert krc_res.status_code == 200
    assert krc_res.json()["lyrics"]["format"] == "krc"

    # Corrupted binary krc -> 422 (never 500)
    bad_res = client.put(
        f"/api/admin/songs/{song_id}/lyrics",
        json={
            "raw_base64": base64.b64encode(b"krc1corrupted").decode("ascii"),
            "filename": "bad.krc",
        },
    )
    assert bad_res.status_code == 422

    # Offset bounds & update
    assert (
        client.patch(f"/api/admin/songs/{song_id}/lyrics/offset", json={"offset_ms": 50000}).status_code
        == 422
    )
    off_res = client.patch(f"/api/admin/songs/{song_id}/lyrics/offset", json={"offset_ms": 300})
    assert off_res.status_code == 200
    assert off_res.json()["lyrics"]["offset_ms"] == 300

    # Public read returns updated offset
    pub = client.get(f"/api/songs/{song_id}/lyrics").json()["lyrics"]
    assert pub["offset_ms"] == 300
    assert pub["format"] == "krc"

    # Settings toggle auto_fetch_lyrics
    patch_set = client.patch("/api/admin/settings", json={"auto_fetch_lyrics": False})
    assert patch_set.status_code == 200
    assert patch_set.json()["settings"]["auto_fetch_lyrics"] is False

    # Delete lyrics
    del_lyr = client.delete(f"/api/admin/songs/{song_id}/lyrics")
    assert del_lyr.status_code == 200
    assert client.get(f"/api/songs/{song_id}/lyrics").json()["lyrics"]["status"] == "none"
    assert client.patch(f"/api/admin/songs/{song_id}/lyrics/offset", json={"offset_ms": 0}).status_code == 404
