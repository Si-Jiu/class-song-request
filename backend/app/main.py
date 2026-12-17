from __future__ import annotations

import mimetypes
import shutil
import time
import uuid
from collections import defaultdict
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import yt_dlp
from fastapi import Depends, FastAPI, File, Form, HTTPException, Query, Request, Response, UploadFile, status
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse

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
from .url_validator import URLValidationError, validate_media_url
from .uploader import (
    AudioUploadError,
    prepare_audio,
    probe_audio_duration,
    save_upload_stream,
    validate_audio_extension,
)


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


def _client_ip(request: Request) -> str:
    xff = request.headers.get("X-Forwarded-For", "").strip()
    if xff:
        return xff.split(",")[0].strip()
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
    return {
        "yt_dlp_version": getattr(yt_dlp.version, "__version__", "unknown"),
        "ffmpeg_available": bool(shutil.which("ffmpeg")),
        "nodejs_available": bool(shutil.which("node")),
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
    rate_buckets: dict[str, list[float]] = defaultdict(list)

    @asynccontextmanager
    async def lifespan(app_instance: FastAPI):
        cfg_module.config.data_dir.mkdir(parents=True, exist_ok=True)
        cfg_module.config.download_dir.mkdir(parents=True, exist_ok=True)
        db.init_db()
        await downloader.start()
        try:
            yield
        finally:
            await downloader.stop()
            db.close()

    app = FastAPI(title="Class Song Request API", version="1.0.0", lifespan=lifespan)
    app.state.db = db
    app.state.events = events
    app.state.downloader = downloader
    app.state.lyrics = lyrics_service

    @app.middleware("http")
    async def guard_upload_request(request: Request, call_next):
        if request.method == "POST" and request.url.path == "/api/admin/songs/upload":
            # Check auth before FastAPI parses/materializes the multipart body.
            if not is_admin(request):
                return JSONResponse(
                    status_code=status.HTTP_401_UNAUTHORIZED,
                    content={"detail": "需要管理员登录后才能执行此操作"},
                )
            content_length = request.headers.get("content-length")
            if content_length:
                try:
                    declared_size = int(content_length)
                except ValueError:
                    declared_size = -1
                if declared_size > cfg_module.config.max_filesize_mb * 1024 * 1024 + 64 * 1024:
                    return JSONResponse(
                        status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                        content={"detail": "文件超过大小限制"},
                    )
        return await call_next(request)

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
            clean_url, _, platform = validate_media_url(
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
        now = time.monotonic()
        window_start = now - 600.0
        bucket = [ts for ts in rate_buckets[ip] if ts >= window_start]
        if len(bucket) >= cfg_module.config.rate_limit_per_10min:
            rate_buckets[ip] = bucket
            raise HTTPException(status_code=429, detail="提交过于频繁，请稍后再试")
        bucket.append(now)
        rate_buckets[ip] = bucket

        try:
            clean_url, normalized_url, platform = validate_media_url(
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
    async def admin_login(payload: AdminLoginRequest, response: Response) -> dict[str, Any]:
        if not verify_password(payload.password):
            raise HTTPException(status_code=401, detail="管理员密码不正确")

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

    @app.post("/api/admin/songs/upload", status_code=status.HTTP_201_CREATED)
    async def upload_song(
        file: UploadFile = File(...),
        title: str = Form(...),
        artist: str = Form(""),
        requester: str = Form(""),
        message: str = Form(""),
        _: None = Depends(require_admin),
    ) -> dict[str, Any]:
        clean_title = (title or "").strip()
        if not clean_title:
            raise HTTPException(status_code=422, detail="曲目名称不能为空")
        clean_title = clean_title[:200]
        clean_artist = (artist or "").strip()[:120]
        clean_requester = (requester or "").strip()[:32] or "管理员"
        clean_message = (message or "").strip()[:120]

        download_dir = cfg_module.config.download_dir
        download_dir.mkdir(parents=True, exist_ok=True)
        token = uuid.uuid4().hex
        temp_original = download_dir / f".upload_{token}.orig"
        temp_paths: list[Path] = [temp_original]
        final_path: Path | None = None
        created_id: int | None = None
        try:
            ext = validate_audio_extension(file.filename)
            max_bytes = cfg_module.config.max_filesize_mb * 1024 * 1024
            await save_upload_stream(file, temp_original, max_bytes)

            settings = db.get_settings()
            quality = settings.get("audio_quality") or "192"
            if quality not in {"128", "192", "320"}:
                quality = "192"

            duration = await probe_audio_duration(temp_original)

            output_path, final_ext = await prepare_audio(temp_original, ext, quality)
            if output_path != temp_original:
                temp_paths.append(output_path)

            created = db.create_song(
                url=f"local://upload/{token}",
                normalized_url=f"local://upload/{token}",
                title=clean_title,
                artist=clean_artist,
                duration=duration,
                thumbnail="",
                platform="本地上传",
                requester=clean_requester,
                message=clean_message,
                default_format=final_ext,
            )
            created_id = int(created["id"])
            final_name = f"{created_id:04d}_{sanitize_filename_part(clean_title)}.{final_ext}"
            final_path = download_dir / final_name
            output_path.replace(final_path)
            now = utc_now_iso()
            completed = db.update_song(
                created_id,
                status="completed",
                format=final_ext,
                progress=100.0,
                progress_text="上传完成",
                file_name=final_name,
                file_size=final_path.stat().st_size,
                error_message="",
                reviewed_at=now,
                completed_at=now,
            )
            if completed is None:
                raise HTTPException(status_code=500, detail="创建歌曲记录失败")
            created_id = None
            final_path = None
            events.publish("song_created", {"song": completed})
            downloader.notify_song_completed(completed)
            return {"song": completed}
        except AudioUploadError as exc:
            raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc
        finally:
            for path in temp_paths:
                try:
                    path.unlink(missing_ok=True)
                except OSError:
                    pass
            if created_id is not None:
                db.delete_song(created_id)
            if final_path is not None:
                try:
                    final_path.unlink(missing_ok=True)
                except OSError:
                    pass

    @app.post("/api/admin/songs/{song_id}/approve")
    async def approve_song(
        song_id: int,
        payload: ApproveRequest | None = None,
        _: None = Depends(require_admin),
    ) -> dict[str, Any]:
        song = db.get_song(song_id)
        if not song:
            raise HTTPException(status_code=404, detail="未找到该点歌记录")
        if song["status"] in {"queued", "downloading", "completed"}:
            raise HTTPException(status_code=409, detail="该歌曲已处于排队、下载或完成状态")

        settings = db.get_settings()
        chosen_fmt = (payload.format if payload and payload.format else None) or song.get("format") or settings.get("default_format", "mp3")
        if chosen_fmt not in {"mp3", "m4a", "mp4"}:
            chosen_fmt = "mp3"

        updated = db.update_song(
            song_id,
            status="queued",
            format=chosen_fmt,
            progress=0.0,
            progress_text="等待下载...",
            reject_reason="",
            error_message="",
            reviewed_at=utc_now_iso(),
        )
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
        if song["status"] in {"queued", "downloading"}:
            raise HTTPException(status_code=409, detail="任务正在下载队列中，无法直接拒绝")

        reason = payload.reason or "管理员未通过该点歌请求"
        updated = db.update_song(
            song_id,
            status="rejected",
            progress=0.0,
            progress_text="",
            reject_reason=reason,
            reviewed_at=utc_now_iso(),
        )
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
        if song["status"] not in {"failed", "rejected"}:
            raise HTTPException(status_code=409, detail="仅支持重试下载失败或已拒绝的任务")

        chosen_fmt = (payload.format if payload and payload.format else None) or song.get("format") or "mp3"
        updated = db.update_song(
            song_id,
            status="queued",
            format=chosen_fmt,
            progress=0.0,
            progress_text="重新排队等待下载...",
            reject_reason="",
            error_message="",
            reviewed_at=utc_now_iso(),
        )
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

    @app.delete("/api/admin/songs/{song_id}")
    async def delete_song(
        song_id: int,
        delete_file: bool = Query(default=True),
        _: None = Depends(require_admin),
    ) -> dict[str, Any]:
        song = db.get_song(song_id)
        if not song:
            raise HTTPException(status_code=404, detail="未找到该点歌记录")
        if song["status"] == "downloading":
            raise HTTPException(status_code=409, detail="歌曲正在下载中，请等待完成或失败后再删除")

        if delete_file and song.get("file_name"):
            download_dir = cfg_module.config.download_dir.resolve()
            file_path = (download_dir / song["file_name"]).resolve()
            if file_path.is_relative_to(download_dir) and file_path.is_file():
                try:
                    file_path.unlink()
                except OSError:
                    pass

        db.delete_song(song_id)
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
                doc = lyrics_service.import_raw_lyrics(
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
