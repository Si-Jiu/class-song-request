from __future__ import annotations

import asyncio
from typing import Any

from ..models import LyricsParseError
from ..parsers import parse_lrc, parse_yrc
from .base import LyricCandidate, ProviderLyricsResult

_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
    ),
    "Referer": "https://music.163.com/",
}


class NeteaseProvider:
    name = "netease"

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

        songs: list[dict[str, Any]] = []
        endpoints = [
            (
                "https://music.163.com/api/cloudsearch/pc",
                {"s": query, "type": 1, "limit": limit, "offset": 0},
            ),
            (
                "https://music.163.com/api/search/get/web",
                {"s": query, "type": 1, "limit": limit, "offset": 0},
            ),
        ]

        for url, params in endpoints:
            try:
                resp = await client.post(url, data=params, headers=_HEADERS)
                if resp.status_code != 200:
                    continue
                payload = resp.json()
                songs = (payload.get("result") or {}).get("songs") or []
                if songs:
                    break
            except Exception:
                continue

        candidates: list[LyricCandidate] = []
        for song in songs[:limit]:
            sid = song.get("id")
            if sid is None:
                continue
            artists = song.get("ar") or song.get("artists") or []
            artist_names = ", ".join(str(a.get("name", "")).strip() for a in artists if a.get("name"))
            album = (song.get("al") or song.get("album") or {}).get("name") or ""
            dur = song.get("dt") or song.get("duration")
            dur_ms = int(dur) if isinstance(dur, (int, float)) and dur > 0 else None
            candidates.append(
                LyricCandidate(
                    provider=self.name,
                    candidate_id=str(sid),
                    title=str(song.get("name") or "").strip(),
                    artist=artist_names,
                    album=str(album).strip(),
                    duration_ms=dur_ms,
                    has_syllable_hint=False,
                    lyric_type="unknown",
                )
            )

        async def _probe_type(cand: LyricCandidate) -> None:
            try:
                resp = await asyncio.wait_for(
                    client.get(
                        "https://interface.music.163.com/api/song/lyric",
                        params={"id": cand.candidate_id, "lv": -1, "tv": -1, "rv": -1, "yv": -1, "kv": -1},
                        headers=_HEADERS,
                    ),
                    timeout=2.5,
                )
                if resp.status_code != 200:
                    return
                data = resp.json()
                yrc_text = str((data.get("yrc") or {}).get("lyric") or "").strip()
                lrc_text = str((data.get("lrc") or {}).get("lyric") or "").strip()
                if yrc_text:
                    try:
                        parsed = parse_yrc(yrc_text)
                        cand.lyric_type = "syllable" if parsed.is_syllable else "line"
                        cand.has_syllable_hint = cand.lyric_type == "syllable"
                        return
                    except LyricsParseError:
                        pass
                if lrc_text:
                    cand.lyric_type = "line"
                    cand.has_syllable_hint = False
            except Exception:
                return

        if candidates:
            await asyncio.gather(*(_probe_type(c) for c in candidates[:5]), return_exceptions=True)

        return candidates

    async def fetch(
        self,
        client: Any,
        candidate_id: str,
        extra: dict[str, Any] | None = None,
    ) -> ProviderLyricsResult | None:
        song_id = candidate_id.strip()
        if not song_id:
            return None

        resp = await client.get(
            "https://interface.music.163.com/api/song/lyric",
            params={"id": song_id, "lv": -1, "tv": -1, "rv": -1, "yv": -1, "kv": -1},
            headers=_HEADERS,
        )
        if resp.status_code != 200:
            return None
        data = resp.json()

        yrc_text = str((data.get("yrc") or {}).get("lyric") or "").strip()
        lrc_text = str((data.get("lrc") or {}).get("lyric") or "").strip()
        tlyric = str((data.get("tlyric") or {}).get("lyric") or "").strip()
        romalrc = str((data.get("romalrc") or {}).get("lyric") or "").strip()

        if yrc_text:
            try:
                parsed = parse_yrc(yrc_text, tlyric_text=tlyric, romalrc_text=romalrc)
                return ProviderLyricsResult(
                    provider=self.name,
                    parsed=parsed,
                    raw_lyrics=yrc_text,
                )
            except LyricsParseError:
                pass

        if lrc_text:
            try:
                parsed = parse_lrc(lrc_text, trans_lrc=tlyric, roma_lrc=romalrc)
                return ProviderLyricsResult(
                    provider=self.name,
                    parsed=parsed,
                    raw_lyrics=lrc_text,
                )
            except LyricsParseError:
                return None

        return None
