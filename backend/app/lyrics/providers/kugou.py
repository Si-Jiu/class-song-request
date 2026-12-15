from __future__ import annotations

import base64
from typing import Any

from ..decrypters import decrypt_krc
from ..models import LyricsParseError
from ..parsers import parse_krc, parse_lrc
from .base import LyricCandidate, ProviderLyricsResult

_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
    ),
}


class KugouProvider:
    name = "kugou"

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

        params: dict[str, Any] = {
            "ver": 1,
            "man": "yes",
            "client": "pc",
            "keyword": query,
        }
        if duration_ms and duration_ms > 0:
            params["duration"] = int(duration_ms)

        resp = await client.get(
            "https://lyrics.kugou.com/search",
            params=params,
            headers=_HEADERS,
        )
        if resp.status_code != 200:
            return []

        data = resp.json()
        raw_candidates = data.get("candidates") or []
        results: list[LyricCandidate] = []
        for item in raw_candidates[:limit]:
            cid = str(item.get("id") or "").strip()
            accesskey = str(item.get("accesskey") or "").strip()
            if not cid or not accesskey:
                continue
            dur = item.get("duration")
            dur_ms = int(dur) if isinstance(dur, (int, float)) and dur > 0 else None
            krc_type = item.get("krctype")
            if krc_type == 1:
                lyric_type = "syllable"
            elif krc_type == 2:
                lyric_type = "line"
            else:
                lyric_type = "unknown"
            results.append(
                LyricCandidate(
                    provider=self.name,
                    candidate_id=f"{cid}:{accesskey}",
                    title=str(item.get("song") or "").strip(),
                    artist=str(item.get("singer") or "").strip(),
                    album="",
                    duration_ms=dur_ms,
                    has_syllable_hint=(lyric_type == "syllable"),
                    lyric_type=lyric_type,
                )
            )
        return results

    async def fetch(
        self,
        client: Any,
        candidate_id: str,
        extra: dict[str, Any] | None = None,
    ) -> ProviderLyricsResult | None:
        if ":" not in candidate_id:
            return None
        cid, accesskey = candidate_id.split(":", 1)
        if not cid or not accesskey:
            return None

        for fmt in ("krc", "lrc"):
            try:
                resp = await client.get(
                    "https://lyrics.kugou.com/download",
                    params={
                        "ver": 1,
                        "client": "pc",
                        "id": cid,
                        "accesskey": accesskey,
                        "fmt": fmt,
                        "charset": "utf8",
                    },
                    headers=_HEADERS,
                )
                if resp.status_code != 200:
                    continue
                content_b64 = str(resp.json().get("content") or "").strip()
                if not content_b64:
                    continue
                raw_bytes = base64.b64decode(content_b64)
                if fmt == "krc":
                    krc_text = decrypt_krc(raw_bytes)
                    parsed = parse_krc(krc_text)
                    return ProviderLyricsResult(
                        provider=self.name,
                        parsed=parsed,
                        raw_lyrics=krc_text,
                    )
                lrc_text = raw_bytes.decode("utf-8", errors="replace").lstrip("\ufeff")
                parsed = parse_lrc(lrc_text)
                return ProviderLyricsResult(
                    provider=self.name,
                    parsed=parsed,
                    raw_lyrics=lrc_text,
                )
            except (LyricsParseError, ValueError):
                continue
            except Exception:
                continue

        return None
