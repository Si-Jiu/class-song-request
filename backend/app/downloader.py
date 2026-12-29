from __future__ import annotations

import asyncio
import io
import logging
import re
import threading
import time
from pathlib import Path
from typing import Any, Awaitable, Callable
from urllib.parse import urlsplit

import yt_dlp

from . import config as cfg_module
from .database import Database, utc_now_iso
from .events import EventBus

logger = logging.getLogger("class-jukebox.downloader")


class _DownloadCancelled(Exception):
    """Raised from yt-dlp progress hooks when a download task is cancelled."""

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


def _cookie_opt() -> dict[str, Any]:
    cookies_file = cfg_module.config.cookies_file
    if cookies_file.exists() and cookies_file.is_file() and cookies_file.stat().st_size > 0:
        try:
            raw_text = cookies_file.read_text(encoding="utf-8-sig", errors="replace")
        except OSError as exc:
            logger.warning("Failed to read cookies file %s: %s", cookies_file, exc)
            return {}
        if raw_text.strip():
            # Pass an in-memory StringIO stream so yt-dlp's close() never writes back to cookies.txt.
            return {"cookiefile": io.StringIO(raw_text)}
    return {}


def _base_ytdlp_opts() -> dict[str, Any]:
    """Shared yt-dlp options for cookies and JavaScript challenge solving.

    yt-dlp only enables Deno by default, so a container with Node installed
    still reports "JS runtimes: none" unless it is listed explicitly. Without
    a JS runtime YouTube's signature/n challenge solving fails and only
    storyboard formats are returned.
    """
    return {
        "js_runtimes": {"deno": {}, "node": {}},
        **_cookie_opt(),
    }


def _extract_metadata_sync(url: str) -> dict[str, Any]:
    ydl_opts: dict[str, Any] = {
        "quiet": True,
        "no_warnings": True,
        "noplaylist": True,
        "skip_download": True,
        "ignore_no_formats_error": True,
        "socket_timeout": 15,
        "retries": 1,
        **_base_ytdlp_opts(),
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

        # Distinguish "confirmed no formats" from "unknown" (e.g. extractor or
        # test fixture that does not provide a `formats` list at all).
        raw_formats = info.get("formats")
        format_count: int | None = None
        has_formats: bool | None = None
        if isinstance(raw_formats, list):
            format_count = len(raw_formats)
            has_formats = format_count > 0
        if info.get("_has_drm"):
            has_formats = False
            if format_count is None:
                format_count = 0

        return {
            "title": title[:200],
            "artist": artist[:120],
            "duration": duration,
            "thumbnail": thumbnail[:2048],
            "webpage_url": webpage_url[:2048],
            "has_formats": has_formats,
            "format_count": format_count,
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
        self._cancel_flags: dict[int, threading.Event] = {}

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
        for flag in list(self._cancel_flags.values()):
            flag.set()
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
        cancel_event = threading.Event()
        self._cancel_flags[song_id] = cancel_event

        def push_progress(pct: float, text: str) -> None:
            # Runs on the yt-dlp worker thread: DB access is thread-safe, while
            # only the lightweight in-memory broadcast hops back to the loop.
            fresh = self.db.get_song(song_id)
            if not fresh or fresh["status"] != "downloading":
                return
            row = self.db.update_song(song_id, progress=round(pct, 1), progress_text=text)
            if row:
                payload = {
                    "id": song_id,
                    "status": row["status"],
                    "progress": row["progress"],
                    "progress_text": row["progress_text"],
                }
                loop.call_soon_threadsafe(self.events.publish, "song_progress", payload)

        def schedule_progress(pct: float, text: str, force: bool = False) -> None:
            nonlocal last_emit_ts, last_emit_pct
            now = time.monotonic()
            if not force and (now - last_emit_ts) < 0.35 and abs(pct - last_emit_pct) < 2.0:
                return
            last_emit_ts = now
            last_emit_pct = pct
            push_progress(pct, text)

        def run_ytdlp() -> tuple[Path, dict[str, Any]]:
            captured_paths: list[str] = []

            def progress_hook(d: dict[str, Any]) -> None:
                if cancel_event.is_set() or self._stopping:
                    raise _DownloadCancelled("下载任务已取消")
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
                if cancel_event.is_set() or self._stopping:
                    raise _DownloadCancelled("下载任务已取消")
                st = d.get("status")
                if st == "started":
                    schedule_progress(96.0, "正在转码封装...", force=True)
                elif st == "finished":
                    fp = (d.get("info_dict") or {}).get("filepath")
                    if fp and Path(fp).exists():
                        captured_paths.append(fp)

            ydl_opts: dict[str, Any] = {
                "outtmpl": str(download_dir / f"{prefix}.%(ext)s"),
                "noplaylist": True,
                "quiet": True,
                "no_warnings": True,
                "max_filesize": cfg_module.config.max_filesize_mb * 1024 * 1024,
                "socket_timeout": 20,
                "retries": 2,
                "fragment_retries": 2,
                "progress_hooks": [progress_hook],
                "postprocessor_hooks": [pp_hook],
                **_base_ytdlp_opts(),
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

            try:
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
            except _DownloadCancelled:
                _cleanup_partial_files(download_dir, prefix)
                raise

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

            max_bytes = cfg_module.config.max_filesize_mb * 1024 * 1024
            final_size = final_path.stat().st_size
            if final_size > max_bytes:
                try:
                    final_path.unlink()
                except OSError:
                    pass
                raise ValueError(
                    f"最终文件大小（{final_size} 字节）超过限制（{cfg_module.config.max_filesize_mb} MB）"
                )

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
        except _DownloadCancelled as exc:
            _cleanup_partial_files(download_dir, prefix)
            if self.db.get_song(song_id) is not None:
                if self._stopping:
                    self.db.update_song(
                        song_id,
                        status="queued",
                        progress=0.0,
                        progress_text="服务重启，等待重新下载...",
                    )
                else:
                    failed = self.db.update_song(
                        song_id,
                        status="failed",
                        progress_text="下载已取消",
                        error_message=str(exc) or "下载已取消",
                    )
                    self._publish_song("song_updated", failed)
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
        finally:
            self._cancel_flags.pop(song_id, None)
