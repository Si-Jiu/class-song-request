from __future__ import annotations

import asyncio
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from app import config as cfg_module
from app import cover_cache
from app.main import create_app

# Valid 1x1 red PNG
SAMPLE_PNG = (
    b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01"
    b"\x08\x02\x00\x00\x00\x90wS\xde\x00\x00\x00\x0cIDATx\x9cc\xf8\xcf\xc0"
    b"\x00\x00\x03\x01\x01\x00\x18\xdd\x8d\xb0\x00\x00\x00\x00IEND\xaeB`\x82"
)


@pytest.fixture()
def cover_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    data_dir = tmp_path / "data"
    download_dir = tmp_path / "downloads"
    data_dir.mkdir(parents=True, exist_ok=True)
    download_dir.mkdir(parents=True, exist_ok=True)

    monkeypatch.setenv("DATA_DIR", str(data_dir))
    monkeypatch.setenv("DOWNLOAD_DIR", str(download_dir))
    monkeypatch.setenv("COOKIES_FILE", str(tmp_path / "cookies.txt"))
    monkeypatch.setenv("ADMIN_PASSWORD", "cover-admin-pw")
    monkeypatch.setenv("ADMIN_SECRET_KEY", "cover-secret-key-0123456789abcdef")
    monkeypatch.setenv("ALLOW_PRIVATE_URLS", "false")
    monkeypatch.setenv("RATE_LIMIT_PER_10MIN", "50")

    cfg_module.reload_config()
    app = create_app()
    with TestClient(app) as client:
        yield client, app, data_dir


def test_cover_route_404_when_missing_or_blocked(cover_env) -> None:
    client, app, _ = cover_env

    assert client.get("/api/songs/99999/cover").status_code == 404

    song = app.state.db.create_song(
        url="https://www.bilibili.com/video/BV1noCover",
        normalized_url="https://bilibili.com/video/BV1noCover",
        title="No Cover",
        requester="Alice",
        thumbnail="",
    )
    assert client.get(f"/api/songs/{song['id']}/cover").status_code == 404

    private_song = app.state.db.create_song(
        url="https://www.bilibili.com/video/BV1privCover",
        normalized_url="https://bilibili.com/video/BV1privCover",
        title="Private Cover",
        requester="Bob",
        thumbnail="http://127.0.0.1:8080/secret.png",
    )
    assert client.get(f"/api/songs/{private_song['id']}/cover").status_code == 404


def test_cover_fetch_caches_on_disk_and_deletes_on_song_removal(
    cover_env,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, app, data_dir = cover_env
    upstream_calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal upstream_calls
        upstream_calls += 1
        return httpx.Response(
            200,
            headers={"content-type": "image/png"},
            content=SAMPLE_PNG,
        )

    transport = httpx.MockTransport(handler)
    real_get_or_fetch = cover_cache.get_or_fetch_cover

    async def patched_get_or_fetch(d_dir, s_id, thumb, *, allow_private=False, **_kwargs):
        return await real_get_or_fetch(
            d_dir,
            s_id,
            thumb,
            allow_private=allow_private,
            transport=transport,
        )

    monkeypatch.setattr("app.main.get_or_fetch_cover", patched_get_or_fetch)

    song = app.state.db.create_song(
        url="https://www.bilibili.com/video/BV1redCover",
        normalized_url="https://bilibili.com/video/BV1redCover",
        title="Red Cover Track",
        requester="Carol",
        thumbnail="https://i0.hdslb.com/bfs/archive/sample.png",
    )

    first = client.get(f"/api/songs/{song['id']}/cover")
    assert first.status_code == 200
    assert first.headers["content-type"].startswith("image/png")
    assert first.headers.get("x-content-type-options") == "nosniff"
    assert "max-age=86400" in first.headers.get("cache-control", "")
    assert first.content == SAMPLE_PNG
    assert upstream_calls == 1

    cached_files = list((data_dir / "covers").glob(f"{song['id']}_*.png"))
    assert len(cached_files) == 1

    # Second fetch must serve directly from disk cache without hitting upstream transport
    second = client.get(f"/api/songs/{song['id']}/cover")
    assert second.status_code == 200
    assert second.content == SAMPLE_PNG
    assert upstream_calls == 1

    login_res = client.post("/api/admin/login", json={"password": "cover-admin-pw"})
    assert login_res.status_code == 200

    del_res = client.delete(f"/api/admin/songs/{song['id']}?delete_file=false")
    assert del_res.status_code == 200
    assert list((data_dir / "covers").glob(f"{song['id']}_*.*")) == []


def test_cover_cache_blocks_svg_redirects_to_private_ip_and_oversized(tmp_path: Path) -> None:
    data_dir = tmp_path / "cache-data"

    def svg_handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            headers={"content-type": "image/svg+xml"},
            content=b"<svg xmlns='http://www.w3.org/2000/svg'></svg>",
        )

    svg_res = asyncio.run(
        cover_cache.get_or_fetch_cover(
            data_dir,
            1,
            "https://example.com/bad.svg",
            transport=httpx.MockTransport(svg_handler),
        )
    )
    assert svg_res is None

    def redirect_private_handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            302,
            headers={"location": "http://127.0.0.1/internal.png"},
        )

    redirect_res = asyncio.run(
        cover_cache.get_or_fetch_cover(
            data_dir,
            2,
            "https://example.com/redir.png",
            transport=httpx.MockTransport(redirect_private_handler),
        )
    )
    assert redirect_res is None

    def oversized_handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            headers={
                "content-type": "image/png",
                "content-length": str(cover_cache.MAX_COVER_BYTES + 1024),
            },
            content=b"\x89PNG\r\n\x1a\n" + b"a" * 32,
        )

    oversized_res = asyncio.run(
        cover_cache.get_or_fetch_cover(
            data_dir,
            3,
            "https://example.com/huge.png",
            transport=httpx.MockTransport(oversized_handler),
        )
    )
    assert oversized_res is None


def test_concurrent_cover_fetches_are_merged_and_write_without_race(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    data_dir = tmp_path / "cache-data"
    upstream_calls = 0

    class SlowTransport(httpx.AsyncBaseTransport):
        async def handle_async_request(self, _request: httpx.Request) -> httpx.Response:
            nonlocal upstream_calls
            upstream_calls += 1
            await asyncio.sleep(0.05)
            return httpx.Response(
                200,
                headers={"content-type": "image/png"},
                content=SAMPLE_PNG,
            )

    transport = SlowTransport()
    real_async_client = cover_cache.httpx.AsyncClient

    class InjectingClient(real_async_client):
        def __init__(self, *args, **kwargs):
            if kwargs.get("transport") is None:
                kwargs["transport"] = transport
            super().__init__(*args, **kwargs)

    monkeypatch.setattr(cover_cache.httpx, "AsyncClient", InjectingClient)

    async def run():
        return await asyncio.gather(
            *[
                cover_cache.get_or_fetch_cover(
                    data_dir,
                    7,
                    "https://example.com/cover.png",
                    allow_private=False,
                )
                for _ in range(5)
            ]
        )

    results = asyncio.run(run())

    assert all(result is not None for result in results)
    assert all(result[0] == SAMPLE_PNG for result in results)
    assert upstream_calls == 1
    files = list((data_dir / "covers").glob("7_*.png"))
    assert len(files) == 1
    assert list((data_dir / "covers").glob(".tmp_*")) == []
