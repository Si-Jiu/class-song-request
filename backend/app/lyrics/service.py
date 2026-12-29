from __future__ import annotations

import asyncio
import base64
import contextlib
import json
import logging
import time
from collections import OrderedDict
from typing import Any, Callable

from .cleaner import clean_song_query
from .matcher import score_candidate
from .models import (
    LyricsParseError,
    ParsedLyrics,
    empty_lyrics_document,
    normalize_lyrics,
    to_lyrics_document,
)
from .parsers import auto_parse_lyrics
from .providers.base import LyricCandidate, LyricsProvider, ProviderLyricsResult
from .providers.kugou import KugouProvider
from .providers.lrclib import LrclibProvider
from .providers.netease import NeteaseProvider
from .providers.qqmusic import QQMusicProvider

MAX_RAW_LYRICS_BYTES = 512 * 1024
_PROVIDER_TIMEOUT_SEC = 8.0
_TOTAL_SEARCH_TIMEOUT_SEC = 12.0
_PREVIEW_CACHE_TTL_SEC = 300.0
_PREVIEW_CACHE_MAX_ITEMS = 64
logger = logging.getLogger(__name__)


def _default_client_factory() -> Any:
    import httpx

    return httpx.AsyncClient(timeout=_PROVIDER_TIMEOUT_SEC, follow_redirects=True)


def lyrics_summary_from_doc(doc: dict[str, Any]) -> dict[str, Any]:
    """Extract lightweight status fields for SSE broadcast and song list sync."""
    return {
        "song_id": doc["song_id"],
        "lyrics_status": doc["status"],
        "lyrics_source": doc["source"],
        "lyrics_format": doc["format"],
        "lyrics_is_synced": bool(doc["is_synced"]),
        "lyrics_is_syllable": bool(doc["is_syllable"]),
    }


class LyricsService:
    """Orchestrate multi-provider lyrics search, preview, local import, and SQLite caching."""

    def __init__(
        self,
        db: Any,
        events: Any,
        providers: list[LyricsProvider] | None = None,
        client_factory: Callable[[], Any] | None = None,
    ) -> None:
        self.db = db
        self.events = events
        self.providers: list[LyricsProvider] = (
            list(providers)
            if providers is not None
            else [QQMusicProvider(), NeteaseProvider(), KugouProvider(), LrclibProvider()]
        )
        self._provider_map: dict[str, LyricsProvider] = {p.name: p for p in self.providers}
        self._client_factory = client_factory or _default_client_factory
        self._inflight: dict[int, asyncio.Task[dict[str, Any]]] = {}
        self._shared_client: Any | None = None
        self._candidate_cache: OrderedDict[
            tuple[str, str, int | None], tuple[float, ProviderLyricsResult]
        ] = OrderedDict()

    async def startup(self) -> None:
        """Create the lifecycle-scoped HTTP client reused across provider calls."""
        if self._shared_client is not None:
            return
        self._shared_client = self._client_factory()

    async def aclose(self) -> None:
        client = self._shared_client
        self._shared_client = None
        if client is None:
            return
        close = getattr(client, "aclose", None)
        if callable(close):
            try:
                await close()
            except Exception:
                logger.debug("Failed to close lyrics HTTP client", exc_info=True)

    @contextlib.asynccontextmanager
    async def _http_client(self):
        if self._shared_client is not None:
            yield self._shared_client
            return
        # Fallback for standalone use without lifespan startup().
        client = self._client_factory()
        if client is None:
            yield None
            return
        async with client as c:
            yield c

    def _row_to_document(self, row: dict[str, Any] | None, song_id: int) -> dict[str, Any]:
        if not row:
            return empty_lyrics_document(song_id)
        try:
            doc = json.loads(row.get("lyrics_json") or "{}")
        except json.JSONDecodeError:
            doc = {}
        if not doc or "lines" not in doc:
            return empty_lyrics_document(
                song_id,
                status=row.get("status") or "none",
                updated_at=row.get("updated_at") or "",
            )
        doc["song_id"] = song_id
        doc["offset_ms"] = int(row.get("offset_ms") or 0)
        doc["updated_at"] = row.get("updated_at") or doc.get("updated_at") or ""
        return doc

    def get_stored_lyrics(self, song_id: int) -> dict[str, Any]:
        """Read stored lyrics strictly from local SQLite without any network access."""
        row = self.db.get_song_lyrics(song_id)
        return self._row_to_document(row, song_id)

    def _persist_parsed(
        self,
        *,
        song_id: int,
        source: str,
        parsed: ParsedLyrics,
        raw_lyrics: str,
        matched_title: str,
        matched_artist: str,
        matched_duration_ms: int | None,
        offset_ms: int,
        manual_override: bool,
    ) -> dict[str, Any]:
        from app.database import utc_now_iso

        updated_at = utc_now_iso()
        doc = to_lyrics_document(
            song_id=song_id,
            status="found",
            source=source,
            parsed=parsed,
            matched_title=matched_title,
            matched_artist=matched_artist,
            matched_duration_ms=matched_duration_ms,
            offset_ms=offset_ms,
            updated_at=updated_at,
        )
        self.db.upsert_song_lyrics(
            song_id,
            status=doc["status"],
            source=source,
            format=parsed.format,
            is_synced=1 if parsed.is_synced else 0,
            is_syllable=1 if parsed.is_syllable else 0,
            offset_ms=int(offset_ms),
            matched_title=matched_title[:200],
            matched_artist=matched_artist[:120],
            matched_duration_ms=matched_duration_ms,
            lyrics_json=json.dumps(doc, ensure_ascii=False, separators=(",", ":")),
            raw_lyrics=raw_lyrics[:MAX_RAW_LYRICS_BYTES],
            manual_override=1 if manual_override else 0,
            updated_at=updated_at,
        )
        self.events.publish("song_lyrics_updated", lyrics_summary_from_doc(doc))
        return doc

    async def _search_all_providers(
        self,
        client: Any,
        *,
        query: str,
        query_title: str,
        query_artist: str,
        duration_ms: int | None,
        limit_per_provider: int = 8,
    ) -> list[LyricCandidate]:
        async def run_one(provider: LyricsProvider) -> list[LyricCandidate]:
            try:
                return await asyncio.wait_for(
                    provider.search(
                        client,
                        query,
                        artist=query_artist,
                        duration_ms=duration_ms,
                        limit=limit_per_provider,
                    ),
                    timeout=_PROVIDER_TIMEOUT_SEC,
                )
            except Exception as exc:
                logger.debug("Lyrics search failed for provider=%s: %r", provider.name, exc)
                return []

        try:
            batches = await asyncio.wait_for(
                asyncio.gather(*(run_one(p) for p in self.providers)),
                timeout=_TOTAL_SEARCH_TIMEOUT_SEC,
            )
        except asyncio.TimeoutError:
            batches = []

        merged: list[LyricCandidate] = []
        for batch in batches:
            for cand in batch:
                cand.score = score_candidate(
                    query_title=query_title,
                    query_artist=query_artist,
                    query_duration_ms=duration_ms,
                    cand_title=cand.title,
                    cand_artist=cand.artist,
                    cand_duration_ms=cand.duration_ms,
                    has_syllable_hint=cand.has_syllable_hint,
                    lyric_type=cand.lyric_type,
                    provider=cand.provider,
                )
                merged.append(cand)

        merged.sort(key=lambda c: (c.score, 1 if c.has_syllable_hint else 0), reverse=True)
        return merged

    async def search_candidates(self, song: dict[str, Any], query: str | None = None) -> dict[str, Any]:
        cleaned = clean_song_query(
            song.get("title") or "",
            song.get("artist") or "",
            song.get("url") or "",
        )
        effective_query = (query or "").strip() or cleaned.raw_query or song.get("title") or ""
        duration_sec = song.get("duration")
        duration_ms = int(duration_sec) * 1000 if isinstance(duration_sec, (int, float)) and duration_sec > 0 else None

        async with self._http_client() as client:
            candidates = await self._search_all_providers(
                client,
                query=effective_query,
                query_title=effective_query if query else cleaned.title,
                query_artist="" if query else cleaned.artist,
                duration_ms=duration_ms,
            )

        return {
            "query": effective_query,
            "candidates": [c.to_dict() for c in candidates],
        }

    async def _fetch_candidate_result(
        self,
        client: Any,
        *,
        provider: str,
        candidate_id: str,
        duration_ms: int | None = None,
    ) -> ProviderLyricsResult | None:
        impl = self._provider_map.get(provider)
        if impl is None:
            return None

        cache_key = (provider, candidate_id, duration_ms)
        now = time.monotonic()
        cached = self._candidate_cache.get(cache_key)
        if cached is not None:
            cached_at, cached_result = cached
            if now - cached_at <= _PREVIEW_CACHE_TTL_SEC:
                self._candidate_cache.move_to_end(cache_key)
                return cached_result
            self._candidate_cache.pop(cache_key, None)

        try:
            result = await asyncio.wait_for(
                impl.fetch(client, candidate_id),
                timeout=_PROVIDER_TIMEOUT_SEC,
            )
        except Exception as exc:
            logger.debug(
                "Lyrics fetch failed for provider=%s candidate=%s: %r",
                provider,
                candidate_id,
                exc,
            )
            return None
        if not result:
            return None
        result.parsed = normalize_lyrics(result.parsed, duration_ms=duration_ms)
        self._candidate_cache[cache_key] = (time.monotonic(), result)
        self._candidate_cache.move_to_end(cache_key)
        while len(self._candidate_cache) > _PREVIEW_CACHE_MAX_ITEMS:
            self._candidate_cache.popitem(last=False)
        return result

    async def preview_candidate(
        self,
        *,
        provider: str,
        candidate_id: str,
        duration_ms: int | None = None,
    ) -> dict[str, Any] | None:
        """Fetch and parse a candidate snippet without persisting it to SQLite."""
        async with self._http_client() as client:
            result = await self._fetch_candidate_result(
                client,
                provider=provider,
                candidate_id=candidate_id,
                duration_ms=duration_ms,
            )
        if not result:
            return None

        doc = to_lyrics_document(
            song_id=0,
            status="found",
            source=result.provider,
            parsed=result.parsed,
            matched_title=result.matched_title,
            matched_artist=result.matched_artist,
            matched_duration_ms=result.matched_duration_ms,
        )
        return {
            "source": doc["source"],
            "format": doc["format"],
            "is_synced": doc["is_synced"],
            "is_syllable": doc["is_syllable"],
            "has_translation": doc["has_translation"],
            "has_romaji": doc["has_romaji"],
            "total_lines": len(doc["lines"]),
            "lines": doc["lines"][:12],
        }

    async def auto_match_and_save(
        self,
        song: dict[str, Any],
        *,
        respect_manual_override: bool = False,
    ) -> dict[str, Any]:
        """Auto-search providers, pick the best syllable/synced lyrics, and save locally."""
        song_id = int(song["id"])
        existing = self.db.get_song_lyrics(song_id)
        if respect_manual_override and existing and int(existing.get("manual_override") or 0) == 1:
            return self._row_to_document(existing, song_id)

        inflight = self._inflight.get(song_id)
        if inflight and not inflight.done():
            return await inflight

        async def _run() -> dict[str, Any]:
            cleaned = clean_song_query(
                song.get("title") or "",
                song.get("artist") or "",
                song.get("url") or "",
            )
            duration_sec = song.get("duration")
            duration_ms = (
                int(duration_sec) * 1000
                if isinstance(duration_sec, (int, float)) and duration_sec > 0
                else None
            )

            best_result: ProviderLyricsResult | None = None
            best_title = cleaned.title or song.get("title") or ""
            best_artist = cleaned.artist or song.get("artist") or ""
            best_duration_ms = duration_ms

            async with self._http_client() as client:
                if cleaned.direct_provider and cleaned.direct_id:
                    direct_res = await self._fetch_candidate_result(
                        client,
                        provider=cleaned.direct_provider,
                        candidate_id=cleaned.direct_id,
                        duration_ms=duration_ms,
                    )
                    if direct_res and direct_res.parsed.lines:
                        best_result = direct_res

                if best_result is None or not best_result.parsed.is_syllable:
                    candidates = await self._search_all_providers(
                        client,
                        query=cleaned.raw_query or song.get("title") or "",
                        query_title=cleaned.title,
                        query_artist=cleaned.artist,
                        duration_ms=duration_ms,
                        limit_per_provider=6,
                    )
                    for cand in candidates[:4]:
                        if cand.score < 35.0:
                            continue
                        res = await self._fetch_candidate_result(
                            client,
                            provider=cand.provider,
                            candidate_id=cand.candidate_id,
                            duration_ms=cand.duration_ms or duration_ms,
                        )
                        if not res or not res.parsed.lines:
                            continue
                        if res.parsed.is_syllable:
                            best_result = res
                            best_title = cand.title or best_title
                            best_artist = cand.artist or best_artist
                            best_duration_ms = cand.duration_ms or best_duration_ms
                            break
                        if best_result is None or (res.parsed.is_synced and not best_result.parsed.is_synced):
                            best_result = res
                            best_title = cand.title or best_title
                            best_artist = cand.artist or best_artist
                            best_duration_ms = cand.duration_ms or best_duration_ms

            if best_result is None:
                return self.get_stored_lyrics(song_id)

            return self._persist_parsed(
                song_id=song_id,
                source=best_result.provider,
                parsed=best_result.parsed,
                raw_lyrics=best_result.raw_lyrics,
                matched_title=best_result.matched_title or best_title,
                matched_artist=best_result.matched_artist or best_artist,
                matched_duration_ms=best_result.matched_duration_ms or best_duration_ms,
                offset_ms=int((existing or {}).get("offset_ms") or 0),
                manual_override=False,
            )

        task = asyncio.create_task(_run())
        self._inflight[song_id] = task
        try:
            return await task
        finally:
            if self._inflight.get(song_id) is task:
                self._inflight.pop(song_id, None)

    async def apply_candidate(
        self,
        song: dict[str, Any],
        *,
        provider: str,
        candidate_id: str,
        title: str = "",
        artist: str = "",
        duration_ms: int | None = None,
        offset_ms: int = 0,
    ) -> dict[str, Any] | None:
        song_id = int(song["id"])
        song_dur = song.get("duration")
        fallback_dur_ms = int(song_dur) * 1000 if isinstance(song_dur, (int, float)) and song_dur > 0 else None

        async with self._http_client() as client:
            result = await self._fetch_candidate_result(
                client,
                provider=provider,
                candidate_id=candidate_id,
                duration_ms=duration_ms or fallback_dur_ms,
            )
        if not result:
            return None

        return self._persist_parsed(
            song_id=song_id,
            source=result.provider,
            parsed=result.parsed,
            raw_lyrics=result.raw_lyrics,
            matched_title=result.matched_title or title or song.get("title") or "",
            matched_artist=result.matched_artist or artist or song.get("artist") or "",
            matched_duration_ms=result.matched_duration_ms or duration_ms or fallback_dur_ms,
            offset_ms=offset_ms,
            manual_override=True,
        )

    def import_raw_lyrics(
        self,
        song: dict[str, Any],
        *,
        raw_text: str | None = None,
        raw_base64: str | None = None,
        filename: str = "",
        format_hint: str = "auto",
        offset_ms: int = 0,
    ) -> dict[str, Any]:
        song_id = int(song["id"])
        song_dur = song.get("duration")
        duration_ms = int(song_dur) * 1000 if isinstance(song_dur, (int, float)) and song_dur > 0 else None

        raw_payload: bytes | str
        if raw_base64 is not None:
            try:
                decoded_bytes = base64.b64decode(raw_base64, validate=True)
            except Exception as exc:
                raise LyricsParseError("Base64 文件数据无效") from exc
            if len(decoded_bytes) > MAX_RAW_LYRICS_BYTES:
                raise LyricsParseError("歌词文件不能超过 512 KB")
            raw_payload = decoded_bytes
            raw_text_store = ""
        elif raw_text is not None:
            encoded = raw_text.encode("utf-8")
            if len(encoded) > MAX_RAW_LYRICS_BYTES:
                raise LyricsParseError("歌词文本不能超过 512 KB")
            raw_payload = raw_text
            raw_text_store = raw_text
        else:
            raise LyricsParseError("请提供歌词文本或上传歌词文件")

        parsed = normalize_lyrics(
            auto_parse_lyrics(raw_payload, format_hint=format_hint, filename=filename),
            duration_ms=duration_ms,
        )
        if not raw_text_store and isinstance(raw_payload, bytes):
            raw_text_store = ""

        return self._persist_parsed(
            song_id=song_id,
            source="upload",
            parsed=parsed,
            raw_lyrics=raw_text_store,
            matched_title=song.get("title") or "",
            matched_artist=song.get("artist") or "",
            matched_duration_ms=duration_ms,
            offset_ms=offset_ms,
            manual_override=True,
        )

    def update_offset(self, song_id: int, offset_ms: int) -> dict[str, Any]:
        from app.database import utc_now_iso

        updated = self.db.update_song_lyrics_offset(song_id, int(offset_ms), utc_now_iso())
        if not updated:
            raise LookupError("该歌曲尚未配置歌词")
        doc = self._row_to_document(updated, song_id)
        self.events.publish("song_lyrics_updated", lyrics_summary_from_doc(doc))
        return doc

    def delete_lyrics(self, song_id: int) -> None:
        self.db.delete_song_lyrics(song_id)
        doc = empty_lyrics_document(song_id)
        self.events.publish("song_lyrics_updated", lyrics_summary_from_doc(doc))
