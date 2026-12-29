from __future__ import annotations

import asyncio
import hashlib
import os
import secrets
from pathlib import Path
from urllib.parse import urljoin

import httpx

from .url_validator import URLValidationError, validate_media_url_async

_inflight_fetches: dict[tuple[str, int, str], asyncio.Task[tuple[bytes, str] | None]] = {}

MAX_COVER_BYTES = 5 * 1024 * 1024
MAX_REDIRECTS = 3

ALLOWED_IMAGE_TYPES: dict[str, tuple[str, str]] = {
    "image/jpeg": ("jpg", "image/jpeg"),
    "image/jpg": ("jpg", "image/jpeg"),
    "image/png": ("png", "image/png"),
    "image/webp": ("webp", "image/webp"),
    "image/avif": ("avif", "image/avif"),
    "image/gif": ("gif", "image/gif"),
}

EXT_TO_MIME: dict[str, str] = {
    "jpg": "image/jpeg",
    "png": "image/png",
    "webp": "image/webp",
    "avif": "image/avif",
    "gif": "image/gif",
}


def covers_dir(data_dir: Path) -> Path:
    return Path(data_dir) / "covers"


def delete_cached_covers(data_dir: Path, song_id: int) -> None:
    root = covers_dir(data_dir)
    if not root.is_dir():
        return
    for item in root.glob(f"{song_id}_*.*"):
        try:
            item.unlink()
        except OSError:
            pass


def _sniff_image_type(head: bytes) -> tuple[str, str] | None:
    if len(head) >= 3 and head[:3] == b"\xff\xd8\xff":
        return ("jpg", "image/jpeg")
    if len(head) >= 8 and head[:8] == b"\x89PNG\r\n\x1a\n":
        return ("png", "image/png")
    if len(head) >= 12 and head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return ("webp", "image/webp")
    if len(head) >= 6 and head[:6] in (b"GIF87a", b"GIF89a"):
        return ("gif", "image/gif")
    if len(head) >= 12 and head[4:12] in (b"ftypavif", b"ftypavis"):
        return ("avif", "image/avif")
    return None


def _read_existing_cache(root: Path, song_id: int, url_hash: str) -> tuple[bytes, str] | None:
    if not root.is_dir():
        return None
    for ext, mime in EXT_TO_MIME.items():
        candidate = root / f"{song_id}_{url_hash}.{ext}"
        if candidate.is_file() and candidate.stat().st_size > 0:
            try:
                return candidate.read_bytes(), mime
            except OSError:
                continue
    return None


async def _fetch_and_cache(
    data_dir: Path,
    song_id: int,
    initial_url: str,
    url_hash: str,
    allow_private: bool,
    transport: httpx.AsyncBaseTransport | None,
) -> tuple[bytes, str] | None:
    root = covers_dir(data_dir)
    cached = _read_existing_cache(root, song_id, url_hash)
    if cached is not None:
        return cached

    current_url = initial_url
    headers = {
        "User-Agent": (
            "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
            "(KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36"
        ),
        "Accept": "image/avif,image/webp,image/png,image/jpeg,*/*",
    }

    async with httpx.AsyncClient(
        timeout=8.0,
        follow_redirects=False,
        transport=transport,
        headers=headers,
    ) as client:
        for _ in range(MAX_REDIRECTS + 1):
            try:
                async with client.stream("GET", current_url) as resp:
                    if resp.status_code in {301, 302, 303, 307, 308}:
                        location = resp.headers.get("location", "").strip()
                        if not location:
                            return None
                        resolved = urljoin(current_url, location)
                        try:
                            current_url, _, _ = await validate_media_url_async(
                                resolved, allow_private=allow_private
                            )
                        except URLValidationError:
                            return None
                        continue

                    if resp.status_code != 200:
                        return None

                    raw_ct = resp.headers.get("content-type", "").split(";", 1)[0].strip().lower()
                    if raw_ct == "image/svg+xml":
                        return None

                    content_len_hdr = resp.headers.get("content-length")
                    if content_len_hdr and content_len_hdr.isdigit():
                        if int(content_len_hdr) > MAX_COVER_BYTES:
                            return None

                    buf = bytearray()
                    async for chunk in resp.aiter_bytes(65536):
                        buf.extend(chunk)
                        if len(buf) > MAX_COVER_BYTES:
                            return None

                    data = bytes(buf)
                    if not data:
                        return None

                    resolved_type = ALLOWED_IMAGE_TYPES.get(raw_ct)
                    if resolved_type is None:
                        if raw_ct in {"", "application/octet-stream", "binary/octet-stream"}:
                            resolved_type = _sniff_image_type(data)
                        else:
                            return None

                    if resolved_type is None:
                        return None

                    ext, mime = resolved_type
                    root.mkdir(parents=True, exist_ok=True)
                    delete_cached_covers(data_dir, song_id)
                    target_path = root / f"{song_id}_{url_hash}.{ext}"
                    tmp_path = root / f".tmp_{song_id}_{os.getpid()}_{secrets.token_hex(4)}.{ext}"
                    try:
                        tmp_path.write_bytes(data)
                        tmp_path.replace(target_path)
                    except OSError:
                        try:
                            tmp_path.unlink()
                        except OSError:
                            pass
                        raise
                    return data, mime
            except httpx.HTTPError:
                return None

    return None


async def get_or_fetch_cover(
    data_dir: Path,
    song_id: int,
    thumbnail_url: str,
    *,
    allow_private: bool = False,
    transport: httpx.AsyncBaseTransport | None = None,
) -> tuple[bytes, str] | None:
    """Validate, fetch, cache, and return `(bytes, mime_type)` for a song thumbnail URL."""
    raw = (thumbnail_url or "").strip()
    if not raw:
        return None

    try:
        current_url, _, _ = await validate_media_url_async(raw, allow_private=allow_private)
    except URLValidationError:
        return None

    url_hash = hashlib.sha256(current_url.encode("utf-8")).hexdigest()[:12]
    root = covers_dir(data_dir)
    cached = _read_existing_cache(root, song_id, url_hash)
    if cached is not None:
        return cached

    if transport is not None:
        try:
            return await _fetch_and_cache(
                data_dir, song_id, current_url, url_hash, allow_private, transport
            )
        except Exception:
            return None

    # Coalesce concurrent fetches of the same cover (same data dir / song / URL)
    # so N simultaneous requests result in a single upstream fetch and write.
    key = (str(data_dir), song_id, url_hash)
    inflight = _inflight_fetches.get(key)
    if inflight is None:
        async def _runner() -> tuple[bytes, str] | None:
            try:
                return await _fetch_and_cache(
                    data_dir, song_id, current_url, url_hash, allow_private, None
                )
            except Exception:
                return None

        inflight = asyncio.ensure_future(_runner())
        _inflight_fetches[key] = inflight

        def _clear(task: asyncio.Task[tuple[bytes, str] | None]) -> None:
            if _inflight_fetches.get(key) is task:
                _inflight_fetches.pop(key, None)

        inflight.add_done_callback(_clear)

    try:
        return await asyncio.shield(inflight)
    except asyncio.CancelledError:
        raise
    except Exception:
        return None
