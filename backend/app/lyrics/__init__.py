"""Multi-source syllable lyrics engine inspired by WXRIW/Lyricify-Lyrics-Helper."""

from .models import (
    BgVocalLine,
    LyricLine,
    LyricsParseError,
    ParsedLyrics,
    Syllable,
    empty_lyrics_document,
    normalize_lyrics,
    to_lyrics_document,
)

__all__ = [
    "BgVocalLine",
    "LyricLine",
    "LyricsParseError",
    "ParsedLyrics",
    "Syllable",
    "empty_lyrics_document",
    "normalize_lyrics",
    "to_lyrics_document",
]
