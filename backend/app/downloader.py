from __future__ import annotations

import asyncio
import http.cookiejar
import io
import logging
import re
import time
from pathlib import Path
from typing import Any, Awaitable, Callable
from urllib.parse import urlsplit

import yt_dlp
from yt_dlp.cookies import YoutubeDLCookieJar

from . import config as cfg_module
from .database import Database, utc_now_iso
from .events import EventBus

logger = logging.getLogger("class-jukebox.downloader")

_IGNORED_TEMP_SUFFIXES = (".part", ".ytdl", ".temp", ".tmp", ".jpg", ".jpeg", ".webp", ".png", ".json", ".description")
_BILIBILI_DOMAINS = (
    "bilibili.com",
    "b23.tv",
    "bili2233.cn",
    "acg.tv",
    "bilibili.tv",
    "biliintl.com",
    "bilivideo.com",
    "bilivideo.cn",
)
_BILIBILI_HTTP_CHUNK_SIZE = 10 * 1024 * 1024


def _is_bilibili_url(url: str) -> bool:
    """Return True if the URL host belongs to Bilibili or its video CDNs."""
    try:
        host = (urlsplit(url).hostname or "").strip().lower().rstrip(".")
    except Exception:
        return False
    if not host:
        return False
    return any(host == domain or host.endswith(f".{domain}") for domain in _BILIBILI_DOMAINS)


def _platform_download_opts(url: str, platform: str = "") -> dict[str, Any]:
    """Return platform-specific yt-dlp downloader options.

    Bilibili overseas CDNs reject un-ranged (HTTP 567) or open-ended
    ``Range: bytes=0-`` (HTTP 403) requests; bounded chunks via
    ``http_chunk_size`` elicit HTTP 206 Partial Content across CDN nodes.
    """
    if platform == "Bilibili" or _is_bilibili_url(url):
        return {
            "http_chunk_size": _BILIBILI_HTTP_CHUNK_SIZE,
            "retries": 5,
            "fragment_retries": 5,
        }
    return {}


def sanitize_filename_part(name: str, max_len: int = 72) -> str:
    cleaned = re.sub(r'[\\/:*?"<>|\x00-\x1f\x7f]+', " ", name or "")
    cleaned = re.sub(r"\s+", " ", cleaned).strip(" ._-")
    if not cleaned:
        return "track"
    if len(cleaned) > max_len:
        cleaned = cleaned[:max_len].rstrip(" ._-")
    return cleaned or "track"


def fallback_title_from_url(url: str) -> str:
    try:
        parts = urlsplit(url)
        tail = parts.path.rstrip("/").split("/")[-1]
        if tail:
            return sanitize_filename_part(tail, max_len=64)
        return parts.hostname or "未知曲目"
    except Exception:
        return "未知曲目"


class _YtdlpLogger:
    """Forward yt-dlp warnings and errors to the application logger."""

    def debug(self, msg: str) -> None:
        if msg.startswith("[debug] "):
            logger.debug("%s", msg)

    def warning(self, msg: str) -> None:
        logger.warning("yt-dlp: %s", msg)

    def error(self, msg: str) -> None:
        logger.error("yt-dlp: %s", msg)


_YTDLP_LOGGER = _YtdlpLogger()
_NETSCAPE_HEADER = "# Netscape HTTP Cookie File"
_YOUTUBE_AUTH_COOKIE_NAMES = frozenset({"LOGIN_INFO", "SAPISID", "__Secure-1PAPISID", "__Secure-3PAPISID"})


def _normalize_netscape_cookies(raw_text: str) -> str:
    """Normalize Netscape cookies.txt text for strict CookieJar loading without writing to disk."""
    cleaned = raw_text.lstrip("\ufeff").replace("\r\n", "\n").replace("\r", "\n")
    stripped_start = cleaned.lstrip()
    if not stripped_start:
        raise ValueError("Cookies file is empty")
    if stripped_start[0] in ("{", "["):
        raise ValueError("JSON cookie format is unsupported; export Netscape cookies.txt")

    normalized_lines: list[str] = [_NETSCAPE_HEADER]
    cookie_line_count = 0

    for raw_line in cleaned.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        http_only = False
        body = line
        if line.startswith("#HttpOnly_"):
            http_only = True
            body = line[len("#HttpOnly_") :]
        elif line.startswith("#"):
            # Skip comments/header lines; standard header is already prepended at line 1.
            continue

        if "\t" in body:
            parts = body.split("\t")
        else:
            parts = re.split(r"\s+", body, maxsplit=6)

        if len(parts) < 6:
            continue
        if len(parts) == 6:
            parts.append("")

        domain, _flag, path, secure, expiration, name, value = (p.strip() for p in parts[:7])
        if not domain or not name:
            continue

        flag = "TRUE" if domain.startswith(".") else "FALSE"
        norm_secure = "TRUE" if secure.upper() in ("TRUE", "1") else "FALSE"
        try:
            norm_exp = str(int(float(expiration))) if expiration else "0"
        except ValueError:
            norm_exp = "0"

        prefix = "#HttpOnly_" if http_only else ""
        normalized_lines.append(
            f"{prefix}{domain}\t{flag}\t{path or '/'}\t{norm_secure}\t{norm_exp}\t{name}\t{value}"
        )
        cookie_line_count += 1

    if cookie_line_count == 0:
        raise ValueError("No valid Netscape cookie entries found")

    return "\n".join(normalized_lines) + "\n"


def _load_cookies_text(cookies_file: Path) -> tuple[str | None, list[http.cookiejar.Cookie], str | None]:
    """Read, normalize, and test-load cookies.txt in memory."""
    if not (cookies_file.exists() and cookies_file.is_file() and cookies_file.stat().st_size > 0):
        return None, [], None

    try:
        raw_text = cookies_file.read_text(encoding="utf-8-sig", errors="replace")
    except OSError as exc:
        return None, [], f"Read failed: {exc}"

    try:
        normalized = _normalize_netscape_cookies(raw_text)
    except ValueError as exc:
        return None, [], str(exc)

    jar = YoutubeDLCookieJar()
    try:
        # _really_load reads directly from the in-memory StringIO without touching disk.
        jar._really_load(io.StringIO(normalized), "<cookies.txt>", ignore_discard=True, ignore_expires=True)
    except Exception as exc:
        return None, [], f"Cookie parse failed: {exc}"

    cookies = list(jar)
    if not cookies:
        return None, [], "No valid cookies parsed"
    return normalized, cookies, None


def inspect_cookies_file(cookies_file: Path | None = None) -> dict[str, Any]:
    """Inspect cookies.txt validity and platform authentication cookies without modifying disk."""
    target = cookies_file or cfg_module.config.cookies_file
    exists = target.exists() and target.is_file() and target.stat().st_size > 0
    if not exists:
        return {
            "exists": False,
            "valid": False,
            "count": 0,
            "youtube_auth": False,
            "bilibili_auth": False,
            "error": None,
        }

    _, cookies, error = _load_cookies_text(target)
    if error is not None:
        return {
            "exists": True,
            "valid": False,
            "count": 0,
            "youtube_auth": False,
            "bilibili_auth": False,
            "error": error,
        }

    now = time.time()
    active_cookies = [c for c in cookies if not c.is_expired(now)]
    youtube_auth = any(
        (c.domain.endswith("youtube.com") or c.domain.endswith("google.com"))
        and c.name in _YOUTUBE_AUTH_COOKIE_NAMES
        for c in active_cookies
    )
    bilibili_auth = any(
        c.domain.endswith("bilibili.com") and c.name == "SESSDATA"
        for c in active_cookies
    )

    return {
        "exists": True,
        "valid": bool(active_cookies),
        "count": len(active_cookies),
        "youtube_auth": youtube_auth,
        "bilibili_auth": bilibili_auth,
        "error": None if active_cookies else "All cookies are expired",
    }


def _cookie_opt() -> dict[str, Any]:
    cookies_file = cfg_module.config.cookies_file
    normalized, _, error = _load_cookies_text(cookies_file)
    if error:
        logger.warning("Cookies file %s could not be loaded: %s", cookies_file, error)
        return {}
    if normalized:
        # Pass an in-memory StringIO stream so yt-dlp's close() never writes back to cookies.txt.
        return {"cookiefile": io.StringIO(normalized)}
    return {}


def _common_ytdlp_opts() -> dict[str, Any]:
    """Shared yt-dlp options for cookies, logging, and YouTube JS/EJS runtime support."""
    return {
        "quiet": True,
        "logger": _YTDLP_LOGGER,
        "js_runtimes": {"deno": {}, "node": {}},
        "remote_components": ["ejs:github"],
        **_cookie_opt(),
    }


def _extract_metadata_sync(url: str) -> dict[str, Any]:
    ydl_opts: dict[str, Any] = {
        **_common_ytdlp_opts(),
        "noplaylist": True,
        "skip_download": True,
        "socket_timeout": 15,
        "retries": 1,
    }
    with yt_dlp.YoutubeDL(ydl_opts) as ydl:
        info = ydl.extract_info(url, download=False)
        if info is None:
            raise ValueError("未能从该链接提取到有效媒体信息")
        if info.get("_type") == "playlist" and info.get("entries"):
            entries = [e for e in info["entries"] if e]
            if not entries:
                raise ValueError("播放列表为空")
            info = entries[0]

        raw_duration = info.get("duration")
        duration: int | None = None
        if raw_duration is not None:
            try:
                duration = max(0, int(round(float(raw_duration))))
            except (TypeError, ValueError):
                duration = None

        title = str(info.get("title") or info.get("fulltitle") or "").strip()
        if not title:
            title = fallback_title_from_url(url)

        artist = str(
            info.get("artist")
            or info.get("creator")
            or info.get("uploader")
            or info.get("channel")
            or ""
        ).strip()

        thumbnail = str(info.get("thumbnail") or "").strip()
        webpage_url = str(info.get("webpage_url") or url).strip()
        return {
            "title": title[:200],
            "artist": artist[:120],
            "duration": duration,
            "thumbnail": thumbnail[:2048],
            "webpage_url": webpage_url[:2048],
        }


async def probe_url(url: str, timeout: float = 18.0) -> dict[str, Any]:
    return await asyncio.wait_for(asyncio.to_thread(_extract_metadata_sync, url), timeout=timeout)


def _format_speed(speed_bps: float | int | None) -> str:
    if not speed_bps or speed_bps <= 0:
        return ""
    if speed_bps >= 1024 * 1024:
        return f"{speed_bps / (1024 * 1024):.1f} MiB/s"
    if speed_bps >= 1024:
        return f"{speed_bps / 1024:.0f} KiB/s"
    return f"{int(speed_bps)} B/s"


def _cleanup_partial_files(download_dir: Path, prefix: str) -> None:
    if not download_dir.exists():
        return
    for candidate in download_dir.glob(f"{prefix}*"):
        if candidate.is_file() and (
            candidate.name.endswith(".part")
            or candidate.name.endswith(".ytdl")
            or ".part-" in candidate.name
            or candidate.suffix.lower() == ".temp"
        ):
            try:
                candidate.unlink()
            except OSError:
                pass


def _resolve_final_file(
    download_dir: Path,
    prefix: str,
    fmt: str,
    captured_paths: list[str],
    info: dict[str, Any] | None,
    prepared_filename: str | None,
) -> Path:
    resolved_dir = download_dir.resolve()

    candidates: list[Path] = []
    for path_str in reversed(captured_paths):
        candidates.append(Path(path_str))

    if info:
        for req in info.get("requested_downloads") or []:
            fp = req.get("filepath") or req.get("_filename")
            if fp:
                candidates.append(Path(fp))
        if info.get("_filename"):
            candidates.append(Path(info["_filename"]))

    if prepared_filename:
        prep = Path(prepared_filename)
        candidates.append(prep.with_suffix(f".{fmt}"))
        candidates.append(prep)

    for cand in candidates:
        try:
            real = cand.resolve()
        except OSError:
            continue
        if real.exists() and real.is_file() and real.is_relative_to(resolved_dir):
            if not real.name.lower().endswith(_IGNORED_TEMP_SUFFIXES):
                return real

    # Final fallback: scan download_dir matching exact song prefix
    matches: list[Path] = []
    for item in download_dir.glob(f"{prefix}*"):
        if not item.is_file():
            continue
        lower = item.name.lower()
        if lower.endswith(_IGNORED_TEMP_SUFFIXES) or ".part-" in lower:
            continue
        try:
            real = item.resolve()
            if real.is_relative_to(resolved_dir):
                matches.append(real)
        except OSError:
            continue

    if matches:
        preferred = [m for m in matches if m.suffix.lower() == f".{fmt}"]
        chosen_pool = preferred or matches
        chosen_pool.sort(key=lambda p: p.stat().st_size, reverse=True)
        return chosen_pool[0]

    raise FileNotFoundError("yt-dlp 下载完成但未找到输出媒体文件")


class DownloadManager:
    def __init__(
        self,
        db: Database,
        events: EventBus,
        on_song_completed: Callable[[dict[str, Any]], Awaitable[None]] | None = None,
    ) -> None:
        self.db = db
        self.events = events
        self._on_song_completed = on_song_completed
        self._queue: asyncio.Queue[int] = asyncio.Queue()
        self._active_or_queued: set[int] = set()
        self._workers: list[asyncio.Task[None]] = []
        self._bg_tasks: set[asyncio.Task[None]] = set()
        self._loop: asyncio.AbstractEventLoop | None = None
        self._stopping = False

    async def start(self) -> None:
        self._stopping = False
        self._loop = asyncio.get_running_loop()
        cfg_module.config.download_dir.mkdir(parents=True, exist_ok=True)
        recovered_ids = self.db.recover_interrupted_downloads()
        worker_count = max(1, cfg_module.config.max_concurrent_downloads)
        self._workers = [
            asyncio.create_task(self._worker(i), name=f"ytdlp-worker-{i}")
            for i in range(worker_count)
        ]
        for song_id in recovered_ids:
            await self.enqueue(song_id)

    async def stop(self) -> None:
        self._stopping = True
        for task in self._workers:
            task.cancel()
        for bg in list(self._bg_tasks):
            bg.cancel()
        if self._workers:
            await asyncio.gather(*self._workers, return_exceptions=True)
        if self._bg_tasks:
            await asyncio.gather(*self._bg_tasks, return_exceptions=True)
        self._workers.clear()
        self._bg_tasks.clear()
        self._active_or_queued.clear()

    def _spawn_completed_hook(self, song: dict[str, Any]) -> None:
        if not self._on_song_completed or self._stopping:
            return

        async def _runner() -> None:
            try:
                assert self._on_song_completed is not None
                await self._on_song_completed(song)
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                logger.warning("Background post-download hook failed for song %s: %s", song.get("id"), exc)

        task = asyncio.create_task(_runner(), name=f"song-completed-{song.get('id')}")
        self._bg_tasks.add(task)
        task.add_done_callback(self._bg_tasks.discard)

    async def enqueue(self, song_id: int) -> None:
        if song_id in self._active_or_queued:
            return
        self._active_or_queued.add(song_id)
        await self._queue.put(song_id)

    def _publish_song(self, event_type: str, song: dict[str, Any] | None) -> None:
        if song:
            self.events.publish(event_type, {"song": song})

    async def _worker(self, worker_idx: int) -> None:
        while not self._stopping:
            try:
                song_id = await self._queue.get()
            except asyncio.CancelledError:
                break

            try:
                await self._process_song(song_id)
            except asyncio.CancelledError:
                break
            except Exception as exc:
                logger.exception("Worker %s unhandled error for song %s", worker_idx, song_id)
                updated = self.db.update_song(
                    song_id,
                    status="failed",
                    progress_text="下载失败",
                    error_message=str(exc)[:1000],
                )
                self._publish_song("song_updated", updated)
            finally:
                self._active_or_queued.discard(song_id)
                self._queue.task_done()

    async def _process_song(self, song_id: int) -> None:
        song = self.db.get_song(song_id)
        if not song or song["status"] != "queued":
            return

        updated = self.db.update_song(
            song_id,
            status="downloading",
            progress=0.0,
            progress_text="正在准备下载...",
            error_message="",
        )
        self._publish_song("song_updated", updated)

        settings = self.db.get_settings()
        fmt = song.get("format") or settings.get("default_format") or "mp3"
        if fmt not in {"mp3", "m4a", "mp4"}:
            fmt = "mp3"
        audio_quality = settings.get("audio_quality") or "192"
        if audio_quality not in {"128", "192", "320"}:
            audio_quality = "192"

        download_dir = cfg_module.config.download_dir
        download_dir.mkdir(parents=True, exist_ok=True)
        safe_title = sanitize_filename_part(song.get("title") or fallback_title_from_url(song["url"]))
        prefix = f"{song_id:04d}_{safe_title}"
        _cleanup_partial_files(download_dir, prefix)

        loop = self._loop or asyncio.get_running_loop()
        last_emit_ts = 0.0
        last_emit_pct = -1.0

        def push_progress(pct: float, text: str) -> None:
            fresh = self.db.get_song(song_id)
            if not fresh or fresh["status"] != "downloading":
                return
            row = self.db.update_song(song_id, progress=round(pct, 1), progress_text=text)
            if row:
                self.events.publish(
                    "song_progress",
                    {
                        "id": song_id,
                        "status": row["status"],
                        "progress": row["progress"],
                        "progress_text": row["progress_text"],
                    },
                )

        def schedule_progress(pct: float, text: str, force: bool = False) -> None:
            nonlocal last_emit_ts, last_emit_pct
            now = time.monotonic()
            if not force and (now - last_emit_ts) < 0.35 and abs(pct - last_emit_pct) < 2.0:
                return
            last_emit_ts = now
            last_emit_pct = pct
            loop.call_soon_threadsafe(push_progress, pct, text)

        def run_ytdlp() -> tuple[Path, dict[str, Any]]:
            captured_paths: list[str] = []

            def progress_hook(d: dict[str, Any]) -> None:
                st = d.get("status")
                if st == "downloading":
                    total = d.get("total_bytes") or d.get("total_bytes_estimate") or 0
                    downloaded = d.get("downloaded_bytes") or 0
                    if total > 0:
                        pct = min(95.0, max(0.0, (downloaded / total) * 95.0))
                        speed_txt = _format_speed(d.get("speed"))
                        label = f"{pct:.1f}% · {speed_txt}" if speed_txt else f"{pct:.1f}%"
                    else:
                        pct = 5.0
                        speed_txt = _format_speed(d.get("speed"))
                        label = f"下载中 · {speed_txt}" if speed_txt else "下载中..."
                    schedule_progress(pct, label)
                elif st == "finished":
                    fn = d.get("filename")
                    if fn:
                        captured_paths.append(fn)
                    schedule_progress(95.0, "下载完成，准备处理...", force=True)

            def pp_hook(d: dict[str, Any]) -> None:
                st = d.get("status")
                if st == "started":
                    schedule_progress(96.0, "正在转码封装...", force=True)
                elif st == "finished":
                    fp = (d.get("info_dict") or {}).get("filepath")
                    if fp and Path(fp).exists():
                        captured_paths.append(fp)

            ydl_opts: dict[str, Any] = {
                **_common_ytdlp_opts(),
                "outtmpl": str(download_dir / f"{prefix}.%(ext)s"),
                "noplaylist": True,
                "max_filesize": cfg_module.config.max_filesize_mb * 1024 * 1024,
                "socket_timeout": 20,
                "retries": 2,
                "fragment_retries": 2,
                "progress_hooks": [progress_hook],
                "postprocessor_hooks": [pp_hook],
                **_platform_download_opts(song["url"], song.get("platform") or ""),
            }

            if fmt == "mp3":
                ydl_opts["format"] = "bestaudio/best"
                ydl_opts["postprocessors"] = [
                    {
                        "key": "FFmpegExtractAudio",
                        "preferredcodec": "mp3",
                        "preferredquality": audio_quality,
                    },
                    {"key": "FFmpegMetadata"},
                ]
            elif fmt == "m4a":
                ydl_opts["format"] = "bestaudio[ext=m4a]/bestaudio/best"
                ydl_opts["postprocessors"] = [
                    {
                        "key": "FFmpegExtractAudio",
                        "preferredcodec": "m4a",
                        "preferredquality": audio_quality,
                    },
                    {"key": "FFmpegMetadata"},
                ]
            else:
                ydl_opts["format"] = (
                    "bestvideo[height<=1080][ext=mp4]+bestaudio[ext=m4a]/"
                    "best[height<=1080][ext=mp4]/best[height<=1080]/best"
                )
                ydl_opts["merge_output_format"] = "mp4"
                ydl_opts["postprocessors"] = [{"key": "FFmpegMetadata"}]

            with yt_dlp.YoutubeDL(ydl_opts) as ydl:
                info = ydl.extract_info(song["url"], download=True)
                if info and info.get("_type") == "playlist" and info.get("entries"):
                    entries = [e for e in info["entries"] if e]
                    if entries:
                        info = entries[0]
                prepared = ydl.prepare_filename(info) if info else None
                final_file = _resolve_final_file(
                    download_dir=download_dir,
                    prefix=prefix,
                    fmt=fmt,
                    captured_paths=captured_paths,
                    info=info,
                    prepared_filename=prepared,
                )
                return final_file, (info or {})

        try:
            final_path, info = await asyncio.to_thread(run_ytdlp)
            # Check song wasn't deleted while downloading
            current = self.db.get_song(song_id)
            if current is None:
                try:
                    final_path.unlink()
                except OSError:
                    pass
                return

            backfill: dict[str, Any] = {}
            if info:
                if not current.get("artist"):
                    artist = str(
                        info.get("artist")
                        or info.get("creator")
                        or info.get("uploader")
                        or info.get("channel")
                        or ""
                    ).strip()
                    if artist:
                        backfill["artist"] = artist[:120]
                if current.get("duration") is None and info.get("duration") is not None:
                    try:
                        backfill["duration"] = max(0, int(round(float(info["duration"]))))
                    except (TypeError, ValueError):
                        pass
                if not current.get("thumbnail") and info.get("thumbnail"):
                    backfill["thumbnail"] = str(info["thumbnail"]).strip()[:2048]
                if info.get("title") and current.get("title") == fallback_title_from_url(current["url"]):
                    backfill["title"] = str(info["title"]).strip()[:200]

            file_size = final_path.stat().st_size
            completed = self.db.update_song(
                song_id,
                status="completed",
                progress=100.0,
                progress_text="下载完成",
                file_name=final_path.name,
                file_size=file_size,
                error_message="",
                completed_at=utc_now_iso(),
                **backfill,
            )
            self._publish_song("song_updated", completed)
            if completed:
                self._spawn_completed_hook(completed)
        except Exception as exc:
            _cleanup_partial_files(download_dir, prefix)
            err_msg = re.sub(r"\x1b\[[0-9;]*m", "", str(exc)).strip()
            if len(err_msg) > 1000:
                err_msg = err_msg[:997] + "..."
            logger.warning("Download failed for song %s: %s", song_id, err_msg)
            if self.db.get_song(song_id) is not None:
                failed = self.db.update_song(
                    song_id,
                    status="failed",
                    progress_text="下载失败",
                    error_message=err_msg or "未知下载错误",
                )
                self._publish_song("song_updated", failed)
