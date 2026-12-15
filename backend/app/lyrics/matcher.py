from __future__ import annotations

import re
from difflib import SequenceMatcher

_NORM_RE = re.compile(r"[\s\-_.,!?;:'\"()\[\]【】（）·/]+")
_EDITION_NOISE_RE = re.compile(
    r"\((?:live|remix|inst\.?|instrumental|伴奏|纯音乐|版)\)",
    re.IGNORECASE,
)


def _normalize_text(text: str) -> str:
    lowered = (text or "").strip().lower()
    return _NORM_RE.sub("", lowered)


def _similarity(a: str, b: str) -> float:
    na = _normalize_text(a)
    nb = _normalize_text(b)
    if not na or not nb:
        return 0.0
    if na == nb:
        return 1.0
    if na in nb or nb in na:
        shorter = min(len(na), len(nb))
        longer = max(len(na), len(nb))
        return 0.72 + 0.25 * (shorter / longer)
    return SequenceMatcher(None, na, nb).ratio()


def score_candidate(
    *,
    query_title: str,
    query_artist: str,
    query_duration_ms: int | None,
    cand_title: str,
    cand_artist: str,
    cand_duration_ms: int | None,
    has_syllable_hint: bool = False,
    lyric_type: str = "",
    provider: str = "",
) -> float:
    """Compute 0..100 candidate confidence combining title, artist, duration, and syllable availability."""
    title_sim = _similarity(query_title, cand_title)
    if not title_sim and query_title and cand_title:
        title_sim = _similarity(
            _EDITION_NOISE_RE.sub("", query_title),
            _EDITION_NOISE_RE.sub("", cand_title),
        )
    title_score = title_sim * 45.0

    if query_artist and cand_artist:
        artist_sim = _similarity(query_artist, cand_artist)
        artist_score = artist_sim * 25.0
    elif not query_artist:
        artist_score = 15.0
    else:
        artist_score = 5.0

    if query_duration_ms and cand_duration_ms and query_duration_ms > 0 and cand_duration_ms > 0:
        diff_ms = abs(query_duration_ms - cand_duration_ms)
        if diff_ms <= 2000:
            dur_score = 20.0
        elif diff_ms <= 5000:
            dur_score = 15.0
        elif diff_ms <= 10000:
            dur_score = 9.0
        elif diff_ms <= 25000:
            dur_score = 2.0
        else:
            dur_score = -15.0
    else:
        dur_score = 10.0

    effective_type = lyric_type or ("syllable" if has_syllable_hint else "line")
    if effective_type == "syllable":
        syllable_bonus = 10.0
    elif effective_type == "unknown":
        syllable_bonus = 4.0
    elif effective_type == "plain":
        syllable_bonus = -5.0
    else:
        syllable_bonus = 0.0

    # Slight penalty when query didn't specify live/remix/instrumental but candidate does
    edition_penalty = 0.0
    if _EDITION_NOISE_RE.search(cand_title or "") and not _EDITION_NOISE_RE.search(query_title or ""):
        edition_penalty = 8.0

    provider_tiebreak = {"qq": 0.4, "netease": 0.3, "kugou": 0.2, "lrclib": 0.0}.get(provider, 0.0)
    raw = title_score + artist_score + dur_score + syllable_bonus - edition_penalty + provider_tiebreak
    return round(max(0.0, min(100.0, raw)), 2)
