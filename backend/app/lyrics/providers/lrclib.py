from __future__ import annotations

from typing import Any

from ..models import LyricsParseError
from ..parsers import parse_lrc, parse_plain_text
from .base import LyricCandidate, ProviderLyricsResult

_HEADERS = {
    "User-Agent": "ClassSongRequest/1.0 (https://github.com/class-song-request)",
}


class LrclibProvider:
    name = "lrclib"

    async def search(
        self,
        client: Any,
        query: str,
        *,
        artist: str = "",
        duration_ms: int | None = None,
        limit: int = 8,
    ) -> list[LyricCandidate]:
        if not query.strip():
            return []

        params: dict[str, Any] = {"q": query}
        resp = await client.get(
            "https://lrclib.net/api/search",
            params=params,
            headers=_HEADERS,
        )
        if resp.status_code != 200:
            return []

        items = resp.json()
        if not isinstance(items, list):
            return []

        candidates: list[LyricCandidate] = []
        for item in items[:limit]:
            rid = item.get("id")
            if rid is None:
                continue
            synced = item.get("syncedLyrics") or item.get("synced_lyrics") or ""
            plain = item.get("plainLyrics") or item.get("plain_lyrics") or ""
            if not synced and not plain:
                continue
            dur = item.get("duration")
            dur_ms = int(round(float(dur) * 1000)) if isinstance(dur, (int, float)) and dur > 0 else None
            title = str(item.get("trackName") or item.get("track_name") or item.get("name") or "").strip()
            art = str(item.get("artistName") or item.get("artist_name") or "").strip()
            album = str(item.get("albumName") or item.get("album_name") or "").strip()
            lyric_type = "line" if str(synced).strip() else "plain"
            candidates.append(
                LyricCandidate(
                    provider=self.name,
                    candidate_id=str(rid),
                    title=title,
                    artist=art,
                    album=album,
                    duration_ms=dur_ms,
                    has_syllable_hint=False,
                    lyric_type=lyric_type,
                    extra={
                        "synced_lyrics": synced,
                        "plain_lyrics": plain,
                        "title": title,
                        "artist": art,
                        "duration_ms": dur_ms,
                    },
                )
            )
        return candidates

    async def fetch(
        self,
        client: Any,
        candidate_id: str,
        extra: dict[str, Any] | None = None,
    ) -> ProviderLyricsResult | None:
        synced = str((extra or {}).get("synced_lyrics") or "").strip()
        plain = str((extra or {}).get("plain_lyrics") or "").strip()
        title = str((extra or {}).get("title") or "")
        artist = str((extra or {}).get("artist") or "")
        dur_ms = (extra or {}).get("duration_ms")

        if not synced and not plain and candidate_id.strip():
            resp = await client.get(
                f"https://lrclib.net/api/get/{candidate_id.strip()}",
                headers=_HEADERS,
            )
            if resp.status_code != 200:
                return None
            item = resp.json()
            synced = str(item.get("syncedLyrics") or item.get("synced_lyrics") or "").strip()
            plain = str(item.get("plainLyrics") or item.get("plain_lyrics") or "").strip()
            title = str(item.get("trackName") or item.get("track_name") or item.get("name") or "")
            artist = str(item.get("artistName") or item.get("artist_name") or "")
            dur = item.get("duration")
            dur_ms = int(round(float(dur) * 1000)) if isinstance(dur, (int, float)) and dur > 0 else None

        if synced:
            try:
                parsed = parse_lrc(synced)
                return ProviderLyricsResult(
                    provider=self.name,
                    parsed=parsed,
                    raw_lyrics=synced,
                    matched_title=title,
                    matched_artist=artist,
                    matched_duration_ms=dur_ms,
                )
            except LyricsParseError:
                pass

        if plain:
            try:
                parsed = parse_plain_text(plain)
                return ProviderLyricsResult(
                    provider=self.name,
                    parsed=parsed,
                    raw_lyrics=plain,
                    matched_title=title,
                    matched_artist=artist,
                    matched_duration_ms=dur_ms,
                )
            except LyricsParseError:
                return None

        return None
