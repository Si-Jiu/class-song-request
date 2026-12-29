from __future__ import annotations

import asyncio
import mimetypes
import shutil
import threading
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import yt_dlp
from fastapi import Depends, FastAPI, HTTPException, Query, Request, Response, status
from fastapi.responses import FileResponse, StreamingResponse

from . import config as cfg_module
from .auth import (
    COOKIE_NAME,
    create_session_token,
    is_admin,
    require_admin,
    verify_password,
)
from .cover_cache import delete_cached_covers, get_or_fetch_cover
from .database import Database, utc_now_iso
from .downloader import (
    DownloadManager,
    fallback_title_from_url,
    probe_url,
    sanitize_filename_part,
)
from .events import EventBus
from .lyrics.models import LyricsParseError
from .lyrics.service import LyricsService
from .models import (
    AdminLoginRequest,
    ApproveRequest,
    LyricsOffsetRequest,
    LyricsSaveRequest,
    ProbeRequest,
    RejectRequest,
    RetryRequest,
    SettingsUpdateRequest,
    SongCreateRequest,
    SongUpdateRequest,
)
from .url_validator import URLValidationError, validate_media_url_async


def _format_settings_payload(raw: dict[str, str]) -> dict[str, Any]:
    try:
        max_duration = int(raw.get("max_duration_sec", "600"))
    except ValueError:
        max_duration = 600
    return {
        "class_name": raw.get("class_name", "班级点歌台"),
        "announcement": raw.get("announcement", ""),
        "default_format": raw.get("default_format", "mp3"),
        "audio_quality": raw.get("audio_quality", "192"),
        "max_duration_sec": max_duration,
        "public_preview": raw.get("public_preview", "true").lower() == "true",
        "allow_submissions": raw.get("allow_submissions", "true").lower() == "true",
        "auto_fetch_lyrics": raw.get("auto_fetch_lyrics", "true").lower() == "true",
    }


_LOGIN_MAX_FAILURES = 10
_LOGIN_WINDOW_SEC = 600.0
_SUBMISSION_WINDOW_SEC = 600.0


class _SlidingWindowRateLimiter:
    """In-memory sliding-window limiter with lazy expiry and key-cap cleanup."""

    def __init__(self, max_requests: int, window_sec: float, max_keys: int = 2048) -> None:
        self.max_requests = max(1, int(max_requests))
        self.window_sec = float(window_sec)
        self.max_keys = max(1, int(max_keys))
        self._hits: dict[str, list[float]] = {}
        self._lock = threading.Lock()

    def _prune_key(self, key: str, now: float) -> list[float]:
        cutoff = now - self.window_sec
        hits = [ts for ts in self._hits.get(key, ()) if ts > cutoff]
        if hits:
            self._hits[key] = hits
        else:
            self._hits.pop(key, None)
        return hits

    def _enforce_key_cap(self, now: float) -> None:
        if len(self._hits) <= self.max_keys:
            return
        cutoff = now - self.window_sec
        stale = [
            key
            for key, hits in self._hits.items()
            if not hits or hits[-1] <= cutoff
        ]
        for key in stale:
            self._hits.pop(key, None)
        while len(self._hits) > self.max_keys:
            oldest_key = min(
                self._hits,
                key=lambda k: self._hits[k][-1] if self._hits[k] else 0.0,
            )
            self._hits.pop(oldest_key, None)

    def is_limited(self, key: str) -> bool:
        with self._lock:
            now = time.monotonic()
            return len(self._prune_key(key, now)) >= self.max_requests

    def record(self, key: str) -> None:
        with self._lock:
            now = time.monotonic()
            hits = self._prune_key(key, now)
            hits.append(now)
            self._hits[key] = hits
            self._enforce_key_cap(now)

    def consume(self, key: str) -> bool:
        with self._lock:
            now = time.monotonic()
            hits = self._prune_key(key, now)
            if len(hits) >= self.max_requests:
                return False
            hits.append(now)
            self._hits[key] = hits
            self._enforce_key_cap(now)
            return True

    def reset(self, key: str) -> None:
        with self._lock:
            self._hits.pop(key, None)


def _client_ip(request: Request) -> str:
    # Nginx overwrites X-Real-IP with $remote_addr; trust it first. When only
    # X-Forwarded-For is present, the rightmost entry is the one appended by
    # the closest trusted proxy (leading entries may be attacker-controlled).
    real_ip = request.headers.get("X-Real-IP", "").strip()
    if real_ip:
        return real_ip
    xff = request.headers.get("X-Forwarded-For", "").strip()
    if xff:
        last = xff.split(",")[-1].strip()
        if last:
            return last
    if request.client and request.client.host:
        return request.client.host
    return "unknown"


def _mime_for_path(path: Path) -> str:
    suffix = path.suffix.lower()
    if suffix == ".mp3":
        return "audio/mpeg"
    if suffix == ".m4a":
        return "audio/mp4"
    if suffix == ".mp4":
        return "video/mp4"
    guessed, _ = mimetypes.guess_type(path.name)
    return guessed or "application/octet-stream"


def _collect_diagnostics() -> dict[str, Any]:
    cfg = cfg_module.config
    download_dir = cfg.download_dir
    download_count = 0
    download_total_bytes = 0
    if download_dir.exists():
        for entry in download_dir.iterdir():
            if entry.is_file() and not entry.name.startswith("."):
                download_count += 1
                try:
                    download_total_bytes += entry.stat().st_size
                except OSError:
                    pass

    cookies_file = cfg.cookies_file
    cookies_exists = cookies_file.exists() and cookies_file.is_file() and cookies_file.stat().st_size > 0
    deno_available = bool(shutil.which("deno"))
    nodejs_available = bool(shutil.which("node"))
    js_runtime = "deno" if deno_available else ("node" if nodejs_available else "none")
    return {
        "yt_dlp_version": getattr(yt_dlp.version, "__version__", "unknown"),
        "ffmpeg_available": bool(shutil.which("ffmpeg")),
        "deno_available": deno_available,
        "nodejs_available": nodejs_available,
        "js_runtime": js_runtime,
        "cookies_exists": cookies_exists,
        "download_count": download_count,
        "download_total_bytes": download_total_bytes,
        "using_default_password": cfg.using_default_password,
    }


def create_app() -> FastAPI:
    db = Database(cfg_module.config.db_path)
    events = EventBus()
    lyrics_service = LyricsService(db=db, events=events)

    async def _on_song_completed(song: dict[str, Any]) -> None:
        settings = db.get_settings()
        if settings.get("auto_fetch_lyrics", "true").lower() != "true":
            return
        await lyrics_service.auto_match_and_save(song, respect_manual_override=True)

    downloader = DownloadManager(db=db, events=events, on_song_completed=_on_song_completed)
    submission_limiter = _SlidingWindowRateLimiter(
        cfg_module.config.rate_limit_per_10min, _SUBMISSION_WINDOW_SEC
    )
    login_limiter = _SlidingWindowRateLimiter(_LOGIN_MAX_FAILURES, _LOGIN_WINDOW_SEC)

    @asynccontextmanager
    async def lifespan(app_instance: FastAPI):
        cfg_module.config.data_dir.mkdir(parents=True, exist_ok=True)
        cfg_module.config.download_dir.mkdir(parents=True, exist_ok=True)
        db.init_db()
        await lyrics_service.startup()
        await downloader.start()
        try:
            yield
        finally:
            await downloader.stop()
            await lyrics_service.aclose()
            db.close()

    app = FastAPI(title="Class Song Request API", version="1.0.0", lifespan=lifespan)
    app.state.db = db
    app.state.events = events
    app.state.downloader = downloader
    app.state.lyrics = lyrics_service

    @app.get("/api/health")
    async def health() -> dict[str, Any]:
        return {
            "status": "ok",
            "yt_dlp_version": getattr(yt_dlp.version, "__version__", "unknown"),
            "ffmpeg_available": bool(shutil.which("ffmpeg")),
        }

    @app.get("/api/config")
    async def get_public_config(request: Request) -> dict[str, Any]:
        settings = _format_settings_payload(db.get_settings())
        admin_logged_in = is_admin(request)
        return {
            "settings": settings,
            "is_admin": admin_logged_in,
            "using_default_password": cfg_module.config.using_default_password,
            "max_filesize_mb": cfg_module.config.max_filesize_mb,
        }

    @app.post("/api/probe")
    async def probe_media(payload: ProbeRequest) -> dict[str, Any]:
        try:
            clean_url, _, platform = await validate_media_url_async(
                payload.url,
                allow_private=cfg_module.config.allow_private_urls,
            )
        except URLValidationError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        try:
            meta = await probe_url(clean_url, timeout=18.0)
        except TimeoutError as exc:
            raise HTTPException(status_code=504, detail="解析链接超时，请稍后重试或直接提交链接") from exc
        except Exception as exc:
            raise HTTPException(status_code=422, detail=f"链接解析失败：{str(exc)[:180]}") from exc

        return {
            "url": clean_url,
            "platform": platform,
            **meta,
        }

    @app.get("/api/songs")
    async def list_songs(
        status_filter: str | None = Query(default=None, alias="status"),
        q: str | None = Query(default=None),
        limit: int = Query(default=100, ge=1, le=500),
        offset: int = Query(default=0, ge=0),
    ) -> dict[str, Any]:
        return db.list_songs(status=status_filter, q=q, limit=limit, offset=offset)

    @app.post("/api/songs", status_code=status.HTTP_201_CREATED)
    async def create_song_request(payload: SongCreateRequest, request: Request) -> dict[str, Any]:
        settings = db.get_settings()
        if settings.get("allow_submissions", "true").lower() != "true":
            raise HTTPException(status_code=403, detail="管理员已暂停接收新的点歌申请")

        # Per-IP 10-minute rate limit
        ip = _client_ip(request)
        if not submission_limiter.consume(ip):
            raise HTTPException(status_code=429, detail="提交过于频繁，请稍后再试")

        try:
            clean_url, normalized_url, platform = await validate_media_url_async(
                payload.url,
                allow_private=cfg_module.config.allow_private_urls,
            )
        except URLValidationError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

        dup = db.find_active_duplicate(normalized_url)
        if dup:
            status_label = {
                "pending": "待审核列表中",
                "queued": "下载队列中",
                "downloading": "正在下载中",
                "completed": "班级曲库中",
            }.get(dup["status"], "队列中")
            raise HTTPException(
                status_code=409,
                detail=f"这首歌曲（{dup['title']}）已经在{status_label}啦，请勿重复提交",
            )

        title = payload.title
        artist = payload.artist or ""
        duration = payload.duration
        thumbnail = payload.thumbnail or ""

        if not title:
            try:
                meta = await probe_url(clean_url, timeout=8.0)
                title = meta.get("title") or fallback_title_from_url(clean_url)
                if not artist:
                    artist = meta.get("artist") or ""
                if duration is None:
                    duration = meta.get("duration")
                if not thumbnail:
                    thumbnail = meta.get("thumbnail") or ""
            except Exception:
                title = fallback_title_from_url(clean_url)

        try:
            max_duration_sec = int(settings.get("max_duration_sec", "600"))
        except (TypeError, ValueError):
            max_duration_sec = 600
        if max_duration_sec > 0 and duration is not None and duration > max_duration_sec:
            raise HTTPException(
                status_code=422,
                detail=f"该曲目时长（{int(duration)} 秒）超过点歌时长上限（{max_duration_sec} 秒）",
            )

        default_fmt = settings.get("default_format", "mp3")
        if default_fmt not in {"mp3", "m4a", "mp4"}:
            default_fmt = "mp3"

        song = db.create_song(
            url=clean_url,
            normalized_url=normalized_url,
            title=title[:200],
            artist=artist[:120],
            duration=duration,
            thumbnail=thumbnail[:2048],
            platform=platform,
            requester=payload.requester,
            message=payload.message,
            default_format=default_fmt,
        )
        events.publish("song_created", {"song": song})
        return {"song": song}

    @app.get("/api/songs/{song_id}")
    async def get_song(song_id: int) -> dict[str, Any]:
        song = db.get_song(song_id)
        if not song:
            raise HTTPException(status_code=404, detail="未找到该点歌记录")
        return {"song": song}

    @app.get("/api/songs/{song_id}/lyrics")
    async def get_song_lyrics_readonly(song_id: int) -> dict[str, Any]:
        song = db.get_song(song_id)
        if not song:
            raise HTTPException(status_code=404, detail="未找到该点歌记录")
        return {"lyrics": lyrics_service.get_stored_lyrics(song_id)}

    @app.get("/api/songs/{song_id}/file")
    async def get_song_file(
        song_id: int,
        request: Request,
        download: bool = Query(default=False),
    ) -> FileResponse:
        song = db.get_song(song_id)
        if not song or song["status"] != "completed" or not song.get("file_name"):
            raise HTTPException(status_code=404, detail="歌曲文件不存在或尚未下载完成")

        settings = db.get_settings()
        if settings.get("public_preview", "true").lower() != "true" and not is_admin(request):
            raise HTTPException(status_code=403, detail="管理员已关闭公开试听与下载")

        download_dir = cfg_module.config.download_dir.resolve()
        file_path = (download_dir / song["file_name"]).resolve()
        if not file_path.is_relative_to(download_dir) or not file_path.is_file():
            raise HTTPException(status_code=404, detail="磁盘上的媒体文件已丢失")

        media_type = _mime_for_path(file_path)
        if download:
            dl_name = f"{sanitize_filename_part(song['title'], max_len=80)}{file_path.suffix}"
            return FileResponse(
                path=str(file_path),
                media_type=media_type,
                filename=dl_name,
                content_disposition_type="attachment",
            )
        return FileResponse(path=str(file_path), media_type=media_type)

    @app.get("/api/songs/{song_id}/cover")
    async def get_song_cover(song_id: int) -> Response:
        song = db.get_song(song_id)
        if not song or not song.get("thumbnail"):
            raise HTTPException(status_code=404, detail="未找到歌曲封面")

        result = await get_or_fetch_cover(
            cfg_module.config.data_dir,
            song_id,
            song["thumbnail"],
            allow_private=cfg_module.config.allow_private_urls,
        )
        if result is None:
            raise HTTPException(status_code=404, detail="封面不可用")

        data, mime_type = result
        return Response(
            content=data,
            media_type=mime_type,
            headers={
                "Cache-Control": "public, max-age=86400",
                "X-Content-Type-Options": "nosniff",
            },
        )

    @app.get("/api/events")
    async def stream_events() -> StreamingResponse:
        return StreamingResponse(
            events.subscribe(),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache",
                "Connection": "keep-alive",
                "X-Accel-Buffering": "no",
            },
        )

    @app.post("/api/admin/login")
    async def admin_login(
        payload: AdminLoginRequest,
        request: Request,
        response: Response,
    ) -> dict[str, Any]:
        ip = _client_ip(request)
        if login_limiter.is_limited(ip):
            raise HTTPException(status_code=429, detail="登录尝试过于频繁，请稍后再试")
        if not verify_password(payload.password):
            login_limiter.record(ip)
            raise HTTPException(status_code=401, detail="管理员密码不正确")
        login_limiter.reset(ip)

        token = create_session_token()
        response.set_cookie(
            key=COOKIE_NAME,
            value=token,
            max_age=cfg_module.config.session_ttl_seconds,
            httponly=True,
            samesite="lax",
            path="/",
        )
        return {
            "authenticated": True,
            "using_default_password": cfg_module.config.using_default_password,
        }

    @app.post("/api/admin/logout")
    async def admin_logout(response: Response) -> dict[str, Any]:
        response.delete_cookie(key=COOKIE_NAME, path="/")
        return {"authenticated": False}

    @app.get("/api/admin/me")
    async def admin_me(request: Request) -> dict[str, Any]:
        authenticated = is_admin(request)
        return {
            "authenticated": authenticated,
            "using_default_password": cfg_module.config.using_default_password if authenticated else False,
        }

    @app.post("/api/admin/songs/{song_id}/approve")
    async def approve_song(
        song_id: int,
        payload: ApproveRequest | None = None,
        _: None = Depends(require_admin),
    ) -> dict[str, Any]:
        song = db.get_song(song_id)
        if not song:
            raise HTTPException(status_code=404, detail="未找到该点歌记录")

        settings = db.get_settings()
        chosen_fmt = (payload.format if payload and payload.format else None) or song.get("format") or settings.get("default_format", "mp3")
        if chosen_fmt not in {"mp3", "m4a", "mp4"}:
            chosen_fmt = "mp3"

        updated = db.transition_song_status(
            song_id,
            {"pending", "rejected", "failed"},
            status="queued",
            format=chosen_fmt,
            progress=0.0,
            progress_text="等待下载...",
            reject_reason="",
            error_message="",
            reviewed_at=utc_now_iso(),
        )
        if not updated:
            if not db.get_song(song_id):
                raise HTTPException(status_code=404, detail="未找到该点歌记录")
            raise HTTPException(status_code=409, detail="该歌曲已处于排队、下载或完成状态")
        events.publish("song_updated", {"song": updated})
        await downloader.enqueue(song_id)
        return {"song": updated}

    @app.patch("/api/admin/songs/{song_id}")
    async def update_song_metadata(
        song_id: int,
        payload: SongUpdateRequest,
        _: None = Depends(require_admin),
    ) -> dict[str, Any]:
        song = db.get_song(song_id)
        if not song:
            raise HTTPException(status_code=404, detail="未找到该点歌记录")

        updates = payload.model_dump(exclude_unset=True)
        if not updates:
            return {"song": song}

        updated = db.update_song(song_id, **updates)
        if not updated:
            raise HTTPException(status_code=404, detail="未找到该点歌记录")
        events.publish("song_updated", {"song": updated})
        return {"song": updated}

    @app.post("/api/admin/songs/{song_id}/reject")
    async def reject_song(
        song_id: int,
        payload: RejectRequest,
        _: None = Depends(require_admin),
    ) -> dict[str, Any]:
        song = db.get_song(song_id)
        if not song:
            raise HTTPException(status_code=404, detail="未找到该点歌记录")

        reason = payload.reason or "管理员未通过该点歌请求"
        updated = db.transition_song_status(
            song_id,
            {"pending", "completed", "rejected", "failed"},
            status="rejected",
            progress=0.0,
            progress_text="",
            reject_reason=reason,
            reviewed_at=utc_now_iso(),
        )
        if not updated:
            if not db.get_song(song_id):
                raise HTTPException(status_code=404, detail="未找到该点歌记录")
            raise HTTPException(status_code=409, detail="任务正在下载队列中，无法直接拒绝")
        events.publish("song_updated", {"song": updated})
        return {"song": updated}

    @app.post("/api/admin/songs/{song_id}/retry")
    async def retry_song(
        song_id: int,
        payload: RetryRequest | None = None,
        _: None = Depends(require_admin),
    ) -> dict[str, Any]:
        song = db.get_song(song_id)
        if not song:
            raise HTTPException(status_code=404, detail="未找到该点歌记录")

        chosen_fmt = (payload.format if payload and payload.format else None) or song.get("format") or "mp3"
        updated = db.transition_song_status(
            song_id,
            {"failed", "rejected"},
            status="queued",
            format=chosen_fmt,
            progress=0.0,
            progress_text="重新排队等待下载...",
            reject_reason="",
            error_message="",
            reviewed_at=utc_now_iso(),
        )
        if not updated:
            if not db.get_song(song_id):
                raise HTTPException(status_code=404, detail="未找到该点歌记录")
            raise HTTPException(status_code=409, detail="仅支持重试下载失败或已拒绝的任务")
        events.publish("song_updated", {"song": updated})
        await downloader.enqueue(song_id)
        return {"song": updated}

    @app.delete("/api/admin/songs/{song_id}")
    async def delete_song(
        song_id: int,
        delete_file: bool = Query(default=True),
        _: None = Depends(require_admin),
    ) -> dict[str, Any]:
        song = db.delete_song(song_id, disallowed_statuses=("downloading",))
        if not song:
            if not db.get_song(song_id):
                raise HTTPException(status_code=404, detail="未找到该点歌记录")
            raise HTTPException(status_code=409, detail="歌曲正在下载中，请等待完成或失败后再删除")

        if delete_file and song.get("file_name"):
            download_dir = cfg_module.config.download_dir.resolve()
            file_path = (download_dir / song["file_name"]).resolve()
            if file_path.is_relative_to(download_dir) and file_path.is_file():
                try:
                    file_path.unlink()
                except OSError:
                    pass

        delete_cached_covers(cfg_module.config.data_dir, song_id)
        events.publish("song_deleted", {"id": song_id})
        return {"deleted": True, "id": song_id}

    @app.get("/api/admin/songs/{song_id}/lyrics/search")
    async def admin_search_song_lyrics(
        song_id: int,
        q: str | None = Query(default=None, max_length=200),
        _: None = Depends(require_admin),
    ) -> dict[str, Any]:
        song = db.get_song(song_id)
        if not song:
            raise HTTPException(status_code=404, detail="未找到该点歌记录")
        return await lyrics_service.search_candidates(song, query=q)

    @app.get("/api/admin/songs/{song_id}/lyrics/preview")
    async def admin_preview_song_lyrics(
        song_id: int,
        provider: str = Query(..., pattern="^(qq|netease|kugou|lrclib)$"),
        candidate_id: str = Query(..., min_length=1, max_length=256),
        _: None = Depends(require_admin),
    ) -> dict[str, Any]:
        song = db.get_song(song_id)
        if not song:
            raise HTTPException(status_code=404, detail="未找到该点歌记录")
        dur = song.get("duration")
        dur_ms = int(dur) * 1000 if isinstance(dur, (int, float)) and dur > 0 else None
        preview = await lyrics_service.preview_candidate(
            provider=provider,
            candidate_id=candidate_id,
            duration_ms=dur_ms,
        )
        if not preview:
            raise HTTPException(status_code=404, detail="未能获取到该候选的歌词内容")
        return {"preview": preview}

    @app.post("/api/admin/songs/{song_id}/lyrics/auto")
    async def admin_auto_match_lyrics(
        song_id: int,
        _: None = Depends(require_admin),
    ) -> dict[str, Any]:
        song = db.get_song(song_id)
        if not song:
            raise HTTPException(status_code=404, detail="未找到该点歌记录")
        doc = await lyrics_service.auto_match_and_save(song, respect_manual_override=False)
        return {"lyrics": doc}

    @app.put("/api/admin/songs/{song_id}/lyrics")
    async def admin_save_song_lyrics(
        song_id: int,
        payload: LyricsSaveRequest,
        _: None = Depends(require_admin),
    ) -> dict[str, Any]:
        song = db.get_song(song_id)
        if not song:
            raise HTTPException(status_code=404, detail="未找到该点歌记录")

        if payload.provider and payload.candidate_id:
            doc = await lyrics_service.apply_candidate(
                song,
                provider=payload.provider,
                candidate_id=payload.candidate_id,
                title=payload.title,
                artist=payload.artist,
                duration_ms=payload.duration_ms,
                offset_ms=payload.offset_ms,
            )
            if not doc:
                raise HTTPException(status_code=404, detail="未能拉取或解析该候选歌词")
            return {"lyrics": doc}

        if payload.raw_text is not None or payload.raw_base64 is not None:
            try:
                doc = await asyncio.to_thread(
                    lyrics_service.import_raw_lyrics,
                    song,
                    raw_text=payload.raw_text,
                    raw_base64=payload.raw_base64,
                    filename=payload.filename,
                    format_hint=payload.format_hint,
                    offset_ms=payload.offset_ms,
                )
            except LyricsParseError as exc:
                raise HTTPException(status_code=422, detail=str(exc)) from exc
            return {"lyrics": doc}

        raise HTTPException(status_code=422, detail="请指定词源候选或提供歌词文本/文件")

    @app.patch("/api/admin/songs/{song_id}/lyrics/offset")
    async def admin_update_lyrics_offset(
        song_id: int,
        payload: LyricsOffsetRequest,
        _: None = Depends(require_admin),
    ) -> dict[str, Any]:
        song = db.get_song(song_id)
        if not song:
            raise HTTPException(status_code=404, detail="未找到该点歌记录")
        try:
            doc = lyrics_service.update_offset(song_id, payload.offset_ms)
        except LookupError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        return {"lyrics": doc}

    @app.delete("/api/admin/songs/{song_id}/lyrics")
    async def admin_delete_song_lyrics(
        song_id: int,
        _: None = Depends(require_admin),
    ) -> dict[str, Any]:
        song = db.get_song(song_id)
        if not song:
            raise HTTPException(status_code=404, detail="未找到该点歌记录")
        lyrics_service.delete_lyrics(song_id)
        return {"deleted": True, "song_id": song_id}

    @app.get("/api/admin/settings")
    async def get_admin_settings(_: None = Depends(require_admin)) -> dict[str, Any]:
        return {
            "settings": _format_settings_payload(db.get_settings()),
            "diagnostics": _collect_diagnostics(),
        }

    @app.patch("/api/admin/settings")
    async def update_admin_settings(
        payload: SettingsUpdateRequest,
        _: None = Depends(require_admin),
    ) -> dict[str, Any]:
        updates: dict[str, str] = {}
        if payload.class_name is not None:
            updates["class_name"] = payload.class_name
        if payload.announcement is not None:
            updates["announcement"] = payload.announcement
        if payload.default_format is not None:
            updates["default_format"] = payload.default_format
        if payload.audio_quality is not None:
            updates["audio_quality"] = payload.audio_quality
        if payload.max_duration_sec is not None:
            updates["max_duration_sec"] = str(payload.max_duration_sec)
        if payload.public_preview is not None:
            updates["public_preview"] = "true" if payload.public_preview else "false"
        if payload.allow_submissions is not None:
            updates["allow_submissions"] = "true" if payload.allow_submissions else "false"
        if payload.auto_fetch_lyrics is not None:
            updates["auto_fetch_lyrics"] = "true" if payload.auto_fetch_lyrics else "false"

        raw = db.update_settings(updates)
        formatted = _format_settings_payload(raw)
        events.publish("settings_updated", {"settings": formatted})
        return {
            "settings": formatted,
            "diagnostics": _collect_diagnostics(),
        }

    return app


app = create_app()
