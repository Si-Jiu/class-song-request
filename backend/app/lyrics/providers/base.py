from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Protocol

from ..models import ParsedLyrics


@dataclass(slots=True)
class LyricCandidate:
    provider: str
    candidate_id: str
    title: str
    artist: str
    album: str = ""
    duration_ms: int | None = None
    has_syllable_hint: bool = False
    lyric_type: str = ""
    extra: dict[str, Any] = field(default_factory=dict)
    score: float = 0.0

    def __post_init__(self) -> None:
        if not self.lyric_type:
            self.lyric_type = "syllable" if self.has_syllable_hint else "unknown"
        self.has_syllable_hint = self.lyric_type == "syllable"

    def to_dict(self) -> dict[str, Any]:
        return {
            "provider": self.provider,
            "candidate_id": self.candidate_id,
            "title": self.title,
            "artist": self.artist,
            "album": self.album,
            "duration_ms": self.duration_ms,
            "has_syllable_hint": self.has_syllable_hint,
            "lyric_type": self.lyric_type,
            "score": self.score,
        }


@dataclass(slots=True)
class ProviderLyricsResult:
    provider: str
    parsed: ParsedLyrics
    raw_lyrics: str
    matched_title: str = ""
    matched_artist: str = ""
    matched_duration_ms: int | None = None


class LyricsProvider(Protocol):
    name: str

    async def search(
        self,
        client: Any,
        query: str,
        *,
        artist: str = "",
        duration_ms: int | None = None,
        limit: int = 8,
    ) -> list[LyricCandidate]: ...

    async def fetch(
        self,
        client: Any,
        candidate_id: str,
        extra: dict[str, Any] | None = None,
    ) -> ProviderLyricsResult | None: ...
