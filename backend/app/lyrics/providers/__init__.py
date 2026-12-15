from .base import LyricCandidate, LyricsProvider, ProviderLyricsResult
from .kugou import KugouProvider
from .lrclib import LrclibProvider
from .netease import NeteaseProvider
from .qqmusic import QQMusicProvider

__all__ = [
    "KugouProvider",
    "LrclibProvider",
    "LyricCandidate",
    "LyricsProvider",
    "NeteaseProvider",
    "ProviderLyricsResult",
    "QQMusicProvider",
]
